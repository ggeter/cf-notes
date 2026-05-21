import { DbConnection } from './module_bindings';
import type { Note as GeneratedNote } from './module_bindings/types';

const SPACETIMEDB_URI = 'wss://maincloud.spacetimedb.com';
const DB_NAME = 'notes';
const TOKEN_KEY = 'notes_token';

type NoteRow = GeneratedNote & { footnotes?: string };
type TextToken = { type: 'text'; text: string };
type NoteToken = { type: 'note'; id: string; text: string };
type DocToken = TextToken | NoteToken;
type Unit = { type: 'char'; ch: string } | NoteToken;
type SelectionOffsets = { start: number; end: number };
type TimestampLike = { microsSinceUnixEpoch: bigint };
type FootnoteRecord = { id: string; offset: number; text: string };

function requiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);

  if (!el) {
    throw new Error(`Missing element #${id}`);
  }

  return el as T;
}

const notesList = requiredElement<HTMLDivElement>('notes-list');
const searchInput = requiredElement<HTMLInputElement>('search');
const btnNew = requiredElement<HTMLButtonElement>('btn-new');
const btnSave = requiredElement<HTMLButtonElement>('btn-save');
const btnDelete = requiredElement<HTMLButtonElement>('btn-delete');
const editorToolbar = requiredElement<HTMLDivElement>('editor-toolbar');
const editorForm = requiredElement<HTMLDivElement>('editor-form');
const noteTitle = requiredElement<HTMLInputElement>('note-title');
const editor = requiredElement<HTMLDivElement>('note-content');
const placeholder = requiredElement<HTMLDivElement>('placeholder-pane');
const statusEl = requiredElement<HTMLDivElement>('status');
const footer = requiredElement<HTMLElement>('footnoteFooter');
const footerTitle = requiredElement<HTMLDivElement>('footerTitle');
const visibleFootnotes = requiredElement<HTMLDivElement>('visibleFootnotes');
const showAllButton = requiredElement<HTMLButtonElement>('showAllButton');
const modalBackdrop = requiredElement<HTMLDivElement>('modalBackdrop');
const closeModalButton = requiredElement<HTMLButtonElement>('closeModalButton');
const allFootnotesList = requiredElement<HTMLDivElement>('allFootnotesList');

let conn: DbConnection | null = null;
let activeNoteId: bigint | null = null;
let allNotes: NoteRow[] = [];
let doc: DocToken[] = [];
let nextNoteId = 1;
let lastSelection: SelectionOffsets = { start: 0, end: 0 };
let footerRaf = 0;
let pendingCreate = false;
let pendingCreateKey: string | null = null;
let saveInFlight = false;
let saveResetTimer = 0;
let statusTimer = 0;

const historyStack: Array<{
  doc: DocToken[];
  nextNoteId: number;
  selection: SelectionOffsets;
}> = [];
const redoStack: Array<{
  doc: DocToken[];
  nextNoteId: number;
  selection: SelectionOffsets;
}> = [];
const HISTORY_LIMIT = 120;

function setStatus(msg: string, type = '') {
  window.clearTimeout(statusTimer);
  statusEl.textContent = msg;
  statusEl.className = type;

  if (msg) {
    statusTimer = window.setTimeout(() => {
      statusEl.textContent = '';
      statusEl.className = '';
    }, 3000);
  }
}

function setSaveInFlight(inFlight: boolean) {
  window.clearTimeout(saveResetTimer);
  saveInFlight = inFlight;
  btnSave.disabled = inFlight;

  if (inFlight) {
    saveResetTimer = window.setTimeout(() => {
      saveInFlight = false;
      pendingCreate = false;
      pendingCreateKey = null;
      btnSave.disabled = false;
    }, 15000);
  }
}

function formatDate(ts: TimestampLike) {
  const ms = Number(ts.microsSinceUnixEpoch / 1000n);

  return new Date(ms).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function normalizeText(text: string) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseFootnotes(value?: string): FootnoteRecord[] {
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .map((item, index) => {
        const record = item && typeof item === 'object'
          ? (item as Record<string, unknown>)
          : {};
        const offset = Number(record.offset);

        return {
          id: typeof record.id === 'string' ? record.id : String(index + 1),
          offset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
          text: typeof record.text === 'string' ? normalizeText(record.text) : '',
        };
      })
      .sort((a, b) => a.offset - b.offset);
  } catch {
    return [];
  }
}

