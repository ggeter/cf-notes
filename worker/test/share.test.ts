import { describe, expect, it } from 'vitest';
import type { Env } from '../src/env';
import { share } from '../src/share';

type NoteRow = {
  title: string;
  content: string;
  footnotes: string;
};

function stubEnv(row: NoteRow | null, captured?: { binds: unknown[][] }): Env {
  return {
    DB: {
      prepare: () => ({
        bind: (...args: unknown[]) => {
          captured?.binds.push(args);
          return { first: async () => row };
        },
      }),
    },
  } as unknown as Env;
}

describe('GET /s/:token', () => {
  it('returns 404 when the token matches no note', async () => {
    const res = await share.request('/missing-token', {}, stubEnv(null));

    expect(res.status).toBe(404);
    expect(await res.text()).toContain('no longer public');
  });

  it('looks up the note by the URL token', async () => {
    const captured = { binds: [] as unknown[][] };
    const row = { title: 't', content: 'c', footnotes: '[]' };

    await share.request('/tok123', {}, stubEnv(row, captured));

    expect(captured.binds).toEqual([['tok123']]);
  });

  it('escapes HTML in the title and content', async () => {
    const row = {
      title: '<script>alert("title")</script>',
      content: 'body <img src=x onerror=alert(1)> end',
      footnotes: '[]',
    };

    const res = await share.request('/tok', {}, stubEnv(row));
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('escapes HTML in footnote text', async () => {
    const row = {
      title: 't',
      content: 'abc',
      footnotes: JSON.stringify([{ id: '1', offset: 1, text: '<b>bold</b>' }]),
    };

    const res = await share.request('/tok', {}, stubEnv(row));
    const html = await res.text();

    expect(html).not.toContain('<b>bold</b>');
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;');
  });

  it('renders numbered footnote refs and the footnote list', async () => {
    const row = {
      title: 't',
      content: 'abcdef',
      footnotes: JSON.stringify([
        { id: 'b', offset: 4, text: 'second note' },
        { id: 'a', offset: 1, text: 'first note' },
      ]),
    };

    const res = await share.request('/tok', {}, stubEnv(row));
    const html = await res.text();

    const firstRef = html.indexOf('<sup class="fn-ref"');
    const secondRef = html.indexOf('<sup class="fn-ref"', firstRef + 1);
    expect(firstRef).toBeGreaterThan(-1);
    expect(secondRef).toBeGreaterThan(firstRef);

    const firstNote = html.indexOf('first note');
    const secondNote = html.indexOf('second note');
    expect(firstNote).toBeGreaterThan(-1);
    expect(secondNote).toBeGreaterThan(firstNote);
  });

  it('renders without footnotes when the JSON is invalid', async () => {
    const row = { title: 't', content: 'plain content', footnotes: '{broken' };

    const res = await share.request('/tok', {}, stubEnv(row));
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(html).toContain('plain content');
    expect(html).not.toContain('class="footnotes"');
  });

  it('marks the page as noindex', async () => {
    const row = { title: 't', content: 'c', footnotes: '[]' };

    const res = await share.request('/tok', {}, stubEnv(row));
    const html = await res.text();

    expect(html).toContain('<meta name="robots" content="noindex"');
  });
});
