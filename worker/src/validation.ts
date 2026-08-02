export type FootnotePayload = {
  id: string;
  offset: number;
  text: string;
};

export class ValidationError extends Error {}

export function cleanTitle(title: string): string {
  const trimmed = String(title ?? '').trim();

  if (trimmed.length === 0) {
    throw new ValidationError('Title is required.');
  }

  return trimmed.slice(0, 240);
}

export function cleanContent(content: string): string {
  return String(content ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

export function cleanFootnotes(value: string, contentLength: number): string {
  let parsed: unknown;

  try {
    parsed = JSON.parse(value || '[]');
  } catch {
    throw new ValidationError('Footnotes must be valid JSON.');
  }

  if (!Array.isArray(parsed)) {
    throw new ValidationError('Footnotes must be an array.');
  }

  const cleaned: FootnotePayload[] = parsed.map((item, index) => {
    if (typeof item !== 'object' || item === null) {
      throw new ValidationError(`Footnote ${index + 1} must be an object.`);
    }

    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id : String(index + 1);
    const offset = Number(record.offset);
    const text = typeof record.text === 'string' ? record.text : '';

    if (!Number.isSafeInteger(offset) || offset < 0 || offset > contentLength) {
      throw new ValidationError(`Footnote ${index + 1} has an invalid offset.`);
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

export type CleanNoteInput = {
  title: string;
  content: string;
  footnotes: string;
};

export function cleanNotePayload(input: {
  title?: unknown;
  content?: unknown;
  footnotes?: unknown;
}): CleanNoteInput {
  const title = cleanTitle(String(input.title ?? ''));
  const content = cleanContent(String(input.content ?? ''));
  const footnotes = cleanFootnotes(String(input.footnotes ?? '[]'), content.length);

  return { title, content, footnotes };
}
