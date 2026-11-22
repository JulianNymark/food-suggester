# Food Suggester

> Tired of having to think about what to eat every day?! What if you had an
> assistant that kept track of what you did eat, and gave you a really good
> candidate based on several factors such as preferential: ease of making/speed,
> food preference and allergies, past history...!

An LLM dietitian-type agent. It tracks what you eat, fetches missing nutrition
data online, builds up a knowledge base of ingredients and their nutrients, and
suggests meals that cover your actual nutrient gaps — respecting your diet,
allergies, and how much effort you want to put in.

Just host it, drop in an OpenRouter token, and you're running your own
data-driven dietitian.

## How it works

- **You chat.** "today i ate some chana masala, a largeish portion" — the agent
  breaks it into ingredients, resolves portions, and stores everything.
- **It learns.** When it meets an ingredient or nutrient it doesn't have data
  for, it searches the web (USDA FoodData Central first, then general web),
  stores the result, and reuses it next time — so calls get cheaper over time.
- **It builds world understanding.** ~35 well-established nutrients (macros,
  vitamins, minerals, the essential fatty acids) ship pre-seeded with sourced
  RDI/DV values, so common tracking works out of the box. Anything else it
  encounters — an exotic nutrient in an ingredient you log — gets looked up
  via web search and stored with its source URL, auditable on the
  **Nutrients** page.
- **It suggests data-driven meals.** Suggestions aren't a gut-feel random pick.
  The agent checks your current nutrient gaps, polls stored ingredients that
  cover those gaps, then searches the web for "meals with X" — so you get a
  candidate that actually fits what your body needs today.
- **What you see == what the agent sees.** The UI and the agent use the same
  HTTP API. Every page renders the same data the agent reads and edits.
- **Scan or snap to log.** A barcode scanner button (ZXing, all browsers)
  hits OpenFoodFacts for packaged products; a camera button snaps a plate
  photo, sends it to a separate vision model (`VISION_MODEL`, defaults to
  `google/gemini-3.7-flash` — the agent model `glm-5.2` is text-only),
  and returns an editable ingredient list before logging. The photo bytes
  never touch disk or any table.
- **Bring your own key.** The shared OpenRouter wallet can run dry. Each
  user can add their own OpenRouter API key in Preferences — requests then
  route through their account, guaranteeing tokens and uninterrupted usage.

## Stack

- **Next.js 15** (App Router, standalone output) — React UI + API in one process
- **SQLite** (`better-sqlite3`) on a fly.io volume — single file, zero-ops
- **OpenRouter** → `z-ai/glm-5.2` — cheap, good agent-loop model
- **USDA FoodData Central** — primary nutrition source (free key, 1000 req/hr)
- **`open-websearch`** — keyless web search (DuckDuckGo + Brave) for fallbacks
  and meal ideas
- **fly.io** — single container, Stockholm region

## Quick start (local dev)

```bash
pnpm install
touch .env   # fill in the vars below (at minimum OPENROUTER_TOKEN, USDA_TOKEN, SESSION_SECRET)
pnpm dev
```

Open http://localhost:3000.

Required env vars:

| Var | Purpose |
|---|---|
| `OPENROUTER_TOKEN` | OpenRouter API key for the LLM agent (shared wallet; users may add their own in Preferences) |
| `USDA_TOKEN` | USDA FoodData Central API key (free, 1000 req/hr) |
| `SESSION_SECRET` | Long random string for signing session cookies |
| `BASE_URL` | Public URL of the deployment (used for self-referential links) |
| `VISION_MODEL` | Optional. OpenRouter model slug for photo meal breakdown (default `google/gemini-3.7-flash`). Must support image input. |
| `IMAGE_MODEL` | Optional. OpenRouter model slug for ingredient icon generation (default `google/gemini-3.1-flash-image-preview`). Must support image output. |
| `AGENT_RATE_LIMIT_PER_HOUR` | Optional. Max chat messages per user per hour (default 30) |
| `DATA_DIR` | Optional. Where `food.db` lives (default `./data`) |
| `LOG_LEVEL` | Optional. `debug` for verbose logs (default `info`) |

The SQLite file lives at `./data/food.db` locally (gitignored).

## Database migrations

Schema changes are tracked via a `schema_migrations` table (Flyway-style).
Each migration is a numbered function in `src/lib/db.ts` — runs exactly
once, recorded with a timestamp, never re-run.

**To add a new migration:**

1. Increment the version number (next = `MIGRATIONS.length + 1`)
2. Add a new entry to the `MIGRATIONS` array in `src/lib/db.ts`
3. Never reuse a version number or edit a shipped migration

```ts
{
  version: 13,
  description: "what this migration does",
  up: (db) => {
    // Idempotent check (column exists? value present?) as a safety net
    // for DBs that predate the tracking system. After first run, the
    // tracking table is the sole gatekeeper.
    ...
  },
}
```

Migrations run on every boot but only unapplied ones execute. Each is
wrapped in a transaction with the tracking insert — if it fails, the DB
rolls back and the migration isn't marked as applied. Logs to console:
`[db] migration 13 applied: ...`.

## Using it

