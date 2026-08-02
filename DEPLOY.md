# cf-notes — Commit & Deploy Reference

## Project Overview

Notes app with footnote editor (`//delimiter//` syntax), backed by a **Cloudflare Worker + D1**,
with **GitHub single sign-on** and per-user private notes plus public read-only share links.

---

## Architecture

```
Browser (notes-app static assets, served by the Worker)
   |  fetch() JSON  +  signed session cookie
   v
Cloudflare Worker (Hono router, worker/src/index.ts)
   ├── /auth/login, /auth/callback, /auth/logout   GitHub OAuth (Arctic)
   ├── /api/me, /api/notes (CRUD)                  owner-scoped, session required
   ├── /api/notes/:id/share                        create/revoke public token
   └── /s/:token                                   public read-only note view (no auth)
   |
   v
Cloudflare D1 (SQLite): users, sessions, notes
```

---

## Repository

| Key | Value |
|---|---|
| GitHub | `ggeter/cf-notes` |
| Remote | `https://github.com/ggeter/cf-notes.git` |
| Branch | `main` |
| Local path | `/home/ggeter/projects/cf-notes` |

### Commit conventions

- Style: **SEMANTIC** (`feat:`, `fix:`, `chore:`, `build:`)
- Language: English
- Git user: `Droid <droid@factory.ai>` (set per-commit with `-c`)
- Co-author footer: `Co-authored-by: factory-droid[bot] <138933559+factory-droid[bot]@users.noreply.github.com>`

### .gitignore (tracked)

```
node_modules/
dist/
.dev.vars
.omd/
.factory/
.wrangler/
AGENTS.md
*.swp
*.log
.DS_Store
```

> `.dev.vars` (local secrets) and `.wrangler/` (local D1 state) are never committed.

---

## Key File Map

```
cf-notes/
├── wrangler.toml                 # Worker + D1 + static-assets config
├── package.json                  # deps (hono, arctic) + build/dev/deploy scripts
├── .dev.vars                     # LOCAL secrets (gitignored)
├── migrations/
│   └── 0001_init.sql             # D1 schema: users, sessions, notes
├── worker/
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts              # Hono app: routes + auth middleware + assets fallback
│       ├── env.ts                # Env / Variables types
│       ├── auth.ts               # GitHub OAuth (/auth/*) via Arctic
│       ├── session.ts            # HMAC-signed session cookie + sessions table
│       ├── notes.ts              # /api/me + /api/notes CRUD + share
│       ├── share.ts              # /s/:token public read-only renderer
│       └── validation.ts         # cleanTitle/cleanContent/cleanFootnotes
└── notes-app/
    ├── index.html                # App shell (sign-in overlay, Share button, editor)
    ├── bundle.js                 # Production bundle (loaded by index.html)
    ├── bundle.readable.js        # Readable copy of bundle.js
    └── src/
        ├── app.ts                # Frontend source (editor + fetch-based data layer)
        └── api.ts                # Typed API client (fetch wrapper)
```

---

## D1 Schema (`migrations/0001_init.sql`)

```
users    (id, github_id UNIQUE, login, name, avatar_url, created_at)
sessions (id PK, user_id, created_at, expires_at)
notes    (id, owner_id, title, content, footnotes, version,
          public_token UNIQUE, created_at, updated_at)
```

- `version` powers optimistic concurrency (`PUT` returns **409** on mismatch).
- `public_token` NULL = private; set = public read-only at `/s/:token`.

---

## Secrets / Environment

| Name | Local (`.dev.vars`) | Production (`wrangler secret put`) |
|---|---|---|
| `GITHUB_CLIENT_ID` | dummy ok for non-OAuth testing | from GitHub OAuth App |
| `GITHUB_CLIENT_SECRET` | dummy ok | from GitHub OAuth App |
| `SESSION_SECRET` | any string | strong random string |

GitHub OAuth App callback URL: `https://cf-notes.geterco.workers.dev/auth/callback`
(local: `http://localhost:8787/auth/callback`).

### Deployed resources (live)

