# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Running the App

```bash
npm install     # first time only
npm start       # http://localhost:3000
```

The frontend is plain HTML/CSS/JS with no build step, but **it must be served by the backend** (`npm start`) rather than opened via `file://` — otherwise `HealthDB` cannot reach `/api/*` and the app silently drops to offline localStorage-only mode (the badge in the bottom-left corner will read 「離線模式」).

- **Reset demo data**: `npm run reset` (works while the server is running — it posts to `/api/reset`, because the server holds the DB in memory and would otherwise overwrite a file-level reset).
- **Inspect the database**: open `server/data/db.json`, or `http://localhost:3000/api/db`.
- **Inspect client state**: `window.state` in DevTools; `window.HealthDB.data` for the last known server snapshot.

## Architecture

```
Browser                          Server                      Storage
─────────────────────────────    ────────────────────────    ──────────────────
*.html (12 pages, flat)          server/server.js            server/data/db.json
  └ js/api-client.js  ─── HTTP ──▶  ├ REST API /api/*         server/data/backups/
      HealthDB (sync)                └ static file hosting
      HealthAI  (OpenAI)          server/db.js  (JSON engine)
  └ js/shared.js                  server/ai.js  (OpenAI proxy)
      state (in memory)           server/schema.js (source of truth)
      localStorage (cache)        server/seed*.js
```

### Load order matters

`js/api-client.js` **must** be the first local script on every page. It creates `window.HealthDB` and `window.HealthAI` and starts the initial fetch; everything else depends on them existing.

### State and synchronization

There is one global `state` object in `js/shared.js`, persisted to `localStorage` and synchronized to the server.

**All writes funnel through `saveState()`** (54 call sites). That single choke point is what makes the sync layer complete — `HealthDB` diffs `state` against the last known server snapshot and emits id-scoped `upsert`/`delete` operations. This means new features that mutate `state` and call `saveState()` are synced automatically with no extra work.

Rules that are easy to break:

- **`window.state` must stay bound.** `let state` at the top level of a classic script does *not* become a `window` property. `js/device-services.js` accesses `window.state.devices`, so `setState()` re-binds it. Always reassign state via `setState()`, never `state = ...`.
- **`state.history` is an alias of `state.healthRecords`.** Whenever you replace the `healthRecords` array, set `state.history = state.healthRecords` too. `ensureHealthStore()` merges the two when they diverge, which silently resurrects deleted records.
- **Never push before the first successful pull.** `window.__backendReconciled` gates this. Without it, a fresh browser would upsert its local default data over the server's fuller dataset.
- **Session fields must not sync.** `currentAccount`, `role`, `demoMode`, `loginAt` and UI filters are listed in `server/schema.js` → `SESSION_ONLY`. Syncing them makes two devices log each other out.

### Schema

`server/schema.js` is the single source of truth for what gets stored:

- `COLLECTIONS` — 20 arrays, merged per record by primary key (`id`, except `deviceRecords` which uses `recordId`, see `COLLECTION_KEYS`).
- `SINGLETONS` — 5 whole-object values (`patient`, `hapiServerUrl`, `collaborationSeedVersion`, `watchLite`, `watchLiteSync`).
- `SESSION_ONLY` — documented for reference; never leaves the browser.

`js/api-client.js` carries a mirrored copy of these lists at the top. **Both must be updated together.**

### Seeding

Demo data is generated server-side by `server/seed.js` + `server/seed-collaboration.js` with **deterministic ids**. Do not re-add client-side seeding: `professional-collaboration.js` used to seed on every page load, which under a shared database meant every new browser injected another batch of duplicate notifications.

### AI (OpenAI)

`server/ai.js` proxies OpenAI. **The API key lives only in `.env` on the server and must never appear in `js/`.** Frontend calls go to `/api/ai/chat` and `/api/ai/analysis`.

Split of responsibilities in the health analysis:

- Score, risk level, risk tags, radar chart → **deterministic rule-based computation** in `runAIAnalysis()`. Keep it that way; the scoring has to be explainable and reproducible.
- The six advice strings → written by the model, cached in the `aiAdvice` collection keyed by a data signature so the API is only called when health data actually changes.

Without `OPENAI_API_KEY` set, both features fall back to the built-in rule-based responses, so the app works out of the box.

## Page inventory

| Page | Scripts | Notes |
|---|---|---|
| `index.html` | shared | Login / register |
| `app-user/coach/nutrition/admin.html` | shared, professional-collaboration, (+evidence-health-ai on user) | Four role dashboards |
| `fhir-explorer.html` | fhir-explorer | No `shared.js`; reads state from cache + `HealthDB` overlay |
| `health-insights.html`, `sync-history.html` | device-health-service + own | No `shared.js`; data comes from `DeviceHealthService` |
| `watch.html` | shared, device-services, device-health-service, watch-mode | Full watch mode |
| `watch-lite*.html` | own only | Standalone; uses `HealthDB` singletons directly |
| `pwa.html` | none | Static install guide |

HTML files stay flat in the repo root. Moving them into a subfolder breaks the page-navigation strings inside `js/` (e.g. `location.href = 'app-user.html'`), which resolve relative to the *document*, not the script. `manifest.json` and `service-worker.js` must also stay at the root (service worker scope).

## Known pre-existing issues

`npm run lint` reports 62 errors in `js/shared.js`. These predate the backend work and are all the same two patterns:

- `no-func-assign` — the codebase decorates functions by reassignment (`renderAll = function xRenderAll() { ... }`). Intentional, works, but trips the rule.
- `no-redeclare` — 14 functions are declared twice; **only the last declaration runs**. When editing one of these, make sure you are editing the effective (last) definition: `renderAll`, `submitHealthData`, `renderHealthRecords`, `runAIAnalysis`, `renderAIAnalysis`, `addNotification`, `renderNotifications`, `addBlockchainLog`, `normalizeHealthRecord`, `bloodPressureStatus`, `calculateTrendStats`, `emptyTrendStats`, `ensureHealthFeatureUI`, `ensureAIAnalysisMarkup`.

`js/api-client.js` and `server/` are lint-clean; keep them that way.

## Data conventions

- Record IDs: `HR-001`, `AUTH-YYYYMMDD-NNN`, `REG-YYYYMMDD-NNN`, `DHR-<uuid>`
- Timestamps: `YYYY-MM-DD HH:mm` (24-hour), via `nowText()`
- Authorization status has **two vocabularies**: `shared.js` writes Chinese (`"有效"`), `professional-collaboration.js` normalizes to English (`"active"`). `isAuthorizationValid()` accepts both — do not narrow it back to one.
- Passwords are SHA-256 hashed and **stripped from `GET /api/db`**. When upserting an account without a `password` field, the server preserves the stored hash (`guardAccountOps()`).
- All user-supplied strings must pass through `escapeHTML()` before `innerHTML`.

## Roles & demo accounts

All passwords are `123456`.

| Role | Accounts |
|---|---|
| 一般使用者 | `user01`, `user02`, `user03` |
| 健身教練 | `coach01`, `coach02` |
| 營養師 | `nutrition01`, `nutrition02` |
| 系統管理員 | `admin01` |

Demo quick-login buttons on `index.html` bypass password checks and set `state.demoMode`.
