import { getDb } from "@/lib/db";
import { getUserOpenRouterToken, friendlyOpenRouterError } from "@/lib/llm";
import { recordLlmUsage } from "@/lib/usage";
import { log } from "@/lib/log";
import { webSearch, webFetch } from "@/lib/websearch";
import { iconWebp } from "@/lib/bgremove";
import sharp from "sharp";
import { createHash } from "node:crypto";

const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

// Image generation model. NOT resolveRouting / pinned model — uses a
// dedicated image model. Over-rideable via IMAGE_MODEL.
// openai/gpt-5-image-mini is the cheapest image model on OpenRouter as of
// Aug 2026 (verified via /api/v1/images/models endpoint pricing): output
// tokens $0.000008 vs gemini-3.1-flash-image's $0.00006 — ~35× cheaper per
// icon (~$0.002/img at low quality). The flat-design icon style needs no
// fidelity, so low quality is fine. Request shape differs per family:
// gemini endpoints take resolution:"512"; OpenAI endpoints reject `resolution`
// — they take quality instead. If a gemini model is configured via
// IMAGE_MODEL, we send its supported param set.
const IMAGE_MODEL = process.env.IMAGE_MODEL ?? "openai/gpt-5-image-mini";
function imageRequestBody(prompt: string, inputReferences?: { type: "image_url"; image_url: { url: string } }[]) {
  return {
    model: IMAGE_MODEL,
    prompt,
    aspect_ratio: "1:1",
    ...(IMAGE_MODEL.startsWith("google/")
      ? { resolution: "512" }
      : { quality: "medium" }),
    ...(inputReferences ? { input_references: inputReferences } : {}),
  };
}

// Background is flat plain white (#FFFFFF). White beats a garish chroma-key
// color (magenta bled visibly onto reflective/glossy food): white spill
// reads as natural specular highlight. The bg is stripped by a border
// flood-fill (see bgremove.ts) that only removes pixels connected to the
// frame edge and close to the measured bg color — so pale food in the
// middle survives, and slight bg texture is tolerated. Avoid vague
// "transparent background" requests: Gemini always returns opaque
// pixels, and asking for alpha produces a checkerboard baked in.
const ICON_PROMPT = (name: string) => `Minimalist flat-design food icon of ${name}.

Subject: A single serving of the food, centered, filling the frame.
Style: Soft rounded geometric shapes, subtle gradients, vibrant but natural colors. Icon style, glanceable at small size. Appetizing and tasty looking — glistening highlights, juicy-looking textures, appetizing sheen.
Background: A flat solid pure white background (#FFFFFF) — uniform, no texture, no gradient, no shadow, no vignette, no checkerboard.
Camera: Head-on, flat front-facing view.
Constraints: No text, no watermark, no hands, no utensils, no cast shadow.
Reference: If a reference image is provided, match the distinctive shape, color, and presentation of the real food shown — the icon should be recognizable as that specific dish, not a generic interpretation of the name. If the food is a branded or packaged product, render it in its distinctive packaging or typical serving vessel (takeout box, wrapper, can, pouch, carton) — not as generic standalone food.`;

