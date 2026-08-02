import { Hono } from 'hono';
import type { AppContext } from './env';
import { cleanNotePayload, ValidationError } from './validation';

type NoteDbRow = {
  id: number;
  title: string;
  content: string;
  footnotes: string;
  version: number;
  public_token: string | null;
  updated_at: number;
};

function toApiNote(row: NoteDbRow) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    footnotes: row.footnotes,
    version: row.version,
    updatedAt: row.updated_at,
    publicToken: row.public_token,
  };
}

function generateShareToken(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);

  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const SELECT_COLUMNS =
  'id, title, content, footnotes, version, public_token, updated_at';

export const notes = new Hono<AppContext>();

notes.get('/me', async (c) => {
  const userId = c.get('userId');
  const row = await c.env.DB.prepare(
    'SELECT id, login, name, avatar_url AS avatarUrl FROM users WHERE id = ?'
  )
    .bind(userId)
    .first<{ id: number; login: string; name: string | null; avatarUrl: string | null }>();

  if (!row) {
    return c.json({ error: 'User not found.' }, 404);
  }

  return c.json(row);
});

notes.get('/notes', async (c) => {
  const userId = c.get('userId');
  const result = await c.env.DB.prepare(
    `SELECT ${SELECT_COLUMNS} FROM notes WHERE owner_id = ? ORDER BY updated_at DESC`
  )
    .bind(userId)
    .all<NoteDbRow>();

  return c.json((result.results ?? []).map(toApiNote));
});

notes.post('/notes', async (c) => {
  const userId = c.get('userId');
  let body: Record<string, unknown>;

  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400);
  }

  let payload;

  try {
    payload = cleanNotePayload(body);
  } catch (err) {
    if (err instanceof ValidationError) {
      return c.json({ error: err.message }, 400);
    }
    throw err;
  }

  const now = Date.now();
  const inserted = await c.env.DB.prepare(
    `INSERT INTO notes (owner_id, title, content, footnotes, version, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)
     RETURNING ${SELECT_COLUMNS}`
  )
    .bind(userId, payload.title, payload.content, payload.footnotes, now, now)
    .first<NoteDbRow>();

  if (!inserted) {
    return c.json({ error: 'Failed to create note.' }, 500);
  }

  return c.json(toApiNote(inserted), 201);
});

notes.put('/notes/:id', async (c) => {
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));

  if (!Number.isSafeInteger(id)) {
    return c.json({ error: 'Invalid note id.' }, 400);
  }

  let body: Record<string, unknown>;

  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'Invalid JSON body.' }, 400);
  }

  const expectedVersion = Number(body.expectedVersion);

  if (!Number.isSafeInteger(expectedVersion)) {
    return c.json({ error: 'expectedVersion is required.' }, 400);
  }

  let payload;

  try {
    payload = cleanNotePayload(body);
  } catch (err) {
    if (err instanceof ValidationError) {
      return c.json({ error: err.message }, 400);
    }
    throw err;
  }

  const existing = await c.env.DB.prepare(
    'SELECT version FROM notes WHERE id = ? AND owner_id = ?'
  )
    .bind(id, userId)
    .first<{ version: number }>();

  if (!existing) {
    return c.json({ error: 'Note not found.' }, 404);
  }

  if (existing.version !== expectedVersion) {
    return c.json(
      { error: 'Note changed elsewhere. Reload before saving again.' },
      409
    );
  }

  const now = Date.now();
  const updated = await c.env.DB.prepare(
    `UPDATE notes
       SET title = ?, content = ?, footnotes = ?, version = version + 1, updated_at = ?
     WHERE id = ? AND owner_id = ? AND version = ?
     RETURNING ${SELECT_COLUMNS}`
  )
    .bind(payload.title, payload.content, payload.footnotes, now, id, userId, expectedVersion)
    .first<NoteDbRow>();

  if (!updated) {
    return c.json(
      { error: 'Note changed elsewhere. Reload before saving again.' },
      409
    );
  }

  return c.json(toApiNote(updated));
});

notes.delete('/notes/:id', async (c) => {
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));

  if (!Number.isSafeInteger(id)) {
    return c.json({ error: 'Invalid note id.' }, 400);
  }

  await c.env.DB.prepare('DELETE FROM notes WHERE id = ? AND owner_id = ?')
    .bind(id, userId)
    .run();

  return c.body(null, 204);
});

notes.post('/notes/:id/share', async (c) => {
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));

  if (!Number.isSafeInteger(id)) {
    return c.json({ error: 'Invalid note id.' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT public_token AS publicToken FROM notes WHERE id = ? AND owner_id = ?'
  )
    .bind(id, userId)
    .first<{ publicToken: string | null }>();

  if (!existing) {
    return c.json({ error: 'Note not found.' }, 404);
  }

  if (existing.publicToken) {
    return c.json({ publicToken: existing.publicToken });
  }

  const token = generateShareToken();
  await c.env.DB.prepare(
    'UPDATE notes SET public_token = ? WHERE id = ? AND owner_id = ?'
  )
    .bind(token, id, userId)
    .run();

  return c.json({ publicToken: token });
});

notes.delete('/notes/:id/share', async (c) => {
  const userId = c.get('userId');
  const id = Number(c.req.param('id'));

  if (!Number.isSafeInteger(id)) {
    return c.json({ error: 'Invalid note id.' }, 400);
  }

  await c.env.DB.prepare(
    'UPDATE notes SET public_token = NULL WHERE id = ? AND owner_id = ?'
  )
    .bind(id, userId)
    .run();

  return c.json({ publicToken: null });
});
