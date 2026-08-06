# Food Suggester — Plan

> Tired of thinking about what to eat every day? An LLM dietitian agent that tracks what you ate, fetches missing nutrition data online, and suggests meals that cover your actual nutrient gaps — respecting your preferences, allergies, and history.

Single Docker container on fly.io. SQLite file. OpenRouter (`z-ai/glm-5.2`) for the agent loop. One shared HTTP API (Next.js route handlers) used by both the React UI and the agent's tools — **what you see == what the agent sees (and can edit)**.

Chat history is deliberately minimal: a rolling 1–2 message window per user kept only for context-dependent follow-ups ("scratch that, remove it" → "it" = the meal just added). No long-term transcript storage. This forces the agent to be **data-focused** — it reads current DB state via tools rather than replaying past conversation. The window is wiped as soon as it slides out.

---

## 1. Technical Requirements

### 1.1 Stack
| Concern | Choice | Why |
|---|---|---|
| Framework | **Next.js 15** (App Router, `output: 'standalone'`) | One process = React server components + route handlers (API); TS-native; single tiny container via standalone build; React components for compartmentalization |
| DB | **SQLite** via `better-sqlite3` (single file on fly volume) | Sync API is fine in Node runtime route handlers (NOT edge runtime — DB routes must opt out of edge); plenty for personal/family use; zero-ops |
| LLM | **OpenRouter** → `z-ai/glm-5.2` (OpenAI-compatible SDK) | Good agent loop + cheap. Key from `OPENROUTER_TOKEN` env var |
| Nutrition data | **USDA FoodData Central** (primary, keyed) + **web search + LLM extraction** (fallback) | USDA covers generic ingredients (not just barcodes); free key, 1000 req/hr. Key from `USDA_TOKEN`. Fallback covers dishes/exotic items USDA lacks |
| Web search | **`open-websearch`** npm daemon (inspired by `llm-money-brrr/src/search.ts`) | Keyless DuckDuckGo+Brave; `webSearch()` + `webFetch()` helpers with retries; desired randomness for suggestion variety |
| Hosting | **fly.io**, `primary_region = "arn"`, 1 machine, 1 volume | Per fly skill |
| Frontend | Next.js server components + minimal client components for chat/CRUD interactivity + `<progress>` bars | No separate build step; React components compartmentalize UI; standalone output keeps container tiny |

### 1.2 Container / fly.io
- `Dockerfile`: `node:22-slim`, `pnpm install --prod`, `next build` (standalone output), non-root user, expose 8080.
- `fly.toml`: `primary_region = "arn"`, `[http_service] internal_port = 8080`, `[mounts]` source = `data`, destination = `/data` (SQLite file lives at `/data/food.db`).
- Env vars: `OPENROUTER_TOKEN` (required, from `.env`), `USDA_TOKEN` (recommended, from `.env`), `SESSION_SECRET` (cookie signing), `BASE_URL` (public URL).
- README documents: `fly secrets import < .env` to sync secrets to fly.
- Healthcheck: `GET /api/health` → `{ok:true}`.

### 1.3 Storage schema (SQLite)
All per-user isolated via `user_id` FK. Timestamps ISO-8601 UTC.

```
users(id, username UNIQUE, is_admin BOOL, created_at)
                       -- first registered user → is_admin=1 automatically
settings(id UNIQUE single-row)
  -- registration_open BOOL (default 1; admin can flip to 0)
preferences(user_id PK, diet TEXT, allergies TEXT, quick_easy BOOL,
            disliked_ingredients TEXT, notes TEXT, updated_at)
  -- diet enum: omnivore|vegetarian|vegan|pescatarian|halal|kosher|other
nutrients(id, slug UNIQUE, name, unit, category, rdi_value REAL,
          rdi_source_url, rdi_source_name, rdi_fetched_at, notes, created_at)
  -- EMPTY at boot. Agent populates over time via web search.
  -- slug = canonical key (e.g. "vitamin_c"); name = display ("Vitamin C")
  -- unit = e.g. "mg"; category = macro|vitamin|mineral|other
  -- rdi_* = the agent's best-known RDI for a general adult, WITH source URL
  --   so the agent (and user) can judge validity. No RDI known → NULL.
ingredients(id, name UNIQUE, source TEXT, usda_fdc_id, last_verified_at, raw JSON)
ingredient_nutrients(id, ingredient_id FK, nutrient_slug FK, amount_per_100g REAL,
                     unit TEXT, source TEXT, fetched_at)
  -- joins to nutrients.slug. If a nutrient_slug has no row in `nutrients` yet,
  -- the agent is prompted to look it up + store it.
meals(id, user_id FK, description TEXT, eaten_at TEXT, notes TEXT, created_at, updated_at)
meal_items(id, meal_id FK, ingredient_id FK, grams REAL, portion_text TEXT)
  -- grams is the resolved weight; portion_text keeps the user's phrasing ("largeish portion")

-- NO chat_messages table. Chat history is a rolling 1–2 message window held
-- in-memory (or a tiny LRU keyed by user_id), wiped as it slides out. This
-- keeps the agent data-focused: it re-reads DB state via tools each turn
-- rather than leaning on stored conversation.
```