// Meal icons use a three-quarter elevated view (≈45°) instead of the head-on
// flat angle used for ingredient icons. A top-down view makes multi-item
// meals (e.g. "2 rundstykker med ost") read as indistinguishable circles;
// the 3/4 angle exposes the side/cross-section so each item is recognizable.
// The angle is described three ways (term + degrees + what's visible) per
// OpenAI's image-gen prompting guide — camera specs are interpreted loosely
// on gpt-image-mini, so describing the visible surfaces pins the viewpoint
// more reliably than a degree number alone. The explicit negative constraint
// ("NOT a side-profile view") counters the model's bias toward the iconic
// side-on rendering of foods like burgers. Keeps the plain-white-background
// contract identical (flat solid background, no cast shadow — angled views
// tend to produce ground shadows that would float orphaned after the bg is
// stripped).
//
// `contains` lists the meal's ingredient names — enrichment for when the
// description is sparse ("lunch", "dinner"): the ingredients tell the model
// what food is actually in the dish. The Composition line leans on them but
// insists they're incorporated into the served dish, not rendered as a pile
// of separate raw ingredients.
const MEAL_ICON_PROMPT = (name: string, contains?: string[]) => `Minimalist flat-design food illustration of ${name}.
${contains && contains.length > 0 ? `Contains: ${contains.join(", ")}.\n` : ""}
Subject: A single serving of the food, centered, filling the frame.
Camera angle: Three-quarter elevated view — the camera is positioned slightly above and in front of the food, looking down at approximately 45 degrees, as if looking down at a plate of food placed in front of you. BOTH the top surface AND the side of the food must be visible simultaneously so its form, height, and layering are distinguishable. This is a 3/4 angle, NOT a flat top-down view and NOT a side-profile view.
Style: Soft rounded geometric shapes, subtle gradients, vibrant but natural colors. Icon style, glanceable at small size. Appetizing and tasty looking — glistening highlights, juicy-looking textures, appetizing sheen, steam suggested for warm dishes.
Background: A flat solid pure white background (#FFFFFF) — uniform, no texture, no gradient, no shadow, no vignette, no checkerboard.
Constraints: No cast shadow under the food. No text, no watermark, no hands, no utensils.
Composition: Render the meal as it is actually served, matching the description's presentation ("a bowl of X" → a bowl of X). If it is a composed dish (porridge, soup, stew, salad, pasta, curry, wrap, sandwich), show that finished dish with the listed ingredients incorporated — mixed in, layered, or as a topping/garnish (e.g. banana slices on top of the oatmeal, NOT a bowl of oats beside a whole banana). Only if the meal is genuinely discrete items (two sandwiches, a protein bar and an apple) arrange them slightly fanned or overlapping on one plate so each is recognizable.
Reference: If a reference image is provided, match the distinctive shape, color, and presentation of the real food shown — the icon should be recognizable as that specific dish, not a generic interpretation of the name. If the food is a branded or packaged product, render it in its distinctive packaging or typical serving vessel (takeout box, wrapper, can, pouch, carton) — not as generic standalone food.`;

// Best-effort reference image: webSearch the ingredient name → take the top
// result → fetch the page → extract its og:image / twitter:image meta tag →
// download the image → downscale to REF_IMAGE_MAX_DIM → return as a base64
// data URL ready for input_references. Gives the image model visual context so
// distinct foods (a folded wrap, a sushi roll, a branded candy) render with
// their characteristic look instead of a generic interpretation. All failures
// are non-fatal — ensureIcon falls back to text-only generation.
//
// Downscaling: the model only needs shape/color/presentation inspiration, not
// pixel-level detail. A 512px jpeg q80 is ~20-40KB vs potentially multi-MB
// originals — keeps input token cost low if the provider charges per input
// image megapixel/tokens, and speeds up the upload.
const REF_IMAGE_MAX_DIM = 512;

