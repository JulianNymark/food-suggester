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
| `OPENROUTER_TOKEN` | OpenRouter API key for the LLM agent |
| `USDA_TOKEN` | USDA FoodData Central API key (free, 1000 req/hr) |
| `SESSION_SECRET` | Long random string for signing session cookies |
| `BASE_URL` | Public URL of the deployment (used for self-referential links) |
| `AGENT_RATE_LIMIT_PER_HOUR` | Optional. Max chat messages per user per hour (default 30) |
| `DATA_DIR` | Optional. Where `food.db` lives (default `./data`) |
| `LOG_LEVEL` | Optional. `debug` for verbose logs (default `info`) |

The SQLite file lives at `./data/food.db` locally (gitignored).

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

## Auth model

Trust-based, no passwords. Enter a username on first visit — that's your
"login", stored as a signed cookie. The first registered user becomes admin.
Admins can turn off public registration and create one-off users.

## Project status

All eight build milestones are complete — see [PLAN.md](./PLAN.md) for the
full technical + functional spec. The app is usable end-to-end: chat-driven
meal logging, web-fallback nutrition lookups, self-bootstrapping RDI values,
data-driven meal suggestions, preferences, and history.
