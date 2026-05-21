# cf-notes — Commit & Deploy Reference

## Project Overview

Notes app with footnote editor (`//delimiter//` syntax), backed by SpacetimeDB, hosted on Cloudflare Pages.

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

### Commit splitting rules

| Directory / concern | Separate commit? |
|---|---|
| Root config (`package.json`, `.gitignore`, `spacetime.json`) | Yes |
| `spacetimedb/` module source | Yes |
| `footnote-feature-reference.html` | Yes |
| `notes-app/index.html` | Yes |
| `notes-app/src/` (app + bindings) | Yes |
| Generated artifacts (`bundle.js`, `schema.json`, `reducers.json`) | Yes |

### .gitignore (tracked)

```
node_modules/
spacetimedb/node_modules/
spacetimedb/dist/
.omd/
.factory/
.wrangler/
AGENTS.md
*.swp
*.log
.DS_Store
```

---

## Build Pipeline

All commands run from project root `/home/ggeter/projects/cf-notes`.

### 1. SpacetimeDB module build

```bash
npm run build:module
# → spacetime build --module-path spacetimedb --lint-dir=
```

- Source: `spacetimedb/src/index.ts`
- Config: `spacetime.json` (server: `maincloud`, module-path: `./spacetimedb`)
- Module deps: `spacetimedb/package.json` (spacetimedb ^2.2.0)
- TSConfig: `spacetimedb/tsconfig.json`
- Post-install required once: `npm install --prefix spacetimedb`

### 2. Generate client bindings

```bash
npm run generate:bindings
# → spacetime generate --lang typescript --out-dir notes-app/src/module_bindings --module-path spacetimedb --build-options='--lint-dir=' --yes
```

- Output: `notes-app/src/module_bindings/` (auto-generated, do not hand-edit)
- Key exports: `DbConnection` (from `index.ts`), `Note` type (from `types.ts`)

### 3. Frontend bundle

```bash
npm run build:frontend
# → esbuild notes-app/src/app.ts --bundle --format=iife --platform=browser --target=es2021 --outfile=notes-app/bundle.js
# → cp notes-app/bundle.js notes-app/bundle.readable.js
```

- Source: `notes-app/src/app.ts`
- Output: `notes-app/bundle.js` + `notes-app/bundle.readable.js`
- `index.html` loads `<script src="bundle.js">`

### Full build + test

```bash
npm test
# → npm run build  (chains all three stages above)
```

### Typecheck only

```bash
npx tsc --noEmit --strict --moduleResolution bundler --target ESNext --module ESNext --lib ES2021,DOM --skipLibCheck notes-app/src/app.ts
```

### Syntax check only

```bash
node --check notes-app/bundle.js
```

---

## Deploy Targets

### SpacetimeDB (maincloud)

| Key | Value |
|---|---|
| Server | `wss://maincloud.spacetimedb.com` |
| Database name | `notes` |
| CLI | `/home/ggeter/.local/bin/spacetime` (v2.2.0) |
| Dashboard | https://spacetimedb.com/notes |

#### Publish command

```bash
/home/ggeter/.local/bin/spacetime publish notes \
  --module-path spacetimedb \
  --server maincloud \
  --delete-data=never \
  --build-options='--lint-dir=' \
  --yes=remote,migrate,break-clients
```

- **Always use `--delete-data=never`** to preserve existing rows.
- New columns need `.default()` in the module source or migration will fail.
- Schema changes disconnect all clients (non-breaking additive changes auto-migrate).

#### Verify remote schema

```bash
/home/ggeter/.local/bin/spacetime describe notes --json --server maincloud --yes
```

#### Current schema

```
table note: [id, title, content, created_at, updated_at, footnotes]
reducer create_note(title, content, footnotes)
reducer update_note(id, title, content, footnotes)
reducer delete_note(id)
```

---

### Cloudflare Pages

| Key | Value |
|---|---|
| Project name | `notes-app` |
| Account | `Greg@geter.co's Account` (ID: 557d2f82301f6e3103be663322ef1059) |
| CLI | `wrangler` (v4.92.0) |
| Deploy directory | `notes-app/` (relative to project root) |

#### Deploy command

```bash
wrangler pages deploy notes-app \
  --project-name notes-app \
  --branch main \
  --commit-dirty
```