function deserializeDoc(content: string, footnoteJson?: string): DocToken[] {
  const text = normalizeText(content);
  const footnotes = parseFootnotes(footnoteJson);
  const tokens: DocToken[] = [];
  let cursor = 0;
  let maxNumericId = 0;

  for (const footnote of footnotes) {
    const offset = Math.max(cursor, Math.min(footnote.offset, text.length));

    if (offset > cursor) {
      tokens.push({ type: 'text', text: text.slice(cursor, offset) });
    }

    tokens.push({ type: 'note', id: footnote.id, text: footnote.text });
    cursor = offset;

    const numericId = Number(footnote.id);
    if (Number.isSafeInteger(numericId)) {
      maxNumericId = Math.max(maxNumericId, numericId);
    }
  }

  if (cursor < text.length) {
    tokens.push({ type: 'text', text: text.slice(cursor) });
  }

  nextNoteId = Math.max(maxNumericId + 1, 1);
  return tokens;
}

function serializeDoc(tokens = doc) {
  let content = '';
  const footnotes: FootnoteRecord[] = [];

  for (const token of tokens) {
    if (token.type === 'text') {
      content += token.text;
    } else {
      footnotes.push({
        id: token.id,
        offset: content.length,
        text: token.text,
      });
    }
  }

  return {
    content,
    footnotes,
    footnotesJson: JSON.stringify(footnotes),
  };
}

function cloneDoc(tokens = doc): DocToken[] {
  return tokens.map((token) =>
    token.type === 'text'
      ? { type: 'text', text: token.text }
      : { type: 'note', id: token.id, text: token.text }
  );
}

function docToUnits(tokens = doc): Unit[] {
  const units: Unit[] = [];

  for (const token of tokens) {
    if (token.type === 'text') {
      for (let i = 0; i < token.text.length; i++) {
        units.push({ type: 'char', ch: token.text[i] });
      }
    } else {
      units.push({ type: 'note', id: token.id, text: token.text });
    }
  }

  return units;
}

function unitsToDoc(units: Unit[]): DocToken[] {
  const tokens: DocToken[] = [];
  let buffer = '';

  function flushText() {
    if (buffer) {
      tokens.push({ type: 'text', text: buffer });
      buffer = '';
    }
  }

  for (const unit of units) {
    if (unit.type === 'char') {
      buffer += unit.ch;
    } else {
      flushText();
      tokens.push({ type: 'note', id: unit.id, text: unit.text });
    }
  }

  flushText();
  return tokens;
}

function textToUnits(text: string): Unit[] {
  return [...normalizeText(text)].map((ch) => ({ type: 'char', ch }));
}

function isSlashSlashAt(units: Unit[], index: number) {
  const first = units[index];
  const second = units[index + 1];

  return (
    index + 1 < units.length &&
    first.type === 'char' &&
    first.ch === '/' &&
    second.type === 'char' &&
    second.ch === '/'
  );
}

function convertDelimitedNotes(units: Unit[], positionsToMap: number[]) {
  const output: Unit[] = [];
  const transforms: Array<{
    start: number;
    end: number;
    newStart: number;
    oldLength: number;
    newLength: number;
  }> = [];
  let i = 0;

  while (i < units.length) {
    if (!isSlashSlashAt(units, i)) {
      output.push(units[i]);
      i++;
      continue;
    }

    const start = i;
    let j = i + 2;
    let foundClose = false;

    while (j < units.length) {
      if (units[j].type === 'note') {
        break;
      }

      if (isSlashSlashAt(units, j)) {
        foundClose = true;
        break;
      }

      j++;
    }

    if (!foundClose) {
      output.push(units[i]);
      i++;
      continue;
    }

    const end = j + 2;
    const body = units
      .slice(start + 2, j)
      .map((unit) => (unit.type === 'char' ? unit.ch : ''))
      .join('');
    const newStart = output.length;

    output.push({
      type: 'note',
      id: String(nextNoteId++),
      text: body,
    });

    transforms.push({
      start,
      end,
      newStart,
      oldLength: end - start,
      newLength: 1,
    });

    i = end;
  }

  function mapPosition(pos: number) {
    let delta = 0;

    for (const transform of transforms) {
      if (pos < transform.start) {
        break;
      }

      if (pos <= transform.end) {
        return pos === transform.start ? transform.newStart : transform.newStart + 1;
      }

      delta += transform.newLength - transform.oldLength;
    }

    return pos + delta;
  }

  return {
    units: output,
    positions: positionsToMap.map(mapPosition),
  };
}

