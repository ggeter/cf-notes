# Realtime Collaborative Mobile Notes Plan

## Problem Statement

The notes app currently relies on a manual Save button, has no user presence or collaborative editing model, and uses a desktop-first layout. Update `notes-app` so changes save continuously in the background, users can safely view/edit the same document concurrently using SpacetimeDB best practices, collaborators can see live viewing/editing indicators, and the full page works well on mobile devices.

## Acceptance Criteria

- The Save button is removed or disabled as a primary workflow, and note title/content/footnote changes autosave in the background while the user types.
- The UI clearly communicates save state such as unsaved, saving, saved, offline/disconnected, and save error.
- Autosave is debounced/throttled to avoid reducer spam while still feeling realtime.
- New notes can be created through the autosave workflow without duplicate rows.
- SpacetimeDB stores enough collaboration state to identify active users by `ctx.sender`/identity and track which note each user is viewing or editing.
- Presence updates use SpacetimeDB lifecycle reducers and/or heartbeat-style reducers so stale viewers/editors are cleaned up.
- Concurrent edits use a conflict-aware approach such as document versions, expected-version checks, draft rows per editor, or another explicit strategy that avoids silent overwrites.
- The frontend subscribes to the necessary note and presence data and renders live counts for viewers and editors on the active document.
- Visual collaboration indicators are understandable on desktop and mobile.
- The page is mobile friendly with responsive layout breakpoints, no horizontal overflow, accessible touch targets, readable font sizes, and usable sidebar/navigation behavior.
- Generated artifacts are regenerated through the existing build flow instead of edited directly.

## Required Context

- Main frontend source: `notes-app/src/app.ts`
  - Current manual save flow is attached to `#btn-save`.
  - Current SpacetimeDB connection subscribes to `SELECT * FROM note`.
  - Editor input is handled through custom `beforeinput`, paste/copy/cut, undo/redo, and footnote serialization logic.
- Main HTML/CSS source: `notes-app/index.html`
  - Styling is inline.
  - Current layout uses a fixed `280px` sidebar and no media queries.
  - Mobile work should primarily add responsive CSS and, if needed, a sidebar toggle in `app.ts`.
- SpacetimeDB module: `spacetimedb/src/index.ts`
  - Current schema only has public `note`.
  - Current reducers are `create_note`, `update_note`, and `delete_note`.
  - Collaboration likely requires additional public tables such as `presence`, and possibly version/draft fields or tables.
- Generated files:
  - `notes-app/src/module_bindings/**`
  - `notes-app/bundle.js`
  - `notes-app/bundle.readable.js`
  - These should be updated by running the existing build scripts, not edited manually.
- Existing validation/build command:
  - `npm test` runs `npm run build`, including SpacetimeDB module build, TypeScript binding generation, and frontend bundling.