Why no raw SQL tool: schema is fixed, agent gets typed CRUD tools (§2). Cheaper, safer, fewer hallucinated queries.

### 1.4 Nutrient vocabulary + RDI — fully data-driven (no hardcoding)
The nutrient set and RDI values are **not hardcoded**. The `nutrients` table starts empty. The agent builds world understanding over time:

1. **First run** (`list_nutrients` returns empty) → agent intuits it should populate common nutrients. Searches the web for "RDI recommended daily intake common vitamins minerals proteins", stores each with its source URL. The LLM judges source validity (prefers NIH/EFSA/Mayo Clinic over random blogs; stores source name + URL so it's auditable).
2. **On encounter** — whenever the agent processes an ingredient whose nutrients include a `nutrient_slug` not yet in `nutrients` (or one that exists but has `rdi_value IS NULL`), it triggers `lookup_nutrient_rdi` → web search → store with source.
3. **Progress bars** render against the stored RDI for each nutrient. No RDI known → bar shows "RDI unknown" and the agent is nudged to look it up. Over-100% renders in a different color; label shows actual %.
4. **Source validity** — the LLM uses judgement: if a web source looks dubious (no authoritative domain, conflicting wildly with other sources), it can search again or cross-reference. The stored `rdi_source_url` + `rdi_source_name` make this auditable by the user too.

This means the nutrient vocabulary grows organically — if an exotic nutrient (e.g. "choline", "molybdenum") appears in USDA data, the agent learns about it and looks up its RDI rather than silently dropping it.

### 1.5 Auth model (trust-based, no passwords)
- First visit, no `user_id` cookie → redirect to `/login`.
- `/login`: enter username. If `registration_open=0` and username doesn't exist → reject with "Registration is closed. Ask an admin." If exists → set signed cookie `user_id`, done.
- `user_id` cookie (HMAC-signed) = session. No passwords. Client-side it's just the cookie; "logout" clears it.
- First user ever to register → `is_admin=1`.
- Admin page (`/admin`, admin-only): flip `registration_open`, list users, create user (one-off), delete user, promote/demote admin.
- All API endpoints require a valid `user_id` cookie except `/login`, `/api/health`, and admin endpoints (which require admin).

### 1.6 Pages (server-rendered)
| Route | Purpose |
|---|---|
| `/` | Chat home + today's nutrition summary (progress bars, summed across today's meals) |
| `/history` | Consumption history — list meals, edit/delete (CRUD UI calling same API) |
| `/ingredients` | Browse/search stored ingredients |
| `/ingredients/[id]` | Per-ingredient nutrition breakdown (progress bars vs RDI per 100g) |
| `/preferences` | Set diet, allergies, quick&easy, dislikes, notes |
| `/admin` | Admin controls (users + registration toggle) |
| `/login` | Username entry |

### 1.7 API (shared by UI + agent tools)
All under `/app/api/*/route.ts` (Next.js route handlers, **Node runtime** — never edge, because `better-sqlite3` is sync/native). JSON in/out. Errors use a stable shape:
```json
{"error": {"code": "not_found", "message": "ingredient 'foobar' not found; call lookup_ingredient first", "retry_hint": "lookup_ingredient"}}
```
This shape is what the agent loop parses to self-correct.