function getDocumentLength() {
  return docToUnits().length;
}

function childUnitLength(node: Node) {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent?.length ?? 0;
  }

  if (
    node.nodeType === Node.ELEMENT_NODE &&
    (node as Element).classList.contains('fn-ref')
  ) {
    return 1;
  }

  return 0;
}

function topLevelChildOfEditor(node: Node | null) {
  let current = node;

  while (current && current.parentNode !== editor) {
    current = current.parentNode;
  }

  return current;
}

function sumUnitsBeforeChild(child: Node) {
  let total = 0;

  for (const node of Array.from(editor.childNodes)) {
    if (node === child) {
      break;
    }
    total += childUnitLength(node);
  }

  return total;
}

function domPositionToModelOffset(node: Node, offset: number) {
  if (node === editor) {
    let total = 0;
    const limit = Math.min(offset, editor.childNodes.length);

    for (let i = 0; i < limit; i++) {
      total += childUnitLength(editor.childNodes[i]);
    }

    return total;
  }

  const child = topLevelChildOfEditor(node);

  if (!child) {
    return lastSelection.end;
  }

  const before = sumUnitsBeforeChild(child);

  if (child.nodeType === Node.TEXT_NODE) {
    return before + Math.min(offset, child.textContent?.length ?? 0);
  }

  if (
    child.nodeType === Node.ELEMENT_NODE &&
    (child as Element).classList.contains('fn-ref')
  ) {
    return before + (offset > 0 ? 1 : 0);
  }

  return before;
}

function clampSelection(selection: SelectionOffsets): SelectionOffsets {
  const max = getDocumentLength();
  const start = Math.max(0, Math.min(selection.start, max));
  const end = Math.max(0, Math.min(selection.end, max));

  return { start: Math.min(start, end), end: Math.max(start, end) };
}

function getSelectionOffsets(): SelectionOffsets {
  const selection = window.getSelection();

  if (!selection || selection.rangeCount === 0) {
    return clampSelection(lastSelection);
  }

  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;

  if (!editor.contains(common) && common !== editor) {
    return clampSelection(lastSelection);
  }

  return clampSelection({
    start: domPositionToModelOffset(range.startContainer, range.startOffset),
    end: domPositionToModelOffset(range.endContainer, range.endOffset),
  });
}

function modelOffsetToDomPosition(pos: number) {
  let remaining = Math.max(0, pos);

  for (let i = 0; i < editor.childNodes.length; i++) {
    const child = editor.childNodes[i];
    const len = childUnitLength(child);

    if (child.nodeType === Node.TEXT_NODE) {
      if (remaining <= len) {
        return { node: child, offset: remaining };
      }
      remaining -= len;
      continue;
    }

    if (
      child.nodeType === Node.ELEMENT_NODE &&
      (child as Element).classList.contains('fn-ref')
    ) {
      if (remaining === 0) {
        return { node: editor, offset: i };
      }

      if (remaining === 1) {
        return { node: editor, offset: i + 1 };
      }

      remaining -= 1;
    }
  }

  return { node: editor, offset: editor.childNodes.length };
}

function setSelectionOffsets(start: number, end = start) {
  const range = document.createRange();
  const startPos = modelOffsetToDomPosition(start);
  const endPos = modelOffsetToDomPosition(end);
  const selection = window.getSelection();

  if (!selection) {
    return;
  }

  range.setStart(startPos.node, startPos.offset);
  range.setEnd(endPos.node, endPos.offset);
  selection.removeAllRanges();
  selection.addRange(range);
  lastSelection = clampSelection({ start, end });
}

function getFootnotesInOrder() {
  const footnotes: Array<FootnoteRecord & { number: number }> = [];
  let number = 1;
  let offset = 0;

  for (const token of doc) {
    if (token.type === 'text') {
      offset += token.text.length;
    } else {
      footnotes.push({
        id: token.id,
        number,
        text: token.text,
        offset,
      });
      number++;
      offset += 1;
    }
  }

  return footnotes;
}