- Uploads everything in `notes-app/` as static assets.
- `bundle.js` is the entry point loaded by `index.html`.
- Old deployments remain accessible via unique subdomains; latest is the production URL.

#### List deployments

```bash
wrangler pages deployment list --project-name notes-app
```

---

## Commit Workflow (step by step)

1. **Validate**: `npm test`
2. **Stage by concern** (see splitting rules above):
   ```bash
   git add .gitignore package.json package-lock.json spacetime.json
   git add spacetimedb/                         # if module changed
   git add footnote-feature-reference.html       # if reference changed
   git add notes-app/index.html                  # if markup changed
   git add notes-app/src/                        # if app/bindings changed
   git add notes-app/bundle.js notes-app/bundle.readable.js notes-app/schema.json notes-app/reducers.json
   ```
3. **Review each stage**:
   ```bash
   git diff --cached --stat
   git diff --cached --check          # whitespace errors
   ```
4. **Commit** with semantic prefix:
   ```bash
   git -c user.name="Droid" -c user.email="droid@factory.ai" \
     commit -m "feat: description

   Co-authored-by: factory-droid[bot] <138933559+factory-droid[bot]@users.noreply.github.com>"
   ```
5. **Push**:
   ```bash
   git push origin main
   ```

---

## Deploy Workflow (step by step)

1. **Validate build**: `npm test`
2. **Typecheck** (optional but recommended):
   ```bash
   npx tsc --noEmit --strict --moduleResolution bundler --target ESNext --module ESNext --lib ES2021,DOM --skipLibCheck notes-app/src/app.ts
   ```
3. **Publish SpacetimeDB module**:
   ```bash
   /home/ggeter/.local/bin/spacetime publish notes \
     --module-path spacetimedb \
     --server maincloud \
     --delete-data=never \
     --build-options='--lint-dir=' \
     --yes=remote,migrate,break-clients
   ```
4. **Deploy Cloudflare Pages**:
   ```bash
   wrangler pages deploy notes-app \
     --project-name notes-app \
     --branch main \
     --commit-dirty
   ```
5. **Verify**:
   - SpacetimeDB: `spacetime describe notes --json --server maincloud --yes`
   - Cloudflare: `wrangler pages deployment list --project-name notes-app`

---

## Key File Map

```
cf-notes/
├── .gitignore
├── spacetime.json                  # SpacetimeDB CLI config
├── package.json                    # Root deps + build scripts
├── package-lock.json
├── footnote-feature-reference.html # Reference implementation
├── spacetimedb/
│   ├── package.json                # Module deps (spacetimedb ^2.2.0)
│   ├── package-lock.json
│   ├── tsconfig.json
│   └── src/
│       └── index.ts                # Server module (schema + reducers)
└── notes-app/
    ├── index.html                  # App shell (contenteditable + footnote UI)
    ├── bundle.js                   # Production bundle (loaded by index.html)
    ├── bundle.readable.js          # Readable copy of bundle.js
    ├── schema.json                 # Exported SpacetimeDB schema
    ├── reducers.json               # Exported SpacetimeDB reducers
    └── src/
        ├── app.ts                  # Frontend source
        └── module_bindings/        # Auto-generated SpacetimeDB bindings
            ├── index.ts            #   → DbConnection export
            ├── note_table.ts
            ├── create_note_reducer.ts
            ├── update_note_reducer.ts
            ├── delete_note_reducer.ts
            ├── types.ts            #   → Note type
            └── types/
                ├── reducers.ts
                └── procedures.ts
```

---

## Auth & Tool Locations

| Tool | Path / How |
|---|---|
| git | system (`/usr/bin/git`) |
| spacetime CLI | `/home/ggeter/.local/bin/spacetime` (v2.2.0) |
| wrangler | `/usr/local/bin/wrangler` (v4.92.0) |
| gh CLI | `/home/ggeter/.local/bin/gh` (v2.92.0) |
| node/npm | system |
| esbuild | `node_modules/.bin/esbuild` (via npm) |
| tsc | `node_modules/.bin/tsc` (via npm) |
| GitHub auth | `gh auth login` (OAuth, account: `ggeter`) |
| Cloudflare auth | `wrangler login` (OAuth, account: `Greg@geter.co`) |
| SpacetimeDB auth | `spacetime login` (identity stored in CLI config) |