| Method | Path | Used by | Notes |
|---|---|---|---|
| GET | `/api/health` | fly healthcheck | |
| POST | `/api/login` | UI | `{username}` → sets cookie |
| POST | `/api/logout` | UI | |
| GET | `/api/me` | UI+agent | current user + preferences |
| PUT | `/api/preferences` | UI+agent | diet/allergies/etc |
| GET | `/api/meals?date_from&date_to` | UI+agent | list consumption |
| POST | `/api/meals` | UI+agent | add meal (auto-resolves ingredients) |
| PATCH | `/api/meals/{id}` | UI+agent | edit (fix wrong meal, undo) |
| DELETE | `/api/meals/{id}` | UI+agent | undo entirely |
| GET | `/api/ingredients?q&limit` | UI+agent | search stored |
| GET | `/api/ingredients/{id}` | UI+agent | one with nutrients |
| POST | `/api/ingredients/lookup` | agent | fetch+store by name (USDA→web fallback) |
| GET | `/api/nutrition/summary?date` | UI+agent | day's totals vs RDI |
| GET | `/api/nutrition/gaps?date` | agent | which nutrients are under-target today → drives suggestions |
| POST | `/api/search/web` | agent | proxy web search (DuckDuckGo) |
| POST | `/api/chat` | UI | send user msg → run agent loop → return assistant msg + transcript |
| Admin: | `/api/admin/users`, `/api/admin/registration`, etc | UI | admin-only |

---

## 2. Functional Requirements — Agent Tools

