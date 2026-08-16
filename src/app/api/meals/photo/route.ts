import { requireUser } from "@/lib/auth";
import { handleApiError, json, apiError } from "@/lib/api";
import { analyzeMealPhoto } from "@/lib/vision";
import { attachCandidates, MealError } from "@/lib/meals";
import { log } from "@/lib/log";

const MAX_BYTES = 4 * 1024 * 1024; // 4MB

// Photo → vision model → editable confirm. Accepts a single "image" file in
// multipart/form-data, validates it's an image ≤4MB, sends the JPEG bytes to
// the vision model (never to disk / any table), then attaches db_match +
// USDA + Fineli candidates per item so the user can correct mismatches in
// the confirm card before logging via POST /api/meals.
export async function POST(req: Request) {
  try {
    const me = await requireUser();
    const form = await req.formData().catch(() => null);
    if (!form) return apiError(400, "bad_request", "expected multipart/form-data");
    const file = form.get("image");
    if (!(file instanceof File)) return apiError(400, "bad_request", "image file required");
    if (!file.type.startsWith("image/"))
      return apiError(400, "bad_request", "file must be an image");
    if (file.size > MAX_BYTES)
      return apiError(413, "too_large", `image must be ≤ ${MAX_BYTES} bytes (4MB)`);

    const buf = Buffer.from(await file.arrayBuffer());
    const base64 = buf.toString("base64");

    let items;
    try {
      items = await analyzeMealPhoto(base64, me.id);
    } catch (e) {
      log.warn("photo.vision_failed", { user_id: me.id, error: (e as Error).message.slice(0, 120) });
      // Empty items → caller shows "couldn't analyze photo" message.
      return json({ items: [] });
    }
    if (items.length === 0) {
      return json({ items: [] });
    }

    // Attach candidates so the user can correct a mismatch before logging.
    const withCandidates = await Promise.all(items.map((it) => attachCandidates(it)));
    return json({ items: withCandidates });
  } catch (e) {
    if (e instanceof MealError)
      return apiError(400, e.code, e.message, e.retryHint);
    return handleApiError(e);
  }
}