async function fetchReferenceImage(name: string): Promise<string | null> {
  try {
    const results = await webSearch(name, { limit: 6 });
    // Prefer Wikipedia / authoritative food sources for clean photos.
    const preferred = results.find((r) =>
      /wikipedia\.org|wikimedia\.org|allrecipes\.com|foodnetwork\.com|bbcgoodfood\.com|seriouseats\.com/i.test(r.url),
    );
    const top = preferred ?? results[0];
    if (!top?.url) return null;
    const page = await webFetch(top.url, { maxChars: 8000, readability: false });
    // og:image / twitter:image meta tags. readability:false so we get raw HTML
    // with the <head> intact (readability strips head).
    const html = page.content;
    const m =
      /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i.exec(html) ??
      /<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i.exec(html) ??
      /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i.exec(html) ??
      /<meta[^>]+content=["']([^"']+)["'][^>]+name=["']twitter:image["']/i.exec(html);
    if (!m?.[1]) return null;
    const imgUrl = m[1].startsWith("http")
      ? m[1]
      : new URL(m[1], top.url).toString(); // resolve relative URLs

    // Download + downscale: fetch the image bytes, resize to max 512px on the
    // longest edge, re-encode as jpeg q80. Keeps the input_reference tiny —
    // just enough visual info to inspire, minimal token cost.
    const imgRes = await fetch(imgUrl, {
      headers: { "User-Agent": "food-suggester-icon-ref/1.0" },
      signal: AbortSignal.timeout(10000),
    });
    if (!imgRes.ok || !imgRes.body) {
      log.warn("icon.ref.download_failed", { name, url: imgUrl.slice(0, 120), status: imgRes.status });
      return null;
    }
    const imgBuf = Buffer.from(await imgRes.arrayBuffer());
    const refBuf = await sharp(imgBuf)
      .resize(REF_IMAGE_MAX_DIM, REF_IMAGE_MAX_DIM, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
    const dataUrl = `data:image/jpeg;base64,${refBuf.toString("base64")}`;
    log.info("icon.ref.found", {
      name,
      source: top.url,
      image: imgUrl.slice(0, 120),
      ref_bytes: refBuf.length,
    });
    return dataUrl;
  } catch (e) {
    log.warn("icon.ref.failed", { name, error: (e as Error).message.slice(0, 120) });
    return null;
  }
}

// In-memory dedupe: concurrent ensureIcon calls for the same ingredient
// share one generation promise. Failed gens are not retried for 24h.
const inFlight = new Map<number, Promise<boolean>>();
const failedAt = new Map<number, number>();
const FAIL_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function iconExists(ingredientId: number): boolean {
  const db = getDb();
  const row = db
    .prepare(`SELECT 1 FROM icons WHERE ingredient_id = ?`)
    .get(ingredientId);
  return !!row;
}

// Insert (or replace) the webp BLOB for an ingredient.
function storeIcon(ingredientId: number, webp: Buffer): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO icons (ingredient_id, webp) VALUES (?, ?)
     ON CONFLICT(ingredient_id) DO UPDATE SET webp = excluded.webp, created_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`,
  ).run(ingredientId, webp);
}

// Generate (or reuse) the icon for an ingredient. Fire-and-forget: callers
// don't await this. Stores a 256×256 q80 webp BLOB in the icons table.
// Records the LLM call in llm_usage with tag "icon". Failed gens are not
// retried for 24h (in-memory). Returns true if an icon now exists.
export function ensureIcon(ingredientId: number, name: string, userId?: number | null): Promise<boolean> {
  // Fast path: already in DB.
  if (iconExists(ingredientId)) return Promise.resolve(true);
  // Cooldown: a recent failure means don't retry yet.
  const failed = failedAt.get(ingredientId);
  if (failed && Date.now() - failed < FAIL_COOLDOWN_MS) return Promise.resolve(false);
  // Dedupe concurrent calls.
  const existing = inFlight.get(ingredientId);
  if (existing) return existing;

  const p = (async (): Promise<boolean> => {
    const userToken = userId ? getUserOpenRouterToken(userId) : null;
    const apiKey = userToken ?? process.env.OPENROUTER_TOKEN;
    if (!apiKey) {
      log.warn("icon.gen.no_token", { ingredient_id: ingredientId });
      failedAt.set(ingredientId, Date.now());
      return false;
    }
    log.info("icon.gen.start", { ingredient_id: ingredientId, name, model: IMAGE_MODEL, own_key: !!userToken });
    try {
      // Best-effort reference image (non-fatal — falls back to text-only).
      const refDataUrl = await fetchReferenceImage(name);
      const inputReferences = refDataUrl
        ? [{ type: "image_url" as const, image_url: { url: refDataUrl } }]
        : undefined;
      // OpenRouter image models are served via the dedicated /api/v1/images
      // endpoint (NOT chat completions). Response: { data: [{ b64_json,
      // media_type }], usage }.
      const res = await fetch(`${OPENROUTER_BASE}/images`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(imageRequestBody(ICON_PROMPT(name), inputReferences)),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        const errObj = errBody ? (() => { try { return JSON.parse(errBody); } catch { return null; } })() : null;
        const fakeErr = { status: res.status, message: (errObj as { error?: { message?: string } })?.error?.message ?? errBody.slice(0, 200) };
        const friendly = friendlyOpenRouterError(fakeErr, !!userToken);
        log.warn("icon.gen.http_error", { ingredient_id: ingredientId, status: res.status, body: errBody.slice(0, 200), friendly: friendly ?? null });
        failedAt.set(ingredientId, Date.now());
        return false;
      }
      const json = (await res.json()) as {
        data?: Array<{ b64_json?: string; media_type?: string }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number };
      };
      const b64 = json.data?.[0]?.b64_json;
      if (!b64) {
        log.warn("icon.gen.no_image", { ingredient_id: ingredientId, name, keys: Object.keys(json) });
        failedAt.set(ingredientId, Date.now());
        return false;
      }
      const buf = Buffer.from(b64, "base64");
      // Strip the white backdrop → real alpha, then 256×256 webp.
      // Falls back to the un-keyed image on internal error so a failed
      // strip doesn't lose the freshly-generated icon entirely.
      const webp = await iconWebp(buf);
      storeIcon(ingredientId, webp);

      // Best-effort usage recording — the image response carries token
      // counts + cost when available. Non-fatal if absent.
      const usage = json.usage;
      if (usage) {
        recordLlmUsage({
          userId: userId ?? null,
          tag: "icon",
          model: IMAGE_MODEL,
          promptTokens: usage.prompt_tokens ?? 0,
          completionTokens: usage.completion_tokens ?? 0,
          totalTokens: usage.total_tokens ?? 0,
          costUsd: usage.cost ?? 0,
        });
      }
      log.info("icon.gen.ok", { ingredient_id: ingredientId, name, bytes: webp.length });
      return true;
    } catch (e: unknown) {
      const friendly = friendlyOpenRouterError(e, !!userToken);
      if (friendly) {
        log.warn("icon.gen.wallet_error", { ingredient_id: ingredientId, error: friendly });
      } else {
        log.warn("icon.gen.failed", { ingredient_id: ingredientId, error: (e as Error).message.slice(0, 120) });
      }
      failedAt.set(ingredientId, Date.now());
      return false;
    } finally {
      inFlight.delete(ingredientId);
    }
  })();

  inFlight.set(ingredientId, p);
  return p;
}

// Force-regenerate an icon: delete the existing BLOB (if any), clear the
// 24h failure cooldown, and fire a fresh ensureIcon. Used by the admin
// `regenerate_icon` agent tool ("reroll icon for walnuts") and could be
// wired to a future UI button. Returns true once a new icon is stored.
export async function regenerateIcon(
  ingredientId: number,
  name: string,
  userId?: number | null,
): Promise<boolean> {
  const db = getDb();
  db.prepare(`DELETE FROM icons WHERE ingredient_id = ?`).run(ingredientId);
  failedAt.delete(ingredientId);
  inFlight.delete(ingredientId);
  return ensureIcon(ingredientId, name, userId);
}

// Read the webp BLOB for an ingredient (or null when absent). The icon
// endpoint serves this directly with immutable cache headers.
export function readIcon(ingredientId: number): Buffer | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT webp FROM icons WHERE ingredient_id = ?`)
    .get(ingredientId) as { webp: Buffer } | undefined;
  return row?.webp ?? null;
}