### 2.1 Agent loop
- Endpoint `POST /api/chat` (route handler, Node runtime) runs the loop server-side (UI just sends user text, gets final assistant text + tool transcript back).
- **Rate limit**: per-user token-budget cap (e.g. N messages / M tokens per hour) to prevent token drain. Returns 429 with retry time when exceeded. Implemented in milestone 5.
- Loop: system prompt (incl. user preferences + today's gaps) → rolling 1–2 msg window + new user msg → model → tool calls → execute → feed results → repeat until model emits final assistant text. Max ~10 iterations, hard cap.
- Model: `openrouter/z-ai/glm-5.2`, OpenAI-compatible tool-calling via `openai` SDK pointed at OpenRouter base URL.
- Tools are **the same `/api/*` endpoints**, wrapped as function-call schemas. The agent never sees SQL. Each tool maps 1:1 to an API call; the loop runner does the internal call and returns the JSON (or the error shape).
- System prompt instructs: always `get_nutrition_gaps` before suggesting; always `lookup_ingredient` (and store) for any ingredient not yet in DB; prefer data-driven suggestions over gut-feel; rely on current DB state, not conversation history. **Nutrient/RDI bootstrap:** if `list_nutrients` returns empty (fresh install), proactively `search_web` for "RDI recommended daily intake common vitamins minerals proteins" and populate `nutrients` with sources. Whenever a nutrient is encountered (in ingredient data or gaps) that has no row or `rdi_value IS NULL`, call `lookup_nutrient_rdi` → store with source URL + name. Judge source validity: prefer NIH/EFSA/Mayo Clinic/WHO over random blogs; if a source looks dubious, search again or cross-reference.

### 2.2 Tool catalog (locked-down, one job each)
Per tool-design best practices: focused name, typed schema, enum where closed, validate before exec, actionable error returns.

| Tool | Schema (args) | Returns | Error hints |
|---|---|---|---|
| `get_user_preferences` | — | diet, allergies, quick_easy, dislikes | — |
| `set_user_preferences` | diet(enum), allergies(string), quick_easy(bool), dislikes(string), notes(string) | ok | invalid_diet → list valid values |
| `get_nutrition_summary` | date(date, default today) | per-nutrient {amount, rdi, pct} | — |
| `get_nutrition_gaps` | date(default today) | nutrients under 80% RDI, sorted by deficit | — |
| `list_meals` | date_from, date_to | meals with items | — |
| `add_meal` | description(string), eaten_at(date), portion_text(string) | meal + resolved items | auto-breaks into ingredients, looks up each |
| `update_meal` | meal_id(int), description?, eaten_at?, notes? | updated meal | not_found → call list_meals |
| `delete_meal` | meal_id(int) | ok | not_found → call list_meals |
| `breakdown_meal` | description(string) | [{ingredient_name, grams, portion_text}] | LLM judgment + web search if uncertain; does NOT store |
| `lookup_ingredient` | name(string) | ingredient + nutrients (fetches+stores if missing) | not_found → try web_search |
| `get_ingredient` | name_or_id | ingredient + nutrients | not_found → call lookup_ingredient |
| `search_ingredients` | q(string), limit(int ≤50) | [ingredients] | — |
| `update_ingredient_nutrition` | ingredient_id(int) | re-fetches + overwrites | suspicion-flagged by user |
| `list_nutrients` | — | known nutrients + which have RDI populated | — |
| `lookup_nutrient_rdi` | slug_or_name(string) | nutrient + rdi_value (fetches+stores if missing) | not_found → search_web |
| `search_web` | query(string) | [{title, url, snippet}] | rate-limited per session |
| `web_fetch` | url(string) | page content (text) | fetch error |
| `suggest_meals` | gaps(from get_nutrition_gaps), preferences | candidate meals w/ reasoning | data-driven: poll ingredients covering gaps → search_web "meals with X" → return |

`add_meal` flow (the core one): description → `breakdown_meal` (LLM + web if needed) → for each ingredient, `get_ingredient`; if missing → `lookup_ingredient` (USDA → web fallback) → store → create `meal_items` with grams → return meal + per-nutrient delta. All atomic per meal.

`suggest_meals` flow: `get_nutrition_gaps` → pick ingredient candidates from DB that cover top gaps (SQL: ingredients whose nutrients overlap deficits) → `search_web` "meals with {ingredient}" → pick a meal (some noise welcome) → `breakdown_meal` → ensure all ingredients' nutrition is stored (lookup missing) → return meal + why-it-fits + ease score. Respects diet/allergies/dislikes filters in SQL candidate step.

### 2.3 Error returns (agent-recoverable)
Every tool returns the §1.7 error shape. Examples:
- `lookup_ingredient("foobar")` miss → `{code:"not_found", message:"USDA + web both miss for 'foobar'; try a more generic name or call search_web", retry_hint:"search_web"}`
- `add_meal` with unparseable portion → `{code:"ambiguous_portion", message:"couldn't resolve 'largeish' to grams; ask user to clarify"}` — agent then asks the user, not silently guesses.

---

## 3. Build Order (milestones)

1. **Skeleton**: Next.js app (App Router, standalone output), SQLite schema + init on boot, `/api/health`, Dockerfile, fly.toml, deploy empty. ✅ deploy works.
2. **Auth + users**: `/login`, cookie, first-user=admin, admin endpoints, registration toggle.
3. **Ingredient + nutrition core**: USDA fetcher, nutrient vocab mapping, `lookup_ingredient`/`get_ingredient`/`search_ingredients`, `/ingredients` pages with `<progress>` bars.
4. **Meals CRUD**: `breakdown_meal` (LLM-only first), `add_meal`/`list`/`update`/`delete`, `/history` page, `/` daily summary.
5. **Agent loop**: OpenRouter client, tool schemas, `/api/chat`, chat UI on `/`, rolling message window.
6. **Web search + suggestions**: `open-websearch` daemon (per `llm-money-brrr` pattern), `search_web`/`web_fetch`, data-driven `suggest_meals`, web-fallback in `lookup_ingredient`.
7. **Preferences**: `/preferences` page + `set_user_preferences` wired into agent system prompt + suggestion filters.
8. **Polish**: RDI configurability (sex/age), over-100% bar color, undo affordances in UI, README branding (`fly secrets import < .env`).

---

## 4. Open decisions (need your call before build)

1. ~~Language/framework~~ → **Next.js 15 (App Router, standalone, better-sqlite3, Node runtime)** — decided.
2. ~~USDA API key~~ → **`USDA_TOKEN` from `.env`** (you've set it) — decided.
3. ~~Web search~~ → **`open-websearch` daemon, keyless DuckDuckGo+Brave** (per `llm-money-brrr` pattern) — decided. Keeps "just host + enter tokens" simple.
4. ~~Chat persistence~~ → **rolling 1–2 msg window, no long-term storage** — decided.
5. ~~RDI personalization~~ → **no hardcoding at all**. `nutrients` table starts empty; agent bootstraps RDI values via web search on first run and on encountering unknown nutrients. Stores source URL+name for auditability; judges source validity. RDI personalization (sex/age/pregnancy) deferred to a later milestone — for now agent uses general-adult values it finds. — decided.
6. ~~OpenRouter SDK~~ → **`openai` npm SDK pointed at OpenRouter base URL** (familiar, retries built in, matches `llm-money-brrr`) — decided.