function renderDocument(
  selectionStart = lastSelection.start,
  selectionEnd = lastSelection.end,
  options: { keepScroll?: boolean; focusEditor?: boolean } = {}
) {
  const keepScroll = options.keepScroll !== false;
  const focusEditor = options.focusEditor !== false;
  const previousScrollTop = editor.scrollTop;
  let noteNumber = 1;

  editor.replaceChildren();

  for (const token of doc) {
    if (token.type === 'text') {
      editor.appendChild(document.createTextNode(token.text));
    } else {
      const sup = document.createElement('sup');
      sup.className = 'fn-ref';
      sup.dataset.noteId = token.id;
      sup.contentEditable = 'false';
      sup.textContent = String(noteNumber);
      sup.title = token.text || '(empty footnote)';
      sup.setAttribute(
        'aria-label',
        `Footnote ${noteNumber}: ${token.text || 'empty footnote'}`
      );
      editor.appendChild(sup);
      noteNumber++;
    }
  }

  if (keepScroll) {
    editor.scrollTop = previousScrollTop;
  }

  if (focusEditor && !editorForm.classList.contains('hidden')) {
    editor.focus({ preventScroll: true });
    setSelectionOffsets(selectionStart, selectionEnd);
    requestAnimationFrame(ensureSelectionVisible);
  }

  updateFooterSoon();
}

function ensureSelectionVisible() {
  const selection = window.getSelection();

  if (!selection || selection.rangeCount === 0) {
    return;
  }

  const range = selection.getRangeAt(0);
  const rect = range.getBoundingClientRect();

  if (!rect || (rect.width === 0 && rect.height === 0)) {
    return;
  }

  const footerHeight = footer.classList.contains('hidden') ? 0 : footer.offsetHeight;
  const editorRect = editor.getBoundingClientRect();
  const bottomLimit = Math.min(window.innerHeight, editorRect.bottom) - footerHeight - 22;

  if (rect.bottom > bottomLimit) {
    editor.scrollTop += rect.bottom - bottomLimit;
  } else if (rect.top < editorRect.top + 12) {
    editor.scrollTop -= editorRect.top + 12 - rect.top;
  }
}

function saveHistory() {
  historyStack.push({
    doc: cloneDoc(),
    nextNoteId,
    selection: getSelectionOffsets(),
  });

  if (historyStack.length > HISTORY_LIMIT) {
    historyStack.shift();
  }

  redoStack.length = 0;
}

function restoreSnapshot(snapshot: {
  doc: DocToken[];
  nextNoteId: number;
  selection: SelectionOffsets;
}) {
  doc = cloneDoc(snapshot.doc);
  nextNoteId = snapshot.nextNoteId;
  renderDocument(snapshot.selection.start, snapshot.selection.end);
}

function undo() {
  if (historyStack.length === 0) {
    return;
  }

  redoStack.push({
    doc: cloneDoc(),
    nextNoteId,
    selection: getSelectionOffsets(),
  });

  restoreSnapshot(historyStack.pop()!);
}

function redo() {
  if (redoStack.length === 0) {
    return;
  }

  historyStack.push({
    doc: cloneDoc(),
    nextNoteId,
    selection: getSelectionOffsets(),
  });

  restoreSnapshot(redoStack.pop()!);
}

function commitUnits(units: Unit[], selectionStart: number, selectionEnd: number) {
  const converted = convertDelimitedNotes(units, [selectionStart, selectionEnd]);

  doc = unitsToDoc(converted.units);
  renderDocument(converted.positions[0], converted.positions[1]);
}

function replaceSelectionWithText(text: string) {
  const normalized = normalizeText(text);

  if (!normalized) {
    return;
  }

  const selection = getSelectionOffsets();
  const units = docToUnits();
  const inserted = textToUnits(normalized);

  saveHistory();
  units.splice(selection.start, selection.end - selection.start, ...inserted);

  const newCursor = selection.start + normalized.length;
  commitUnits(units, newCursor, newCursor);
}

function deleteRange(start: number, end: number) {
  if (start === end) {
    return;
  }

  const units = docToUnits();

  saveHistory();
  units.splice(start, end - start);
  commitUnits(units, start, start);
}

function deleteBackward() {
  const selection = getSelectionOffsets();

  if (selection.start !== selection.end) {
    deleteRange(selection.start, selection.end);
    return;
  }

  if (selection.start > 0) {
    deleteRange(selection.start - 1, selection.start);
  }
}

