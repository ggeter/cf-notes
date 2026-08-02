# Cloudflare Backend Migration + GitHub SSO + Multi-User Notes Plan

## Problem Statement

The notes app currently stores data in SpacetimeDB cloud (`spacetimedb/src/index.ts`) and the
frontend (`notes-app/src/app.ts`) is tightly coupled to the SpacetimeDB SDK (`DbConnection`,
table subscriptions, reducers, live presence). There is no real login — identity is an anonymous
token in `localStorage`. We will replace the entire backend with Cloudflare primitives, add real
GitHub single sign-on, and tie every note to an authenticated user with private notes plus public
read-only share links.

## Decisions (locked)

- **Storage / compute:** Cloudflare **D1** (serverless SQLite) behind a **Cloudflare Worker** API.
  No Durable Objects in v1. Live human co-editing/presence is intentionally dropped now and can be
  added later via Durable Objects; Cloudflare Agents memory (Durable Objects + Vectorize) remains
  fully available as a future additive layer on top of this same Worker.
- **Auth:** Custom **GitHub OAuth** implemented on the Worker (Hono + Arctic), signed HttpOnly
  session cookie. No third-party auth vendor.
- **Sharing model:** Notes are **private to their owner** + optional **public read-only links**
  via an unguessable share token.
- **Migration:** **Start fresh.** No data migrated from SpacetimeDB.

## Architecture Overview

```
Browser (notes-app static assets, served by the Worker)
   |  fetch() JSON  +  session cookie
   v
Cloudflare Worker (Hono router)
   ├── /auth/login, /auth/callback, /auth/logout   (GitHub OAuth via Arctic)
   ├── /api/notes        CRUD (owner-scoped, requires session)
   ├── /api/notes/:id/share   create/revoke public token
   └── /s/:token         public read-only note view (no auth)
   |
   v
Cloudflare D1 (SQLite)
   tables: users, sessions, notes  (note_shares optional)
```

The Worker both serves the static frontend (Workers Static Assets / existing Pages output) and
exposes the JSON API, so there is one origin and cookies "just work".

## Target D1 Schema

```sql
CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  github_id     INTEGER NOT NULL UNIQUE,
  login         TEXT NOT NULL,
  name          TEXT,
  avatar_url    TEXT,
  created_at    INTEGER NOT NULL
);

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,          -- random session id (cookie value is signed)
  user_id       INTEGER NOT NULL REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL
);

CREATE TABLE notes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id      INTEGER NOT NULL REFERENCES users(id),
  title         TEXT NOT NULL,
  content       TEXT NOT NULL DEFAULT '',
  footnotes     TEXT NOT NULL DEFAULT '[]',
  version       INTEGER NOT NULL DEFAULT 1,   -- preserves optimistic concurrency
  public_token  TEXT UNIQUE,                  -- NULL = private; set = public read-only
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX idx_notes_owner ON notes(owner_id, updated_at DESC);
CREATE INDEX idx_notes_public_token ON notes(public_token);
```

`version`, `title`, `content`, `footnotes` mirror the current SpacetimeDB columns so the
frontend's footnote serialization and optimistic-concurrency logic carry over unchanged.

## API Contract (Worker)

All `/api/*` routes require a valid session cookie and operate only on `owner_id = session.user_id`.

| Method | Path | Body / Result |
|---|---|---|
| GET | `/api/me` | `{ id, login, name, avatar_url }` or 401 |
| GET | `/api/notes` | `[{ id, title, content, footnotes, version, updatedAt, publicToken }]` (owner only) |
| POST | `/api/notes` | body `{ title, content, footnotes }` → created note |
| PUT | `/api/notes/:id` | body `{ title, content, footnotes, expectedVersion }` → 409 on version mismatch, else updated note |
| DELETE | `/api/notes/:id` | 204 |
| POST | `/api/notes/:id/share` | → `{ publicToken }` (generates if absent) |
| DELETE | `/api/notes/:id/share` | revokes (`public_token = NULL`) |
| GET | `/s/:token` | public read-only HTML/JSON of one note, no auth |
| GET | `/auth/login` | 302 → GitHub authorize |
| GET | `/auth/callback` | exchanges code, upserts user, sets session cookie, 302 → app |
| POST | `/auth/logout` | clears session + cookie |

Validation (`cleanTitle`, `cleanContent`, `cleanFootnotes`) ported from `spacetimedb/src/index.ts`
into a shared Worker module so server-side rules are preserved.

## Frontend Changes (`notes-app/src/app.ts`)

Replace the SpacetimeDB reactive layer with a thin fetch-based data client. The editor, footnote
engine, history/undo, autosave scheduler, and save-state UI stay; only the data source changes.