Chat on the home page is the main interface — tell the agent what you ate
("today i had oats with banana for breakfast, a chicken salad for lunch, and
two chapatis with dal for dinner") and it logs each meal, breaking it into
ingredients and looking up nutrition (USDA first, then web search). Ask
"what am I short on today?" and it checks your nutrient gaps against stored
RDI values; ask for a meal suggestion and it picks ingredients that cover
your actual deficits and searches the web for ideas.

Common nutrients ship pre-seeded with sourced RDI values (see the
**Nutrients** page). Anything else the agent hasn't seen — an exotic
nutrient in an ingredient you log — gets looked up via web search the first
time it's encountered, and stored with its source URL so you can audit it.

The **History** page lists every meal with its ingredients and nutrition, and
lets you edit or delete. **Preferences** sets diet, allergies, dislikes, and
a quick&easy flag — the agent respects all of these when suggesting meals.

## Deploy to fly.io

```bash
fly launch          # creates the app + a 1GB volume named "data"
fly secrets import < .env   # sync OPENROUTER_TOKEN, USDA_TOKEN, etc.
fly deploy
```

`fly.toml` is preconfigured: region `arn`, internal port `8080`, volume mounted
at `/data` (where the SQLite file lives). The Dockerfile builds the Next.js
standalone output on `node:22-slim`.

### a7s analytics

The app serves the tracker at `/a7s/script.js` and receives events at `/a7s/e`.
Neither route checks Global Privacy Control (`Sec-GPC`) or Do Not Track (`DNT`).
The app does not send custom events or attach user account IDs to analytics.

Register the exact production hostname in a7s and set `A7S_PROXY_TOKEN` as a
Fly secret, using a proxy token for site `s_e3ebwmkd8s`. The event route trusts
`Fly-Client-IP` from direct Fly Proxy ingress; review that trust if adding a CDN
or another ingress path. After deployment, check that a pageview appears for
this site in Shaper. An empty `204` alone does not confirm ingestion.

## Model provider selection

The agent runs on OpenRouter's `z-ai/glm-5.2`. OpenRouter routes each request
to one of several upstream providers (AkashML, SiliconFlow, Novita, …) that
serve the same model. Each provider has its own data-handling policy, country,
and throughput — and since the model is the same, which one handles your data
is a privacy decision the user should make for themselves.

**Where to configure:** the **Preferences** page has a *Model provider*
section listing every eligible provider as a table. Check the ones you're
comfortable with; the agent then pins every LLM call (chat, meal breakdown,
nutrition lookups) to your selection via OpenRouter's `provider.order` field.
Leave them all unchecked to let OpenRouter choose automatically.

### How the list is filtered

The table is pre-filtered so the choice is easy:

- **fp8 only.** GLM-5.2 ships in fp8 and fp4 quantizations; fp8 is the
  higher-fidelity option and is fine for this agent's work, so fp4 is hidden.
- **Under $4.40 / million output tokens.** You don't pay directly, but the
  host's OpenRouter credit does — this keeps cost predictable without the
  user having to think about it.
- **Price is not shown.** Since the user isn't paying, price would just be
  noise; the cost ceiling is enforced silently instead.

### The "Zero retention" badge

OpenRouter marks each provider with a **Zero Data Retention (ZDR)** policy.
A ZDR provider certifies that it will **not store your prompts or
completions for any period** after fulfilling the request — no logging, no
training, no retention for abuse-scanning or legal holds. Providers that
retain (even if they don't train) are shown as "May retain" in the table.

All three default providers — `akashml/fp8`, `siliconflow/fp8`, and
`novita/fp8` — carry the ZDR badge, so the app's meal/health data is never
stored at the inference provider. (OpenRouter itself also has a ZDR policy by
default; see [their privacy docs](https://openrouter.ai/docs/guides/privacy/provider-logging).)

### What the table shows

| Column | Meaning |
|---|---|
| **Provider** | The upstream's display name and its OpenRouter tag (e.g. `novita/fp8`) |
| **Throughput** | Tokens/sec. OpenRouter's API doesn't expose this for GLM-5.2 yet, so the values are a hand-scraped snapshot (hover for the date); live API data takes over if/when it appears. |
| **Latency** | Time-to-first-token in seconds, from the same scraped snapshot. |
| **Uptime** | 30-day uptime % from OpenRouter's live API. |
| **Region** | Emoji flag of the provider's headquarters / datacenter — hover for the country name. This is where your data is processed. |
| **Retention** | "Zero retention" (ZDR) or "May retain", per the provider's policy |

Every column is sortable — click a header to reorder the table (defaults to
throughput, descending).

## Auth model

Server-side revocable sessions. Login creates a random 32-byte bearer token
stored (as sha256) in a `sessions` table joined to the user; the cookie
carries the raw token. Sessions slide (extend on use when <15d remain) and
expire after 30d. Logout deletes the row, so a replayed cookie no longer
resolves. "Log out everywhere" (Preferences → Your data) deletes every
session for the user except the current one. Pre-migration-21 HMAC cookies
became invalid at deploy — users re-login once. The first registered user
becomes admin. Admins can turn off public registration and create one-off
users.

## Project status

All eight build milestones are complete — see [PLAN.md](./PLAN.md) for the
full technical + functional spec. The app is usable end-to-end: chat-driven
meal logging, web-fallback nutrition lookups, self-bootstrapping RDI values,
data-driven meal suggestions, preferences, and history.