function deleteForward() {
  const selection = getSelectionOffsets();

  if (selection.start !== selection.end) {
    deleteRange(selection.start, selection.end);
    return;
  }

  if (selection.start < getDocumentLength()) {
    deleteRange(selection.start, selection.start + 1);
  }
}

function selectedTextForClipboard(start: number, end: number) {
  return docToUnits()
    .slice(start, end)
    .map((unit) => (unit.type === 'char' ? unit.ch : `//${unit.text}//`))
    .join('');
}

function deleteNoteById(id: string) {
  const units = docToUnits();
  const index = units.findIndex((unit) => unit.type === 'note' && unit.id === id);

  if (index === -1) {
    return;
  }

  const selection = getSelectionOffsets();
  const mapAfterDelete = (pos: number) => (pos <= index ? pos : pos - 1);

  saveHistory();
  units.splice(index, 1);
  doc = unitsToDoc(units);
  renderDocument(mapAfterDelete(selection.start), mapAfterDelete(selection.end));
}

function updateFooterSoon() {
  cancelAnimationFrame(footerRaf);
  footerRaf = requestAnimationFrame(updateVisibleFootnotes);
}

function updateVisibleFootnotes() {
  if (editorForm.classList.contains('hidden')) {
    footer.classList.add('hidden');
    return;
  }

  const all = getFootnotesInOrder();

  if (all.length === 0) {
    footer.classList.add('hidden');
    editor.style.paddingBottom = '72px';
    visibleFootnotes.replaceChildren();
    return;
  }

  footer.classList.remove('hidden');

  const footerTop = footer.getBoundingClientRect().top || window.innerHeight;
  const metaById = new Map(all.map((item) => [item.id, item]));
  const visibleIds: string[] = [];
  const seen = new Set<string>();

  editor.querySelectorAll<HTMLElement>('.fn-ref').forEach((ref) => {
    const rect = ref.getBoundingClientRect();
    const id = ref.dataset.noteId;

    if (!id) {
      return;
    }

    const isVisible =
      rect.bottom > editor.getBoundingClientRect().top &&
      rect.top < footerTop &&
      rect.right > 0 &&
      rect.left < window.innerWidth;

    if (isVisible && !seen.has(id)) {
      seen.add(id);
      visibleIds.push(id);
    }
  });

  renderFooter(visibleIds, metaById, all.length);
  syncEditorPaddingToFooter();
}

function syncEditorPaddingToFooter() {
  editor.style.paddingBottom = footer.classList.contains('hidden')
    ? '72px'
    : `${footer.offsetHeight + 34}px`;
}

function trashIconSvg() {
  return `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 7h16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <path d="M10 11v6M14 11v6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <path d="M6 7l1 14h10l1-14" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
      <path d="M9 7V4h6v3" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
    </svg>
  `;
}

function arrowIconSvg() {
  return `
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <path d="M13 6l6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>
  `;
}

function appendFootnoteText(parent: HTMLElement, text: string) {
  if (text) {
    parent.textContent = text;
    return;
  }

  const empty = document.createElement('span');
  empty.className = 'empty-note';
  empty.textContent = '(empty footnote)';
  parent.appendChild(empty);
}

function renderFooter(
  visibleIds: string[],
  metaById: Map<string, FootnoteRecord & { number: number }>,
  totalCount: number
) {
  visibleFootnotes.replaceChildren();
  footerTitle.textContent =
    visibleIds.length === 1
      ? '1 footnote in view'
      : `${visibleIds.length} footnotes in view`;
  showAllButton.textContent = `show all footnotes (${totalCount})`;

  if (visibleIds.length === 0) {
    const message = document.createElement('p');
    message.className = 'muted-message';
    message.textContent = 'No footnote references are currently visible.';
    visibleFootnotes.appendChild(message);
    return;
  }

  for (const id of visibleIds) {
    const item = metaById.get(id);

    if (!item) {
      continue;
    }

    const row = document.createElement('div');
    row.className = 'footnote-item';

    const number = document.createElement('div');
    number.className = 'footnote-number';
    number.textContent = `${item.number}.`;

    const text = document.createElement('div');
    text.className = 'footnote-text';
    appendFootnoteText(text, item.text);

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'icon-button danger';
    deleteButton.title = `Delete footnote ${item.number}`;
    deleteButton.setAttribute('aria-label', `Delete footnote ${item.number}`);
    deleteButton.innerHTML = trashIconSvg();
    deleteButton.addEventListener('click', () => deleteNoteById(id));

    row.appendChild(number);
    row.appendChild(text);
    row.appendChild(deleteButton);
    visibleFootnotes.appendChild(row);
  }
}

