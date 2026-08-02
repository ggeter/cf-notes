import { describe, expect, it } from 'vitest';
import {
  cleanContent,
  cleanFootnotes,
  cleanNotePayload,
  cleanTitle,
  ValidationError,
} from '../src/validation';

describe('cleanTitle', () => {
  it('trims surrounding whitespace', () => {
    expect(cleanTitle('  hello  ')).toBe('hello');
  });

  it('rejects an empty title', () => {
    expect(() => cleanTitle('')).toThrow(ValidationError);
  });

  it('rejects a whitespace-only title', () => {
    expect(() => cleanTitle('   \n  ')).toThrow(ValidationError);
  });

  it('truncates to 240 characters', () => {
    const long = 'a'.repeat(300);
    expect(cleanTitle(long)).toHaveLength(240);
  });
});

describe('cleanContent', () => {
  it('normalizes CRLF and CR to LF', () => {
    expect(cleanContent('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });

  it('passes plain text through unchanged', () => {
    expect(cleanContent('plain\ntext')).toBe('plain\ntext');
  });

  it('accepts empty content', () => {
    expect(cleanContent('')).toBe('');
  });
});

describe('cleanFootnotes', () => {
  it('treats empty input as an empty list', () => {
    expect(cleanFootnotes('', 10)).toBe('[]');
    expect(cleanFootnotes('[]', 10)).toBe('[]');
  });

  it('rejects invalid JSON', () => {
    expect(() => cleanFootnotes('{nope', 10)).toThrow(ValidationError);
  });

  it('rejects a non-array payload', () => {
    expect(() => cleanFootnotes('{"id":"1"}', 10)).toThrow(ValidationError);
  });

  it('rejects non-object items', () => {
    expect(() => cleanFootnotes('[null]', 10)).toThrow(ValidationError);
    expect(() => cleanFootnotes('[42]', 10)).toThrow(ValidationError);
  });

  it('assigns default ids by input position and sorts by offset', () => {
    const input = JSON.stringify([
      { offset: 5, text: 'second' },
      { id: 'x', offset: 2, text: 'first' },
    ]);
    const cleaned = JSON.parse(cleanFootnotes(input, 10));

    expect(cleaned).toEqual([
      { id: 'x', offset: 2, text: 'first' },
      { id: '1', offset: 5, text: 'second' },
    ]);
  });

  it('rejects a negative offset', () => {
    const input = JSON.stringify([{ offset: -1, text: 'bad' }]);
    expect(() => cleanFootnotes(input, 10)).toThrow(ValidationError);
  });

  it('rejects an offset past the end of the content', () => {
    const input = JSON.stringify([{ offset: 11, text: 'bad' }]);
    expect(() => cleanFootnotes(input, 10)).toThrow(ValidationError);
  });

  it('accepts an offset at exactly the content length', () => {
    const input = JSON.stringify([{ offset: 10, text: 'ok' }]);
    expect(() => cleanFootnotes(input, 10)).not.toThrow();
  });

  it('rejects a non-integer offset', () => {
    const input = JSON.stringify([{ offset: 1.5, text: 'bad' }]);
    expect(() => cleanFootnotes(input, 10)).toThrow(ValidationError);
  });

  it('truncates long ids to 64 characters', () => {
    const input = JSON.stringify([{ id: 'i'.repeat(100), offset: 0, text: '' }]);
    const cleaned = JSON.parse(cleanFootnotes(input, 10));
    expect(cleaned[0].id).toHaveLength(64);
  });

  it('normalizes newlines in footnote text', () => {
    const input = JSON.stringify([{ offset: 0, text: 'a\r\nb\rc' }]);
    const cleaned = JSON.parse(cleanFootnotes(input, 10));
    expect(cleaned[0].text).toBe('a\nb\nc');
  });

  it('defaults missing text to an empty string', () => {
    const input = JSON.stringify([{ offset: 0 }]);
    const cleaned = JSON.parse(cleanFootnotes(input, 10));
    expect(cleaned[0].text).toBe('');
  });
});

describe('cleanNotePayload', () => {
  it('cleans all fields together', () => {
    const payload = cleanNotePayload({
      title: '  My Note  ',
      content: 'body\r\ntext',
      footnotes: JSON.stringify([{ offset: 2, text: 'fn' }]),
    });

    expect(payload.title).toBe('My Note');
    expect(payload.content).toBe('body\ntext');
    expect(JSON.parse(payload.footnotes)).toEqual([
      { id: '1', offset: 2, text: 'fn' },
    ]);
  });

  it('validates footnote offsets against the cleaned content length', () => {
    expect(() =>
      cleanNotePayload({
        title: 't',
        content: 'abc',
        footnotes: JSON.stringify([{ offset: 4, text: 'past end' }]),
      })
    ).toThrow(ValidationError);
  });

  it('requires a title', () => {
    expect(() => cleanNotePayload({ content: 'x' })).toThrow(ValidationError);
  });

  it('defaults missing content and footnotes', () => {
    const payload = cleanNotePayload({ title: 'only title' });
    expect(payload.content).toBe('');
    expect(payload.footnotes).toBe('[]');
  });
});