// ─── Meal icons ────────────────────────────────────────────────────────
// Icon cache for MULTI-ingredient meals, keyed on the meal's sorted
// distinct ingredient_ids ("mi:3,17,42") — NOT on the description text.
// Description keying fragmented the cache: the same food logged as
// "1 bar of barebells banana dream protein bar" and later "1 barebells
// banana dream protein bar" missed the cache and paid for a second
// generation of the same dish. Keying on the ingredient set makes the
// icon canonical per food combination, shared across phrasings AND users.
// Single-ingredient meals never land here — they reuse the ingredient's
// canonical icon (one image per food, reused everywhere).

// Canonical set key for a meal's ingredient ids: sorted unique ids joined
// by "," with an "mi:" prefix (namespaces the key away from any legacy
// description-keyed rows). Returns null for fewer than 2 distinct
// ingredients — single-item (and empty) meals use the ingredient-icon
// path instead of a meal icon.
export function mealIconSetKey(ingredientIds: number[]): string | null {
  const ids = [...new Set(ingredientIds)].sort((a, b) => a - b);
  if (ids.length < 2) return null;
  return `mi:${ids.join(",")}`;
}

function mealIconExists(key: string): boolean {
  const db = getDb();
  const row = db
    .prepare(`SELECT 1 FROM meal_icons WHERE description_key = ?`)
    .get(key);
  return !!row;
}

// Look up the content hash for a meal's ingredient set (or null when no
// icon exists yet — single-item meals always null; they use the
// ingredient icon). The hash is the URL key for /api/meal-icons/:hash —
// opaque and stable per image content.
export function mealIconHashForItems(
  ingredientIds: number[],
): string | null {
  const key = mealIconSetKey(ingredientIds);
  if (!key) return null;
  const db = getDb();
  const row = db
    .prepare(`SELECT content_hash FROM meal_icons WHERE description_key = ?`)
    .get(key) as { content_hash: string | null } | undefined;
  return row?.content_hash ?? null;
}