function openAllFootnotesModal() {
  renderAllFootnotesModal();
  modalBackdrop.hidden = false;
  closeModalButton.focus();
}

function closeAllFootnotesModal() {
  modalBackdrop.hidden = true;
  editor.focus({ preventScroll: true });
}

function renderAllFootnotesModal() {
  const all = getFootnotesInOrder();
  allFootnotesList.replaceChildren();

  if (all.length === 0) {
    const message = document.createElement('p');
    message.className = 'muted-message';
    message.textContent = 'This note has no footnotes yet.';
    allFootnotesList.appendChild(message);
    return;
  }

  for (const item of all) {
    const row = document.createElement('div');
    row.className = 'modal-footnote-item';

    const jumpButton = document.createElement('button');
    jumpButton.type = 'button';
    jumpButton.className = 'icon-button';
    jumpButton.title = `Go to footnote ${item.number}`;
    jumpButton.setAttribute('aria-label', `Go to footnote ${item.number}`);
    jumpButton.innerHTML = arrowIconSvg();
    jumpButton.addEventListener('click', () => jumpToNote(item.id));

    const body = document.createElement('div');
    const heading = document.createElement('div');
    heading.className = 'modal-footnote-heading';
    heading.textContent = `Footnote ${item.number}`;

    const text = document.createElement('div');
    text.className = 'modal-footnote-text';
    appendFootnoteText(text, item.text);

    body.appendChild(heading);
    body.appendChild(text);
    row.appendChild(jumpButton);
    row.appendChild(body);
    allFootnotesList.appendChild(row);
  }
}

function findNoteOffsetById(id: string) {
  let offset = 0;

  for (const token of doc) {
    if (token.type === 'text') {
      offset += token.text.length;
    } else {
      if (token.id === id) {
        return offset;
      }
      offset += 1;
    }
  }

  return null;
}

function jumpToNote(id: string) {
  closeAllFootnotesModal();

  const offset = findNoteOffsetById(id);
  const ref = Array.from(editor.querySelectorAll<HTMLElement>('.fn-ref')).find(
    (item) => item.dataset.noteId === id
  );

  if (offset !== null) {
    setSelectionOffsets(offset + 1, offset + 1);
  }

  if (ref) {
    ref.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    ref.classList.add('flash');
    window.setTimeout(() => ref.classList.remove('flash'), 1500);
  }

  updateFooterSoon();
}

function showEditor(show: boolean) {
  editorToolbar.classList.toggle('hidden', !show);
  editorForm.classList.toggle('hidden', !show);
  placeholder.style.display = show ? 'none' : '';

  if (!show) {
    footer.classList.add('hidden');
  } else {
    updateFooterSoon();
  }
}

function resetEditorState(tokens: DocToken[] = []) {
  doc = cloneDoc(tokens);
  lastSelection = { start: 0, end: 0 };
  historyStack.length = 0;
  redoStack.length = 0;
  renderDocument(0, 0, { focusEditor: false });
}

function openNote(id: bigint) {
  const note = allNotes.find((n) => n.id === id);

  if (!note) {
    return;
  }

  activeNoteId = id;
  noteTitle.value = note.title;
  resetEditorState(deserializeDoc(note.content, note.footnotes));
  showEditor(true);
  renderDocument(0, 0, { focusEditor: false });
  renderList();
}

function clearEditor() {
  activeNoteId = null;
  noteTitle.value = '';
  resetEditorState();
  showEditor(false);
  renderList();
}

function noteFootnoteText(note: NoteRow) {
  return parseFootnotes(note.footnotes)
    .map((footnote) => footnote.text)
    .join(' ');
}

function getNotePreview(note: NoteRow) {
  const text = `${note.content} ${noteFootnoteText(note)}`.trim();
  return text ? text.slice(0, 80) : 'No content';
}

function getSearchQuery() {
  return searchInput.value.trim().toLowerCase();
}

