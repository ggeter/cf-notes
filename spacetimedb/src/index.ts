import { schema, table, t } from 'spacetimedb/server';

const note = table(
  {
    name: 'note',
    public: true,
  },
  {
    id: t.u64().primaryKey().autoInc(),
    title: t.string(),
    content: t.string(),
    footnotes: t.string(),
    createdAt: t.timestamp().name('created_at'),
    updatedAt: t.timestamp().name('updated_at'),
  }
);

const spacetimedb = schema({ note });

export default spacetimedb;

type FootnotePayload = {
  id: string;
  offset: number;
  text: string;
};

function cleanTitle(title: string): string {
  const trimmed = title.trim();

  if (trimmed.length === 0) {
    throw new Error('Title is required.');
  }

  return trimmed.slice(0, 240);
}

function cleanContent(content: string): string {
  return String(content ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function cleanFootnotes(value: string, contentLength: number): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(value || '[]');
  } catch {
    throw new Error('Footnotes must be valid JSON.');
  }

  if (!Array.isArray(parsed)) {
    throw new Error('Footnotes must be an array.');
  }

  const cleaned: FootnotePayload[] = parsed.map((item, index) => {
    if (typeof item !== 'object' || item === null) {
      throw new Error(`Footnote ${index + 1} must be an object.`);
    }

    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id : String(index + 1);
    const offset = Number(record.offset);
    const text = typeof record.text === 'string' ? record.text : '';

    if (!Number.isSafeInteger(offset) || offset < 0 || offset > contentLength) {
      throw new Error(`Footnote ${index + 1} has an invalid offset.`);
    }

    return {
      id: id.slice(0, 64),
      offset,
      text: text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'),
    };
  });

  cleaned.sort((a, b) => a.offset - b.offset);

  return JSON.stringify(cleaned);
}

export const create_note = spacetimedb.reducer(
  { title: t.string(), content: t.string(), footnotes: t.string() },
  (ctx, { title, content, footnotes }) => {
    const now = ctx.timestamp;
    const cleanBody = cleanContent(content);

    ctx.db.note.insert({
      id: 0n,
      title: cleanTitle(title),
      content: cleanBody,
      footnotes: cleanFootnotes(footnotes, cleanBody.length),
      createdAt: now,
      updatedAt: now,
    });
  }
);

export const update_note = spacetimedb.reducer(
  { id: t.u64(), title: t.string(), content: t.string(), footnotes: t.string() },
  (ctx, { id, title, content, footnotes }) => {
    const existing = ctx.db.note.id.find(id);

    if (!existing) {
      throw new Error('Note not found.');
    }

    const cleanBody = cleanContent(content);

    ctx.db.note.id.update({
      ...existing,
      title: cleanTitle(title),
      content: cleanBody,
      footnotes: cleanFootnotes(footnotes, cleanBody.length),
      updatedAt: ctx.timestamp,
    });
  }
);

export const delete_note = spacetimedb.reducer(
  { id: t.u64() },
  (ctx, { id }) => {
    ctx.db.note.id.delete(id);
  }
);