- Remove `DbConnection`, `module_bindings`, subscriptions, presence code, and the SpacetimeDB
  `Identity`/`Timestamp` types. Replace timestamps with plain epoch-ms numbers.
- Add `api.ts` client: `getNotes()`, `createNote()`, `updateNote()`, `deleteNote()`,
  `share()`, `me()`, `logout()`.
- Autosave now calls `POST/PUT /api/notes`; `expectedVersion` maps to HTTP **409** → reuse the
  existing `enterConflict()` flow.
- On load: call `/api/me`; if 401, show a **"Sign in with GitHub"** screen linking to
  `/auth/login`. If authed, fetch notes and render.
- Replace live "viewers/editors" presence indicator with a static save-state indicator (already
  largely present) and a "Share" button that toggles the public link and copies the `/s/:token` URL.
- Remove presence heartbeat/idle timers and `set_presence` calls.

A separate minimal read-only view handles `/s/:token` (can reuse the editor in a disabled/
non-editable mode).

## Build / Tooling Changes

- Add `wrangler.toml` with the Worker entry, D1 binding, static assets binding, and OAuth secrets.
- Add Worker source under e.g. `worker/src/index.ts`; dependencies: `hono`, `arctic`.
- New scripts in root `package.json`:
  - `build:worker` (esbuild/wrangler bundle), `build:frontend` (unchanged), drop `build:module`
    and `generate:bindings`.
  - `db:migrate` → `wrangler d1 migrations apply`.
  - `dev` → `wrangler dev` (serves Worker + assets + local D1).
- Remove `spacetimedb` and `webcrack` deps; remove `spacetime.json`; delete
  `notes-app/src/module_bindings/`, `schema.json`, `reducers.json` once the cutover is verified.
- Secrets via `wrangler secret put`: `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `SESSION_SECRET`.

## Deploy Changes

- Replace SpacetimeDB publish step. New flow:
  1. `wrangler d1 migrations apply notes-db --remote`
  2. `wrangler deploy` (Worker + static assets in one deploy)
- Create a GitHub OAuth App (callback `https://<domain>/auth/callback`).
- Update `DEPLOY.md` to document the Worker/D1 deploy and remove SpacetimeDB sections.

## Implementation Steps

1. Scaffold Worker project (`worker/`, `wrangler.toml`, Hono router, D1 binding) and D1 migration
   with the schema above.
2. Implement GitHub OAuth (`/auth/*`) with Arctic + signed session cookie + `sessions`/`users`.
3. Implement auth middleware and owner-scoped `/api/notes` CRUD with ported validation and
   `expectedVersion` → 409 concurrency.
4. Implement public sharing: `/api/notes/:id/share` + read-only `/s/:token`.
5. Build the frontend `api.ts` client and rip out the SpacetimeDB layer in `app.ts`; wire autosave,
   conflict handling, sign-in screen, and Share button.
6. Wire the Worker to serve `notes-app/` static assets; update build scripts.
7. Local end-to-end test via `wrangler dev` with local D1.
8. Remove SpacetimeDB files/deps; update `DEPLOY.md`.
9. Provision GitHub OAuth App + Cloudflare secrets; `d1 migrations apply --remote`; `wrangler deploy`.

## Acceptance Criteria

- A user can sign in with GitHub; unauthenticated users see a sign-in screen and cannot access
  `/api/notes`.
- Notes are scoped to the authenticated owner; one user cannot read or modify another's notes.
- Create / autosave / update / delete all work through the D1-backed Worker API, including
  optimistic-concurrency conflict detection (409 → existing conflict UI).
- A note can be toggled public; its `/s/:token` URL renders read-only without auth and revoking the
  token disables it.
- The footnote editor, undo/redo, autosave indicator, and mobile layout all continue to work.
- SpacetimeDB code, config, deps, and generated bindings are removed; `npm run build` and
  `wrangler dev` succeed with no SpacetimeDB references.
- `DEPLOY.md` reflects the Cloudflare Worker + D1 + GitHub OAuth pipeline.

## Future (out of scope, enabled by this design)

- Durable Objects for live human co-editing/presence (restores dropped real-time feature).
- Cloudflare Agents SDK (Durable Object memory) + Vectorize for semantic search / AI over notes.
- Shared editing with per-user roles (would add a `note_shares` table).

## Required Context

- Frontend source: `notes-app/src/app.ts` (data layer to replace; editor logic to keep).
- HTML/CSS shell: `notes-app/index.html` (add sign-in screen + Share button).
- Current backend (reference for validation rules + schema): `spacetimedb/src/index.ts`.
- Current deploy reference: `DEPLOY.md` (Cloudflare account + wrangler already configured).
- Tooling already installed: `wrangler` v4.92.0, `gh` v2.92.0, node/npm, esbuild.