function renderList() {
  const q = getSearchQuery();
  const filtered = q
    ? allNotes.filter((note) => {
        const haystack = `${note.title}\n${note.content}\n${noteFootnoteText(note)}`.toLowerCase();
        return haystack.includes(q);
      })
    : allNotes;
  const sorted = [...filtered].sort((a, b) =>
    Number(b.updatedAt.microsSinceUnixEpoch - a.updatedAt.microsSinceUnixEpoch)
  );

  notesList.replaceChildren();

  if (sorted.length === 0) {
    const empty = document.createElement('div');
    empty.id = 'empty-list';
    empty.textContent = q ? 'No notes match your search.' : 'No notes yet.';
    notesList.appendChild(empty);
    return;
  }

  for (const note of sorted) {
    const item = document.createElement('div');
    item.className = `note-item${note.id === activeNoteId ? ' active' : ''}`;
    item.dataset.id = String(note.id);
    item.innerHTML = `
      <div class="note-item-title">${escapeHtml(note.title)}</div>
      <div class="note-item-preview">${escapeHtml(getNotePreview(note))}</div>
      <div class="note-item-date">${formatDate(note.updatedAt)}</div>
    `;
    item.addEventListener('click', () => openNote(note.id));
    notesList.appendChild(item);
  }
}

function upsertNote(note: NoteRow) {
  const idx = allNotes.findIndex((existing) => existing.id === note.id);

  if (idx === -1) {
    allNotes.push(note);
  } else {
    allNotes[idx] = note;
  }
}

function currentSavePayload() {
  const title = noteTitle.value.trim();

  if (!title) {
    setStatus('Title is required.', 'error');
    noteTitle.focus();
    return null;
  }

  const serialized = serializeDoc();

  return {
    title,
    content: serialized.content,
    footnotes: serialized.footnotesJson,
  };
}

function savePayloadKey(payload: { title: string; content: string; footnotes: string }) {
  return JSON.stringify(payload);
}

function noteRowKey(note: NoteRow) {
  return savePayloadKey({
    title: note.title,
    content: note.content,
    footnotes: note.footnotes ?? '[]',
  });
}

function noteTable() {
  if (!conn) {
    throw new Error('SpacetimeDB connection is not initialized.');
  }

  return conn.db.note;
}

function handleBeforeInput(event: InputEvent) {
  const type = event.inputType;

  if (type === 'insertText' || type === 'insertCompositionText') {
    event.preventDefault();
    replaceSelectionWithText(event.data || '');
    return;
  }

  if (type === 'insertParagraph' || type === 'insertLineBreak') {
    event.preventDefault();
    replaceSelectionWithText('\n');
    return;
  }

  if (type === 'deleteContentBackward') {
    event.preventDefault();
    deleteBackward();
    return;
  }

  if (type === 'deleteContentForward') {
    event.preventDefault();
    deleteForward();
    return;
  }

  if (type === 'deleteByCut') {
    event.preventDefault();
    const selection = getSelectionOffsets();
    deleteRange(selection.start, selection.end);
    return;
  }

  if (type === 'insertFromPaste') {
    event.preventDefault();
    replaceSelectionWithText(event.dataTransfer?.getData('text/plain') || '');
    return;
  }

  if (type === 'historyUndo') {
    event.preventDefault();
    undo();
    return;
  }

  if (type === 'historyRedo') {
    event.preventDefault();
    redo();
    return;
  }

  if (type && type.startsWith('format')) {
    event.preventDefault();
  }
}

function handlePaste(event: ClipboardEvent) {
  event.preventDefault();
  replaceSelectionWithText(event.clipboardData?.getData('text/plain') || '');
}

function handleCopy(event: ClipboardEvent) {
  const selection = getSelectionOffsets();

  if (selection.start === selection.end) {
    return;
  }

  event.preventDefault();
  event.clipboardData?.setData(
    'text/plain',
    selectedTextForClipboard(selection.start, selection.end)
  );
}

function handleCut(event: ClipboardEvent) {
  const selection = getSelectionOffsets();

  if (selection.start === selection.end) {
    return;
  }

  event.preventDefault();
  event.clipboardData?.setData(
    'text/plain',
    selectedTextForClipboard(selection.start, selection.end)
  );
  deleteRange(selection.start, selection.end);
}