// True when a meal icon for this ingredient set is generating or about to
// be (callers fire ensureMealIcon right after this lookup). False when a
// recent failure put the key in the 24h cooldown — the client uses this to
// decide whether re-polling for the finished icon is worthwhile.
export function mealIconPendingForItems(ingredientIds: number[]): boolean {
  const key = mealIconSetKey(ingredientIds);
  if (!key) return false;
  const failed = mealFailedAt.get(key);
  return !(failed && Date.now() - failed < FAIL_COOLDOWN_MS);
}

// Content-addressed URL key: sha256(webp)[..16 hex]. The icon URL is derived
// from the image bytes, not the per-DB-sequence rowid — so the immutable
// browser cache can never alias one meal's icon to another's (two DB copies
// with different rowids still produce identical URLs only when the content
// is identical), and an admin reroll automatically cache-busts (new webp →
// new URL). Keeps meal text out of the URL, same as the numeric id did.
function iconContentHash(webp: Buffer): string {
  return createHash("sha256").update(webp).digest("hex").slice(0, 16);
}

function storeMealIcon(key: string, description: string, webp: Buffer): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO meal_icons (description_key, description, webp, content_hash) VALUES (?, ?, ?, ?)
     ON CONFLICT(description_key) DO UPDATE SET webp = excluded.webp, description = excluded.description, content_hash = excluded.content_hash, created_at = strftime('%Y-%m-%dT%H:%M:%SZ','now')`,
  ).run(key, description, webp, iconContentHash(webp));
}

// In-memory dedupe for concurrent meal-icon gens + per-key failure cooldown.
const mealInFlight = new Map<string, Promise<boolean>>();
const mealFailedAt = new Map<string, number>();

// Names for the set's ingredient ids — prompt enrichment so sparse meal
// descriptions ("lunch") still tell the image model what food is in the
// dish. Caller order, deduped, missing rows skipped.
function ingredientNames(ids: number[]): string[] {
  const db = getDb();
  const distinct = [...new Set(ids)];
  const ph = distinct.map(() => "?").join(",");
  const rows = db
    .prepare(`SELECT id, name FROM ingredients WHERE id IN (${ph})`)
    .all(...distinct) as { id: number; name: string }[];
  const byId = new Map(rows.map((r) => [r.id, r.name]));
  return distinct
    .map((id) => byId.get(id))
    .filter((n): n is string => !!n);
}

// Fire-and-forget: generate (or reuse) the icon for a multi-ingredient
// meal, keyed on its ingredient set. The description is only the image-gen
// prompt (the first-seen phrasing for this food combination) and STICKS:
// once an icon exists this returns early, so later meals with the same
// ingredients but a different (even richer) description reuse the stored
// icon — one canonical image per food combination, never a re-gen. Only an
// admin reroll replaces it (with the rerolled meal's description).
// Returns true if an icon now exists.
export function ensureMealIcon(
  ingredientIds: number[],
  description: string,
  userId?: number | null,
): Promise<boolean> {
  const key = mealIconSetKey(ingredientIds);
  if (!key) return Promise.resolve(false);
  if (mealIconExists(key)) return Promise.resolve(true);
  const failed = mealFailedAt.get(key);
  if (failed && Date.now() - failed < FAIL_COOLDOWN_MS) return Promise.resolve(false);
  const existing = mealInFlight.get(key);
  if (existing) return existing;

  const p = (async (): Promise<boolean> => {
    const userToken = userId ? getUserOpenRouterToken(userId) : null;
    const apiKey = userToken ?? process.env.OPENROUTER_TOKEN;
    if (!apiKey) {
      log.warn("icon.meal.gen.no_token", { key });
      mealFailedAt.set(key, Date.now());
      return false;
    }
    log.info("icon.meal.gen.start", { key, description, model: IMAGE_MODEL, own_key: !!userToken });
    try {
      // Prompt enrichment: description (how it's served) + ingredient
      // names (what's in it — rescues sparse descriptions like "lunch").
      const contains = ingredientNames(ingredientIds);
      const refDataUrl = await fetchReferenceImage(description);
      const inputReferences = refDataUrl
        ? [{ type: "image_url" as const, image_url: { url: refDataUrl } }]
        : undefined;
      const res = await fetch(`${OPENROUTER_BASE}/images`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(imageRequestBody(MEAL_ICON_PROMPT(description, contains), inputReferences)),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        const errObj = errBody ? (() => { try { return JSON.parse(errBody); } catch { return null; } })() : null;
        const fakeErr = { status: res.status, message: (errObj as { error?: { message?: string } })?.error?.message ?? errBody.slice(0, 200) };
        const friendly = friendlyOpenRouterError(fakeErr, !!userToken);
        log.warn("icon.meal.gen.http_error", { key, status: res.status, body: errBody.slice(0, 200), friendly: friendly ?? null });
        mealFailedAt.set(key, Date.now());
        return false;
      }
      const json = (await res.json()) as {
        data?: Array<{ b64_json?: string; media_type?: string }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number };
      };
      const b64 = json.data?.[0]?.b64_json;
      if (!b64) {
        log.warn("icon.meal.gen.no_image", { key, description, keys: Object.keys(json) });
        mealFailedAt.set(key, Date.now());
        return false;
      }
      const buf = Buffer.from(b64, "base64");
      const webp = await iconWebp(buf);
      storeMealIcon(key, description, webp);

      const usage = json.usage;
      if (usage) {
        recordLlmUsage({
          userId: userId ?? null,
          tag: "icon",
          model: IMAGE_MODEL,
          promptTokens: usage.prompt_tokens ?? 0,
          completionTokens: usage.completion_tokens ?? 0,
          totalTokens: usage.total_tokens ?? 0,
          costUsd: usage.cost ?? 0,
        });
      }
      log.info("icon.meal.gen.ok", { key, description, bytes: webp.length });
      return true;
    } catch (e: unknown) {
      const friendly = friendlyOpenRouterError(e, !!userToken);
      if (friendly) {
        log.warn("icon.meal.gen.wallet_error", { key, error: friendly });
      } else {
        log.warn("icon.meal.gen.failed", { key, error: (e as Error).message.slice(0, 120) });
      }
      mealFailedAt.set(key, Date.now());
      return false;
    } finally {
      mealInFlight.delete(key);
    }
  })();

  mealInFlight.set(key, p);
  return p;
}

// Force-regenerate a meal's icon by meal id: drops the cached BLOB (if
// any), clears cooldown, refires. A single-ingredient meal has no meal
// icon of its own — its canonical image IS the ingredient icon, so this
// regenerates that instead (shared everywhere the ingredient appears).
// Reads the meal + items straight from the DB (admin tool path; meal icons
// are shared across users, so no user scoping). The sync part resolves
// what to reroll; `done` resolves once the new icon is stored.
export function regenerateMealIcon(
  mealId: number,
  userId?: number | null,
): { kind: "ingredient" | "meal" | "not_found"; done: Promise<boolean> } {
  const db = getDb();
  const meal = db
    .prepare(`SELECT description FROM meals WHERE id = ?`)
    .get(mealId) as { description: string } | undefined;
  if (!meal) return { kind: "not_found", done: Promise.resolve(false) };
  const ids = (
    db
      .prepare(`SELECT ingredient_id FROM meal_items WHERE meal_id = ?`)
      .all(mealId) as { ingredient_id: number }[]
  ).map((r) => r.ingredient_id);
  const key = mealIconSetKey(ids);
  if (!key) {
    const ing = db
      .prepare(`SELECT name FROM ingredients WHERE id = ?`)
      .get(ids[0]) as { name: string } | undefined;
    if (!ing) return { kind: "not_found", done: Promise.resolve(false) };
    return {
      kind: "ingredient",
      done: regenerateIcon(ids[0], ing.name, userId),
    };
  }
  db.prepare(`DELETE FROM meal_icons WHERE description_key = ?`).run(key);
  mealFailedAt.delete(key);
  mealInFlight.delete(key);
  return {
    kind: "meal",
    done: ensureMealIcon(ids, meal.description, userId),
  };
}

// Read the cached webp BLOB for a meal icon by its content hash (or null
// when absent). The hash never leaks the meal text into the URL.
export function readMealIconByHash(hash: string): Buffer | null {
  const db = getDb();
  const row = db
    .prepare(`SELECT webp FROM meal_icons WHERE content_hash = ?`)
    .get(hash) as { webp: Buffer } | undefined;
  return row?.webp ?? null;
}
