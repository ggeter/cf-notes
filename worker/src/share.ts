import { Hono } from 'hono';
import type { AppContext } from './env';

type FootnoteRecord = { id: string; offset: number; text: string };

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseFootnotes(value: string): FootnoteRecord[] {
  try {
    const parsed = JSON.parse(value || '[]');

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((item, index) => {
        const record = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
        const offset = Number(record.offset);

        return {
          id: typeof record.id === 'string' ? record.id : String(index + 1),
          offset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
          text: typeof record.text === 'string' ? record.text : '',
        };
      })
      .sort((a, b) => a.offset - b.offset);
  } catch {
    return [];
  }
}

function renderContent(content: string, footnotes: FootnoteRecord[]): string {
  let html = '';
  let cursor = 0;
  let number = 1;

  for (const footnote of footnotes) {
    const offset = Math.max(cursor, Math.min(footnote.offset, content.length));

    if (offset > cursor) {
      html += escapeHtml(content.slice(cursor, offset));
    }

    html += `<sup class="fn-ref" title="${escapeHtml(footnote.text)}">${number}</sup>`;
    cursor = offset;
    number += 1;
  }

  if (cursor < content.length) {
    html += escapeHtml(content.slice(cursor));
  }

  return html;
}

function renderFootnoteList(footnotes: FootnoteRecord[]): string {
  if (footnotes.length === 0) {
    return '';
  }

  const items = footnotes
    .map(
      (footnote, index) =>
        `<li><span class="num">${index + 1}.</span> ${escapeHtml(footnote.text) || '<em>(empty footnote)</em>'}</li>`
    )
    .join('');

  return `<footer class="footnotes"><h2>Footnotes</h2><ol>${items}</ol></footer>`;
}

function renderPage(title: string, content: string, footnotesJson: string): string {
  const footnotes = parseFootnotes(footnotesJson);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta name="robots" content="noindex" />
<title>${escapeHtml(title)}</title>
<style>
  *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #f5f5f5; color: #1a1a1a; line-height: 1.6; }
  main { max-width: 760px; margin: 0 auto; padding: 48px 24px 80px; }
  h1 { font-size: 1.8rem; margin-bottom: 8px; }
  .badge { display: inline-block; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.04em; color: #555; background: #e8e8e8; border-radius: 999px; padding: 3px 10px; margin-bottom: 24px; }
  .content { white-space: pre-wrap; overflow-wrap: break-word; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 0.97rem; background: #fff; border: 1px solid #e0e0e0; border-radius: 12px; padding: 24px; }
  .fn-ref { color: #2563eb; font-weight: 700; font-size: 0.7em; vertical-align: super; cursor: help; }
  .footnotes { margin-top: 32px; border-top: 1px solid #e0e0e0; padding-top: 20px; }
  .footnotes h2 { font-size: 1rem; margin-bottom: 12px; color: #444; }
  .footnotes ol { list-style: none; display: grid; gap: 8px; }
  .footnotes li { font-size: 0.88rem; color: #1f2937; white-space: pre-wrap; }
  .footnotes .num { color: #2563eb; font-weight: 700; margin-right: 6px; }
</style>
</head>
<body>
<main>
  <span class="badge">Read-only shared note</span>
  <h1>${escapeHtml(title)}</h1>
  <div class="content">${renderContent(content, footnotes)}</div>
  ${renderFootnoteList(footnotes)}
</main>
</body>
</html>`;
}

export const share = new Hono<AppContext>();

share.get('/:token', async (c) => {
  const token = c.req.param('token');

  const row = await c.env.DB.prepare(
    'SELECT title, content, footnotes FROM notes WHERE public_token = ?'
  )
    .bind(token)
    .first<{ title: string; content: string; footnotes: string }>();

  if (!row) {
    return c.text('This shared note was not found or is no longer public.', 404);
  }

  return c.html(renderPage(row.title, row.content, row.footnotes));
});