function handleKeyDown(event: KeyboardEvent) {
  const isMod = event.metaKey || event.ctrlKey;
  const key = event.key.toLowerCase();

  if (isMod && key === 'z' && !event.shiftKey) {
    event.preventDefault();
    undo();
    return;
  }

  if (isMod && (key === 'y' || (key === 'z' && event.shiftKey))) {
    event.preventDefault();
    redo();
    return;
  }

  if (event.key === 'Tab') {
    event.preventDefault();
    replaceSelectionWithText('\t');
    return;
  }

  if (isMod && ['b', 'i', 'u'].includes(key)) {
    event.preventDefault();
  }
}

btnNew.addEventListener('click', () => {
  activeNoteId = null;
  noteTitle.value = '';
  nextNoteId = 1;
  resetEditorState();
  showEditor(true);
  noteTitle.focus();
  renderList();
});

btnSave.addEventListener('click', () => {
  if (saveInFlight) {
    return;
  }

  if (!conn) {
    setStatus('Not connected to SpacetimeDB yet.', 'error');
    return;
  }

  const payload = currentSavePayload();

  if (!payload) {
    return;
  }

  setSaveInFlight(true);

  if (activeNoteId === null) {
    pendingCreate = true;
    pendingCreateKey = savePayloadKey(payload);
    conn.reducers.createNote(payload);
    setStatus('Note created.', 'success');
  } else {
    conn.reducers.updateNote({ id: activeNoteId, ...payload });
    setStatus('Note saved.', 'success');
  }
});

btnDelete.addEventListener('click', () => {
  if (activeNoteId === null || !conn) {
    return;
  }

  if (!confirm('Delete this note?')) {
    return;
  }

  conn.reducers.deleteNote({ id: activeNoteId });
  clearEditor();
  setStatus('Note deleted.', 'success');
});

searchInput.addEventListener('input', renderList);
editor.addEventListener('beforeinput', (event) => handleBeforeInput(event as InputEvent));
editor.addEventListener('paste', handlePaste);
editor.addEventListener('copy', handleCopy);
editor.addEventListener('cut', handleCut);
editor.addEventListener('keydown', handleKeyDown);
editor.addEventListener('scroll', updateFooterSoon);
showAllButton.addEventListener('click', openAllFootnotesModal);
closeModalButton.addEventListener('click', closeAllFootnotesModal);

modalBackdrop.addEventListener('click', (event) => {
  if (event.target === modalBackdrop) {
    closeAllFootnotesModal();
  }
});

document.addEventListener('selectionchange', () => {
  const selection = window.getSelection();

  if (!selection || selection.rangeCount === 0) {
    return;
  }

  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;

  if (editor.contains(common) || common === editor) {
    lastSelection = getSelectionOffsets();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !modalBackdrop.hidden) {
    closeAllFootnotesModal();
  }
});

window.addEventListener('resize', updateFooterSoon);

conn = DbConnection.builder()
  .withUri(SPACETIMEDB_URI)
  .withDatabaseName(DB_NAME)
  .withToken(localStorage.getItem(TOKEN_KEY) ?? undefined)
  .onConnect((c: DbConnection, _identity: unknown, token: string) => {
    localStorage.setItem(TOKEN_KEY, token);
    c.subscriptionBuilder()
      .onApplied(() => {
        renderList();
      })
      .subscribe('SELECT * FROM note');
  })
  .onDisconnect(() => setStatus('Disconnected from SpacetimeDB.', 'error'))
  .onConnectError((_ctx: unknown, err: unknown) => {
    setStatus(`Connection error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  })
  .build();

noteTable().onInsert((_ctx: unknown, note: NoteRow) => {
  upsertNote(note);

  const isPendingCreate = pendingCreate && pendingCreateKey === noteRowKey(note);

  if (isPendingCreate) {
    pendingCreate = false;
    pendingCreateKey = null;
    setSaveInFlight(false);
    openNote(note.id);
  } else {
    renderList();
  }
});

noteTable().onUpdate((_ctx: unknown, _old: NoteRow, updated: NoteRow) => {
  upsertNote(updated);

  if (activeNoteId === updated.id) {
    setSaveInFlight(false);
  }

  renderList();
});

noteTable().onDelete((_ctx: unknown, note: NoteRow) => {
  allNotes = allNotes.filter((existing) => existing.id !== note.id);
  setSaveInFlight(false);

  if (activeNoteId === note.id) {
    clearEditor();
  } else {
    renderList();
  }
});

showEditor(false);