| Key | Value |
|---|---|
| Worker URL | `https://cf-notes.geterco.workers.dev` |
| Worker name | `cf-notes` |
| D1 database | `notes-db` (id `1d219163-1f65-4430-b1e8-e6482f291788`) |
| Secrets set | `SESSION_SECRET` ✅ · `GITHUB_CLIENT_ID` ✅ · `GITHUB_CLIENT_SECRET` ✅ |

> `GITHUB_CLIENT_ID` is confirmed live (2026-08-02): `/auth/login` 302s to GitHub with the
> real client ID. `GITHUB_CLIENT_SECRET` was set at the same time; if the first sign-in fails
> at the callback with "OAuth authorization failed.", re-check it with
> `wrangler secret put GITHUB_CLIENT_SECRET`.

---

## Build / Dev Pipeline

All commands run from project root `/home/ggeter/projects/cf-notes`.

### Frontend bundle + deployable assets

```bash
npm run build
# build:frontend → esbuild notes-app/src/app.ts → notes-app/bundle.js (+ bundle.readable.js)
# build:assets   → assembles ./dist with ONLY index.html + bundle.js (the deployed asset set)
```

> Only `dist/` is served publicly (`[assets] directory = "./dist"`), so `notes-app/src/`
> TypeScript and editor swap files are never exposed. `dist/` is gitignored.

### Worker typecheck

```bash
npm run typecheck:worker      # tsc -p worker/tsconfig.json
```

### Full validate

```bash
npm test                      # build + typecheck:worker + unit tests (vitest, worker/test/)
npm run test:unit             # unit tests only
```

### CI

GitHub Actions (`.github/workflows/test.yml`) runs `npm ci && npm test` on every push to
`main` and on pull requests.

### Local development

```bash
npm run build                 # assemble ./dist (wrangler dev serves from there)
npm run db:migrate:local      # wrangler d1 migrations apply notes-db --local
npm run dev                   # wrangler dev  (serves Worker + assets + local D1 on :8787)
```

---

## Deploy

### 1. One-time setup (DONE)

D1 created (id in wrangler.toml), schema migrated, all three secrets set, Worker deployed,
GitHub OAuth App registered (callback `https://cf-notes.geterco.workers.dev/auth/callback`).

To rotate or re-enter the GitHub OAuth credentials:

```bash
wrangler secret put GITHUB_CLIENT_ID       # paste Client ID
wrangler secret put GITHUB_CLIENT_SECRET   # paste generated Client Secret
```

### 2. Migrate + deploy (routine)

```bash
npm run db:migrate            # wrangler d1 migrations apply notes-db --remote (only when schema changes)
npm run deploy                # build (frontend + dist) then wrangler deploy
```

### Verify

```bash
wrangler deployments list
wrangler d1 execute notes-db --remote --command "SELECT name FROM sqlite_master WHERE type='table';"
```

---

## Commit Workflow

1. **Validate**: `npm test`
2. **Stage by concern**:
   ```bash
   git add .gitignore package.json package-lock.json wrangler.toml
   git add migrations/
   git add worker/
   git add notes-app/index.html
   git add notes-app/src/
   git add notes-app/bundle.js notes-app/bundle.readable.js
   ```
3. **Review**: `git diff --cached --stat && git diff --cached --check`
4. **Commit**:
   ```bash
   git -c user.name="Droid" -c user.email="droid@factory.ai" \
     commit -m "feat: description

   Co-authored-by: factory-droid[bot] <138933559+factory-droid[bot]@users.noreply.github.com>"
   ```
5. **Push**: `git push origin main`

---

## Tool Locations

| Tool | Path / How |
|---|---|
| git | system (`/usr/bin/git`) |
| wrangler | `npx wrangler` (v4.9x) |
| gh CLI | `/home/ggeter/.local/bin/gh` |
| node/npm | system |
| GitHub auth | `gh auth login` (account: `ggeter`) |
| Cloudflare auth | `wrangler login` (account: `Greg@geter.co`) |

---

## Future (designed-for, not yet built)

- **Durable Objects** for live human co-editing / presence (restores the dropped real-time feature).
- **Cloudflare Agents** (Durable Object memory) + **Vectorize** for semantic search / AI over notes.
- **Shared editing with roles** via a `note_shares` table.
