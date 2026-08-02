(() => {
  // notes-app/src/api.ts
  var UnauthorizedError = class extends Error {
  };
  var ConflictError = class extends Error {
  };
  async function errorMessage(res, fallback) {
    try {
      const data = await res.json();
      return data.error || fallback;
    } catch {
      return fallback;
    }
  }
  async function request(path, init = {}) {
    const res = await fetch(path, {
      credentials: "same-origin",
      ...init
    });
    if (res.status === 401) {
      throw new UnauthorizedError("Not signed in.");
    }
    return res;
  }
  async function jsonRequest(path, init = {}) {
    const res = await request(path, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...init.headers ?? {}
      }
    });
    if (res.status === 409) {
      throw new ConflictError(await errorMessage(res, "Note changed elsewhere."));
    }
    if (!res.ok) {
      throw new Error(await errorMessage(res, `Request failed (${res.status}).`));
    }
    return await res.json();
  }
  async function getCurrentUser() {
    try {
      return await jsonRequest("/api/me");
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        return null;
      }
      throw err;
    }
  }
  function getNotes() {
    return jsonRequest("/api/notes");
  }
  function createNote(payload) {
    return jsonRequest("/api/notes", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  }
  function updateNote(id, payload, expectedVersion) {
    return jsonRequest(`/api/notes/${id}`, {
      method: "PUT",
      body: JSON.stringify({ ...payload, expectedVersion })
    });
  }
  async function deleteNote(id) {
    const res = await request(`/api/notes/${id}`, { method: "DELETE" });
    if (!res.ok && res.status !== 204) {
      throw new Error(await errorMessage(res, "Failed to delete note."));
    }
  }
  function shareNote(id) {
    return jsonRequest(`/api/notes/${id}/share`, {
      method: "POST"
    });
  }
  function unshareNote(id) {
    return jsonRequest(`/api/notes/${id}/share`, {
      method: "DELETE"
    });
  }
  async function logout() {
    await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
  }

  // notes-app/src/app.ts
  function requiredElement(id) {
    const el = document.getElementById(id);
    if (!el) {
      throw new Error(`Missing element #${id}`);
    }
    return el;
  }
  var notesList = requiredElement("notes-list");
  var searchInput = requiredElement("search");
  var sidebar = requiredElement("sidebar");
  var sidebarToggle = requiredElement("sidebar-toggle");
  var sidebarBackdrop = requiredElement("sidebar-backdrop");
  var btnNew = requiredElement("btn-new");
  var btnDelete = requiredElement("btn-delete");
  var editorToolbar = requiredElement("editor-toolbar");
  var collaborationStatus = requiredElement("collaboration-status");
  var saveIndicator = requiredElement("save-indicator");
  var editorForm = requiredElement("editor-form");
  var noteTitle = requiredElement("note-title");
  var editor = requiredElement("note-content");
  var placeholder = requiredElement("placeholder-pane");
  var statusEl = requiredElement("status");
  var footer = requiredElement("footnoteFooter");
  var footerTitle = requiredElement("footerTitle");
  var visibleFootnotes = requiredElement("visibleFootnotes");
  var showAllButton = requiredElement("showAllButton");
  var modalBackdrop = requiredElement("modalBackdrop");
  var closeModalButton = requiredElement("closeModalButton");
  var allFootnotesList = requiredElement("allFootnotesList");
  var btnShare = requiredElement("btn-share");
  var btnLogout = requiredElement("btn-logout");
  var userBadge = requiredElement("user-badge");
  var signinScreen = requiredElement("signin-screen");
  var currentUser = null;
  var activeNoteId = null;
  var activeNoteVersion = null;
  var allNotes = [];
  var doc = [];
  var nextNoteId = 1;
  var lastSelection = { start: 0, end: 0 };
  var footerRaf = 0;
  var saveInFlight = false;
  var saveResetTimer = 0;
  var autosaveTimer = 0;
  var editingIdleTimer = 0;
  var statusTimer = 0;
  var dirty = false;
  var conflict = false;
  var connected = false;
  var activeIsEditing = false;
  var pendingAutosaveAfterFlight = false;
  var lastSavedKey = "";
  var lastSentSaveKey = null;
  var sidebarOpen = false;
  var AUTOSAVE_DELAY_MS = 900;
  var EDITING_IDLE_MS = 5e3;
  var UNTITLED_TITLE = "Untitled Note";
  var MOBILE_SIDEBAR_QUERY = "(max-width: 760px)";
  var historyStack = [];
  var redoStack = [];
  var HISTORY_LIMIT = 120;
  function setStatus(msg, type = "") {
    window.clearTimeout(statusTimer);
    statusEl.textContent = msg;
    statusEl.className = type;
    if (msg) {
      statusTimer = window.setTimeout(() => {
        statusEl.textContent = "";
        statusEl.className = "";
      }, 3e3);
    }
  }
  function isMobileSidebar() {
    return window.matchMedia(MOBILE_SIDEBAR_QUERY).matches;
  }
  function setSidebarOpen(open) {
    sidebarOpen = open && isMobileSidebar();
    document.body.classList.toggle("sidebar-open", sidebarOpen);
    sidebarToggle.setAttribute("aria-expanded", String(sidebarOpen));
    sidebarToggle.setAttribute("aria-label", sidebarOpen ? "Close notes" : "Open notes");
    sidebarBackdrop.hidden = !sidebarOpen;
    if (sidebarOpen) {
      sidebar.focus({ preventScroll: true });
    }
  }
  function setSaveIndicator(message, type = "") {
    saveIndicator.textContent = message;
    saveIndicator.className = type;
  }
  function updateSaveIndicator() {
    if (conflict) {
      setSaveIndicator("Conflict: reload before saving", "error");
      return;
    }
    if (!connected) {
      setSaveIndicator("Offline", "error");
      return;
    }
    if (saveInFlight) {
      setSaveIndicator("Saving changes...", "saving");
      return;
    }
    if (dirty) {
      setSaveIndicator("Unsaved changes", "warning");
      return;
    }
    if (!editorForm.classList.contains("hidden")) {
      setSaveIndicator("All changes saved", "success");
      return;
    }
    setSaveIndicator("", "");
  }
  function setSaveInFlight(inFlight) {
    window.clearTimeout(saveResetTimer);
    saveInFlight = inFlight;
    updateSaveIndicator();
    if (inFlight) {
      saveResetTimer = window.setTimeout(() => {
        saveInFlight = false;
        pendingAutosaveAfterFlight = false;
        setStatus("Save timed out. Changes will retry when you keep editing.", "error");
        updateSaveIndicator();
      }, 15e3);
    }
  }
  function formatDate(ts) {
    return new Date(ts).toLocaleDateString(void 0, {
      month: "short",
      day: "numeric",
      year: "numeric"
    });
  }
  function normalizeText(text) {
    return String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  }
  function escapeHtml(s) {
    return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function parseFootnotes(value) {
    if (!value) {
      return [];
    }
    try {
      const parsed = JSON.parse(value);
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.map((item, index) => {
        const record = item && typeof item === "object" ? item : {};
        const offset = Number(record.offset);
        return {
          id: typeof record.id === "string" ? record.id : String(index + 1),
          offset: Number.isSafeInteger(offset) && offset >= 0 ? offset : 0,
          text: typeof record.text === "string" ? normalizeText(record.text) : ""
        };
      }).sort((a, b) => a.offset - b.offset);
    } catch {
      return [];
    }
  }
  function deserializeDoc(content, footnoteJson) {
    const text = normalizeText(content);
    const footnotes = parseFootnotes(footnoteJson);
    const tokens = [];
    let cursor = 0;
    let maxNumericId = 0;
    for (const footnote of footnotes) {
      const offset = Math.max(cursor, Math.min(footnote.offset, text.length));
      if (offset > cursor) {
        tokens.push({ type: "text", text: text.slice(cursor, offset) });
      }
      tokens.push({ type: "note", id: footnote.id, text: footnote.text });
      cursor = offset;
      const numericId = Number(footnote.id);
      if (Number.isSafeInteger(numericId)) {
        maxNumericId = Math.max(maxNumericId, numericId);
      }
    }
    if (cursor < text.length) {
      tokens.push({ type: "text", text: text.slice(cursor) });
    }
    nextNoteId = Math.max(maxNumericId + 1, 1);
    return tokens;
  }
  function serializeDoc(tokens = doc) {
    let content = "";
    const footnotes = [];
    for (const token of tokens) {
      if (token.type === "text") {
        content += token.text;
      } else {
        footnotes.push({
          id: token.id,
          offset: content.length,
          text: token.text
        });
      }
    }
    return {
      content,
      footnotes,
      footnotesJson: JSON.stringify(footnotes)
    };
  }
  function cloneDoc(tokens = doc) {
    return tokens.map(
      (token) => token.type === "text" ? { type: "text", text: token.text } : { type: "note", id: token.id, text: token.text }
    );
  }
  function docToUnits(tokens = doc) {
    const units = [];
    for (const token of tokens) {
      if (token.type === "text") {
        for (let i = 0; i < token.text.length; i++) {
          units.push({ type: "char", ch: token.text[i] });
        }
      } else {
        units.push({ type: "note", id: token.id, text: token.text });
      }
    }
    return units;
  }
  function unitsToDoc(units) {
    const tokens = [];
    let buffer = "";
    function flushText() {
      if (buffer) {
        tokens.push({ type: "text", text: buffer });
        buffer = "";
      }
    }
    for (const unit of units) {
      if (unit.type === "char") {
        buffer += unit.ch;
      } else {
        flushText();
        tokens.push({ type: "note", id: unit.id, text: unit.text });
      }
    }
    flushText();
    return tokens;
  }
  function textToUnits(text) {
    return [...normalizeText(text)].map((ch) => ({ type: "char", ch }));
  }
  function isSlashSlashAt(units, index) {
    const first = units[index];
    const second = units[index + 1];
    return index + 1 < units.length && first.type === "char" && first.ch === "/" && second.type === "char" && second.ch === "/";
  }
  function convertDelimitedNotes(units, positionsToMap) {
    const output = [];
    const transforms = [];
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
        if (units[j].type === "note") {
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
      const body = units.slice(start + 2, j).map((unit) => unit.type === "char" ? unit.ch : "").join("");
      const newStart = output.length;
      output.push({
        type: "note",
        id: String(nextNoteId++),
        text: body
      });
      transforms.push({
        start,
        end,
        newStart,
        oldLength: end - start,
        newLength: 1
      });
      i = end;
    }
    function mapPosition(pos) {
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
      positions: positionsToMap.map(mapPosition)
    };
  }
  function getDocumentLength() {
    return docToUnits().length;
  }
  function childUnitLength(node) {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.textContent?.length ?? 0;
    }
    if (node.nodeType === Node.ELEMENT_NODE && node.classList.contains("fn-ref")) {
      return 1;
    }
    return 0;
  }
  function topLevelChildOfEditor(node) {
    let current = node;
    while (current && current.parentNode !== editor) {
      current = current.parentNode;
    }
    return current;
  }
  function sumUnitsBeforeChild(child) {
    let total = 0;
    for (const node of Array.from(editor.childNodes)) {
      if (node === child) {
        break;
      }
      total += childUnitLength(node);
    }
    return total;
  }
  function domPositionToModelOffset(node, offset) {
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
    if (child.nodeType === Node.ELEMENT_NODE && child.classList.contains("fn-ref")) {
      return before + (offset > 0 ? 1 : 0);
    }
    return before;
  }
  function clampSelection(selection) {
    const max = getDocumentLength();
    const start = Math.max(0, Math.min(selection.start, max));
    const end = Math.max(0, Math.min(selection.end, max));
    return { start: Math.min(start, end), end: Math.max(start, end) };
  }
  function getSelectionOffsets() {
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
      end: domPositionToModelOffset(range.endContainer, range.endOffset)
    });
  }
  function modelOffsetToDomPosition(pos) {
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
      if (child.nodeType === Node.ELEMENT_NODE && child.classList.contains("fn-ref")) {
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
  function setSelectionOffsets(start, end = start) {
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
    const footnotes = [];
    let number = 1;
    let offset = 0;
    for (const token of doc) {
      if (token.type === "text") {
        offset += token.text.length;
      } else {
        footnotes.push({
          id: token.id,
          number,
          text: token.text,
          offset
        });
        number++;
        offset += 1;
      }
    }
    return footnotes;
  }
  function renderDocument(selectionStart = lastSelection.start, selectionEnd = lastSelection.end, options = {}) {
    const keepScroll = options.keepScroll !== false;
    const focusEditor = options.focusEditor !== false;
    const previousScrollTop = editor.scrollTop;
    let noteNumber = 1;
    editor.replaceChildren();
    for (const token of doc) {
      if (token.type === "text") {
        editor.appendChild(document.createTextNode(token.text));
      } else {
        const sup = document.createElement("sup");
        sup.className = "fn-ref";
        sup.dataset.noteId = token.id;
        sup.contentEditable = "false";
        sup.textContent = String(noteNumber);
        sup.title = token.text || "(empty footnote)";
        sup.setAttribute(
          "aria-label",
          `Footnote ${noteNumber}: ${token.text || "empty footnote"}`
        );
        editor.appendChild(sup);
        noteNumber++;
      }
    }
    if (keepScroll) {
      editor.scrollTop = previousScrollTop;
    }
    if (focusEditor && !editorForm.classList.contains("hidden")) {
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
    if (!rect || rect.width === 0 && rect.height === 0) {
      return;
    }
    const footerHeight = footer.classList.contains("hidden") ? 0 : footer.offsetHeight;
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
      selection: getSelectionOffsets()
    });
    if (historyStack.length > HISTORY_LIMIT) {
      historyStack.shift();
    }
    redoStack.length = 0;
  }
  function restoreSnapshot(snapshot) {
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
      selection: getSelectionOffsets()
    });
    restoreSnapshot(historyStack.pop());
    markDirty();
  }
  function redo() {
    if (redoStack.length === 0) {
      return;
    }
    historyStack.push({
      doc: cloneDoc(),
      nextNoteId,
      selection: getSelectionOffsets()
    });
    restoreSnapshot(redoStack.pop());
    markDirty();
  }
  function commitUnits(units, selectionStart, selectionEnd) {
    const converted = convertDelimitedNotes(units, [selectionStart, selectionEnd]);
    doc = unitsToDoc(converted.units);
    renderDocument(converted.positions[0], converted.positions[1]);
  }
  function replaceSelectionWithText(text) {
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
    markDirty();
  }
  function deleteRange(start, end) {
    if (start === end) {
      return;
    }
    const units = docToUnits();
    saveHistory();
    units.splice(start, end - start);
    commitUnits(units, start, start);
    markDirty();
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
  function selectedTextForClipboard(start, end) {
    return docToUnits().slice(start, end).map((unit) => unit.type === "char" ? unit.ch : `//${unit.text}//`).join("");
  }
  function deleteNoteById(id) {
    const units = docToUnits();
    const index = units.findIndex((unit) => unit.type === "note" && unit.id === id);
    if (index === -1) {
      return;
    }
    const selection = getSelectionOffsets();
    const mapAfterDelete = (pos) => pos <= index ? pos : pos - 1;
    saveHistory();
    units.splice(index, 1);
    doc = unitsToDoc(units);
    renderDocument(mapAfterDelete(selection.start), mapAfterDelete(selection.end));
    markDirty();
  }
  function updateFooterSoon() {
    cancelAnimationFrame(footerRaf);
    footerRaf = requestAnimationFrame(updateVisibleFootnotes);
  }
  function updateVisibleFootnotes() {
    if (editorForm.classList.contains("hidden")) {
      footer.classList.add("hidden");
      return;
    }
    const all = getFootnotesInOrder();
    if (all.length === 0) {
      footer.classList.add("hidden");
      editor.style.paddingBottom = "72px";
      visibleFootnotes.replaceChildren();
      return;
    }
    footer.classList.remove("hidden");
    const footerTop = footer.getBoundingClientRect().top || window.innerHeight;
    const metaById = new Map(all.map((item) => [item.id, item]));
    const visibleIds = [];
    const seen = /* @__PURE__ */ new Set();
    editor.querySelectorAll(".fn-ref").forEach((ref) => {
      const rect = ref.getBoundingClientRect();
      const id = ref.dataset.noteId;
      if (!id) {
        return;
      }
      const isVisible = rect.bottom > editor.getBoundingClientRect().top && rect.top < footerTop && rect.right > 0 && rect.left < window.innerWidth;
      if (isVisible && !seen.has(id)) {
        seen.add(id);
        visibleIds.push(id);
      }
    });
    renderFooter(visibleIds, metaById, all.length);
    syncEditorPaddingToFooter();
  }
  function syncEditorPaddingToFooter() {
    editor.style.paddingBottom = footer.classList.contains("hidden") ? "72px" : `${footer.offsetHeight + 34}px`;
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
  function appendFootnoteText(parent, text) {
    if (text) {
      parent.textContent = text;
      return;
    }
    const empty = document.createElement("span");
    empty.className = "empty-note";
    empty.textContent = "(empty footnote)";
    parent.appendChild(empty);
  }
  function renderFooter(visibleIds, metaById, totalCount) {
    visibleFootnotes.replaceChildren();
    footerTitle.textContent = visibleIds.length === 1 ? "1 footnote in view" : `${visibleIds.length} footnotes in view`;
    showAllButton.textContent = `show all footnotes (${totalCount})`;
    if (visibleIds.length === 0) {
      const message = document.createElement("p");
      message.className = "muted-message";
      message.textContent = "No footnote references are currently visible.";
      visibleFootnotes.appendChild(message);
      return;
    }
    for (const id of visibleIds) {
      const item = metaById.get(id);
      if (!item) {
        continue;
      }
      const row = document.createElement("div");
      row.className = "footnote-item";
      const number = document.createElement("div");
      number.className = "footnote-number";
      number.textContent = `${item.number}.`;
      const text = document.createElement("div");
      text.className = "footnote-text";
      appendFootnoteText(text, item.text);
      const deleteButton = document.createElement("button");
      deleteButton.type = "button";
      deleteButton.className = "icon-button danger";
      deleteButton.title = `Delete footnote ${item.number}`;
      deleteButton.setAttribute("aria-label", `Delete footnote ${item.number}`);
      deleteButton.innerHTML = trashIconSvg();
      deleteButton.addEventListener("click", () => deleteNoteById(id));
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
      const message = document.createElement("p");
      message.className = "muted-message";
      message.textContent = "This note has no footnotes yet.";
      allFootnotesList.appendChild(message);
      return;
    }
    for (const item of all) {
      const row = document.createElement("div");
      row.className = "modal-footnote-item";
      const jumpButton = document.createElement("button");
      jumpButton.type = "button";
      jumpButton.className = "icon-button";
      jumpButton.title = `Go to footnote ${item.number}`;
      jumpButton.setAttribute("aria-label", `Go to footnote ${item.number}`);
      jumpButton.innerHTML = arrowIconSvg();
      jumpButton.addEventListener("click", () => jumpToNote(item.id));
      const body = document.createElement("div");
      const heading = document.createElement("div");
      heading.className = "modal-footnote-heading";
      heading.textContent = `Footnote ${item.number}`;
      const text = document.createElement("div");
      text.className = "modal-footnote-text";
      appendFootnoteText(text, item.text);
      body.appendChild(heading);
      body.appendChild(text);
      row.appendChild(jumpButton);
      row.appendChild(body);
      allFootnotesList.appendChild(row);
    }
  }
  function findNoteOffsetById(id) {
    let offset = 0;
    for (const token of doc) {
      if (token.type === "text") {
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
  function jumpToNote(id) {
    closeAllFootnotesModal();
    const offset = findNoteOffsetById(id);
    const ref = Array.from(editor.querySelectorAll(".fn-ref")).find(
      (item) => item.dataset.noteId === id
    );
    if (offset !== null) {
      setSelectionOffsets(offset + 1, offset + 1);
    }
    if (ref) {
      ref.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
      ref.classList.add("flash");
      window.setTimeout(() => ref.classList.remove("flash"), 1500);
    }
    updateFooterSoon();
  }
  function showEditor(show) {
    editorToolbar.classList.toggle("hidden", !show);
    editorForm.classList.toggle("hidden", !show);
    placeholder.style.display = show ? "none" : "";
    if (!show) {
      footer.classList.add("hidden");
    } else {
      updateFooterSoon();
    }
    updateSaveIndicator();
    renderShareStatus();
  }
  function resetEditorState(tokens = []) {
    doc = cloneDoc(tokens);
    lastSelection = { start: 0, end: 0 };
    historyStack.length = 0;
    redoStack.length = 0;
    renderDocument(0, 0, { focusEditor: false });
  }
  function openNote(id) {
    if (dirty && !conflict) {
      autosaveNow();
    }
    const note = allNotes.find((n) => n.id === id);
    if (!note) {
      return;
    }
    activeNoteId = id;
    activeNoteVersion = noteVersion(note);
    noteTitle.value = note.title;
    resetEditorState(deserializeDoc(note.content, note.footnotes));
    dirty = false;
    conflict = false;
    lastSavedKey = noteRowKey(note);
    lastSentSaveKey = null;
    pendingAutosaveAfterFlight = false;
    showEditor(true);
    renderDocument(0, 0, { focusEditor: false });
    setEditing(false);
    renderShareStatus();
    renderList();
    setSidebarOpen(false);
  }
  function clearEditor() {
    window.clearTimeout(autosaveTimer);
    activeNoteId = null;
    activeNoteVersion = null;
    noteTitle.value = "";
    dirty = false;
    conflict = false;
    lastSavedKey = "";
    lastSentSaveKey = null;
    pendingAutosaveAfterFlight = false;
    setEditing(false);
    resetEditorState();
    showEditor(false);
    renderList();
  }
  function noteFootnoteText(note) {
    return parseFootnotes(note.footnotes).map((footnote) => footnote.text).join(" ");
  }
  function getNotePreview(note) {
    const text = `${note.content} ${noteFootnoteText(note)}`.trim();
    return text ? text.slice(0, 80) : "No content";
  }
  function getSearchQuery() {
    return searchInput.value.trim().toLowerCase();
  }
  function renderList() {
    const q = getSearchQuery();
    const filtered = q ? allNotes.filter((note) => {
      const haystack = `${note.title}
${note.content}
${noteFootnoteText(note)}`.toLowerCase();
      return haystack.includes(q);
    }) : allNotes;
    const sorted = [...filtered].sort((a, b) => b.updatedAt - a.updatedAt);
    notesList.replaceChildren();
    if (sorted.length === 0) {
      const empty = document.createElement("div");
      empty.id = "empty-list";
      empty.textContent = q ? "No notes match your search." : "No notes yet.";
      notesList.appendChild(empty);
      return;
    }
    for (const note of sorted) {
      const item = document.createElement("div");
      item.className = `note-item${note.id === activeNoteId ? " active" : ""}`;
      item.dataset.id = String(note.id);
      item.innerHTML = `
      <div class="note-item-title">${escapeHtml(note.title)}</div>
      <div class="note-item-preview">${escapeHtml(getNotePreview(note))}</div>
      <div class="note-item-date">${formatDate(note.updatedAt)}</div>
    `;
      item.addEventListener("click", () => openNote(note.id));
      notesList.appendChild(item);
    }
  }
  function upsertNote(note) {
    const idx = allNotes.findIndex((existing) => existing.id === note.id);
    if (idx === -1) {
      allNotes.push(note);
    } else {
      allNotes[idx] = note;
    }
  }
  function currentSavePayload() {
    const title = noteTitle.value.trim();
    const serialized = serializeDoc();
    const hasBody = serialized.content.trim().length > 0 || serialized.footnotes.some((footnote) => footnote.text.trim().length > 0);
    if (!title && activeNoteId === null && !hasBody) {
      return null;
    }
    return {
      title: title || UNTITLED_TITLE,
      content: serialized.content,
      footnotes: serialized.footnotesJson
    };
  }
  function savePayloadKey(payload) {
    return JSON.stringify(payload);
  }
  function noteRowKey(note) {
    return savePayloadKey({
      title: note.title,
      content: note.content,
      footnotes: note.footnotes ?? "[]"
    });
  }
  function noteVersion(note) {
    return note.version ?? 1;
  }
  function renderShareStatus() {
    if (activeNoteId === null || editorForm.classList.contains("hidden")) {
      collaborationStatus.textContent = "";
      btnShare.classList.add("hidden");
      return;
    }
    btnShare.classList.remove("hidden");
    const note = allNotes.find((n) => n.id === activeNoteId);
    if (note && note.publicToken) {
      collaborationStatus.textContent = "Public read-only link active";
      btnShare.textContent = "Sharing";
      btnShare.classList.add("active");
    } else {
      collaborationStatus.textContent = "Private";
      btnShare.textContent = "Share";
      btnShare.classList.remove("active");
    }
  }
  function shareUrlForToken(token) {
    return `${window.location.origin}/s/${token}`;
  }
  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  async function toggleShare() {
    if (activeNoteId === null) {
      return;
    }
    const note = allNotes.find((n) => n.id === activeNoteId);
    if (!note) {
      return;
    }
    try {
      if (note.publicToken) {
        const keepSharing = confirm(
          "This note has a public read-only link.\n\nOK = copy the link again\nCancel = make the note private"
        );
        if (keepSharing) {
          const copied2 = await copyToClipboard(shareUrlForToken(note.publicToken));
          setStatus(copied2 ? "Public link copied to clipboard." : shareUrlForToken(note.publicToken), "success");
        } else {
          await unshareNote(activeNoteId);
          note.publicToken = null;
          renderShareStatus();
          setStatus("Note is now private.", "success");
        }
        return;
      }
      const { publicToken } = await shareNote(activeNoteId);
      note.publicToken = publicToken;
      renderShareStatus();
      const copied = await copyToClipboard(shareUrlForToken(publicToken));
      setStatus(
        copied ? "Public read-only link copied to clipboard." : shareUrlForToken(publicToken),
        "success"
      );
    } catch (err) {
      setStatus(`Share failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    }
  }
  function setEditing(isEditing) {
    window.clearTimeout(editingIdleTimer);
    activeIsEditing = isEditing;
    if (isEditing) {
      editingIdleTimer = window.setTimeout(() => setEditing(false), EDITING_IDLE_MS);
    }
  }
  function noteIsEditable() {
    return !editorForm.classList.contains("hidden");
  }
  function markDirty() {
    if (!noteIsEditable()) {
      return;
    }
    dirty = true;
    setEditing(true);
    scheduleAutosave();
    updateSaveIndicator();
  }
  function scheduleAutosave(delay = AUTOSAVE_DELAY_MS) {
    window.clearTimeout(autosaveTimer);
    if (conflict) {
      updateSaveIndicator();
      return;
    }
    autosaveTimer = window.setTimeout(() => {
      autosaveNow();
    }, delay);
  }
  function enterConflict(message) {
    conflict = true;
    dirty = true;
    pendingAutosaveAfterFlight = false;
    setSaveInFlight(false);
    setStatus(message, "error");
    updateSaveIndicator();
  }
  async function autosaveNow() {
    window.clearTimeout(autosaveTimer);
    if (conflict) {
      updateSaveIndicator();
      return;
    }
    const payload = currentSavePayload();
    if (!payload) {
      dirty = false;
      lastSavedKey = "";
      updateSaveIndicator();
      return;
    }
    const key = savePayloadKey(payload);
    if (activeNoteId !== null && key === lastSavedKey && !dirty) {
      updateSaveIndicator();
      return;
    }
    if (saveInFlight) {
      pendingAutosaveAfterFlight = true;
      updateSaveIndicator();
      return;
    }
    setSaveInFlight(true);
    lastSentSaveKey = key;
    try {
      if (activeNoteId === null) {
        const note2 = await createNote(payload);
        connected = true;
        upsertNote(note2);
        activeNoteId = note2.id;
        activeNoteVersion = noteVersion(note2);
        noteTitle.value = note2.title;
        finishSuccessfulSave(note2);
        renderShareStatus();
        renderList();
        return;
      }
      if (activeNoteVersion === null) {
        enterConflict("Cannot autosave because the note version is unknown. Reload the note.");
        return;
      }
      const note = await updateNote(activeNoteId, payload, activeNoteVersion);
      connected = true;
      upsertNote(note);
      finishSuccessfulSave(note);
      renderList();
    } catch (err) {
      if (err instanceof ConflictError) {
        enterConflict(err.message);
        return;
      }
      if (err instanceof UnauthorizedError) {
        connected = false;
        setSaveInFlight(false);
        showSignin();
        return;
      }
      connected = navigator.onLine;
      setSaveInFlight(false);
      setStatus(`Autosave failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      updateSaveIndicator();
    }
  }
  function finishSuccessfulSave(note) {
    const savedKey = noteRowKey(note);
    activeNoteVersion = noteVersion(note);
    lastSavedKey = savedKey;
    setSaveInFlight(false);
    const currentPayload = currentSavePayload();
    const currentKey = currentPayload ? savePayloadKey(currentPayload) : "";
    dirty = currentKey !== savedKey;
    if (pendingAutosaveAfterFlight || dirty) {
      pendingAutosaveAfterFlight = false;
      scheduleAutosave();
    } else {
      lastSentSaveKey = null;
      updateSaveIndicator();
    }
  }
  function handleBeforeInput(event) {
    const type = event.inputType;
    if (type === "insertText" || type === "insertCompositionText") {
      event.preventDefault();
      replaceSelectionWithText(event.data || "");
      return;
    }
    if (type === "insertParagraph" || type === "insertLineBreak") {
      event.preventDefault();
      replaceSelectionWithText("\n");
      return;
    }
    if (type === "deleteContentBackward") {
      event.preventDefault();
      deleteBackward();
      return;
    }
    if (type === "deleteContentForward") {
      event.preventDefault();
      deleteForward();
      return;
    }
    if (type === "deleteByCut") {
      event.preventDefault();
      const selection = getSelectionOffsets();
      deleteRange(selection.start, selection.end);
      return;
    }
    if (type === "insertFromPaste") {
      event.preventDefault();
      replaceSelectionWithText(event.dataTransfer?.getData("text/plain") || "");
      return;
    }
    if (type === "historyUndo") {
      event.preventDefault();
      undo();
      return;
    }
    if (type === "historyRedo") {
      event.preventDefault();
      redo();
      return;
    }
    if (type && type.startsWith("format")) {
      event.preventDefault();
    }
  }
  function handlePaste(event) {
    event.preventDefault();
    replaceSelectionWithText(event.clipboardData?.getData("text/plain") || "");
  }
  function handleCopy(event) {
    const selection = getSelectionOffsets();
    if (selection.start === selection.end) {
      return;
    }
    event.preventDefault();
    event.clipboardData?.setData(
      "text/plain",
      selectedTextForClipboard(selection.start, selection.end)
    );
  }
  function handleCut(event) {
    const selection = getSelectionOffsets();
    if (selection.start === selection.end) {
      return;
    }
    event.preventDefault();
    event.clipboardData?.setData(
      "text/plain",
      selectedTextForClipboard(selection.start, selection.end)
    );
    deleteRange(selection.start, selection.end);
  }
  function handleKeyDown(event) {
    const isMod = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    if (isMod && key === "z" && !event.shiftKey) {
      event.preventDefault();
      undo();
      return;
    }
    if (isMod && (key === "y" || key === "z" && event.shiftKey)) {
      event.preventDefault();
      redo();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      replaceSelectionWithText("	");
      return;
    }
    if (isMod && ["b", "i", "u"].includes(key)) {
      event.preventDefault();
    }
  }
  btnNew.addEventListener("click", () => {
    if (dirty && !conflict) {
      autosaveNow();
    }
    activeNoteId = null;
    activeNoteVersion = null;
    noteTitle.value = "";
    nextNoteId = 1;
    dirty = false;
    conflict = false;
    lastSavedKey = "";
    lastSentSaveKey = null;
    pendingAutosaveAfterFlight = false;
    resetEditorState();
    showEditor(true);
    setEditing(false);
    renderShareStatus();
    setSidebarOpen(false);
    noteTitle.focus();
    renderList();
  });
  btnDelete.addEventListener("click", () => {
    if (activeNoteId === null) {
      return;
    }
    if (!confirm("Delete this note?")) {
      return;
    }
    const id = activeNoteId;
    void deleteNote(id).then(() => {
      allNotes = allNotes.filter((existing) => existing.id !== id);
      clearEditor();
      setStatus("Note deleted.", "success");
    }).catch((err) => {
      if (err instanceof UnauthorizedError) {
        showSignin();
        return;
      }
      setStatus(`Delete failed: ${err instanceof Error ? err.message : String(err)}`, "error");
    });
  });
  btnShare.addEventListener("click", () => {
    void toggleShare();
  });
  btnLogout.addEventListener("click", () => {
    void logout().finally(() => {
      window.location.reload();
    });
  });
  sidebarToggle.addEventListener("click", () => setSidebarOpen(!sidebarOpen));
  sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));
  searchInput.addEventListener("input", renderList);
  noteTitle.addEventListener("input", markDirty);
  noteTitle.addEventListener("focus", () => {
    if (activeNoteId !== null) {
      setEditing(true);
    }
  });
  noteTitle.addEventListener("blur", () => setEditing(false));
  editor.addEventListener("beforeinput", (event) => handleBeforeInput(event));
  editor.addEventListener("paste", handlePaste);
  editor.addEventListener("copy", handleCopy);
  editor.addEventListener("cut", handleCut);
  editor.addEventListener("keydown", handleKeyDown);
  editor.addEventListener("focus", () => {
    if (activeNoteId !== null) {
      setEditing(true);
    }
  });
  editor.addEventListener("blur", () => setEditing(false));
  editor.addEventListener("scroll", updateFooterSoon);
  showAllButton.addEventListener("click", openAllFootnotesModal);
  closeModalButton.addEventListener("click", closeAllFootnotesModal);
  modalBackdrop.addEventListener("click", (event) => {
    if (event.target === modalBackdrop) {
      closeAllFootnotesModal();
    }
  });
  document.addEventListener("selectionchange", () => {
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
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !modalBackdrop.hidden) {
      closeAllFootnotesModal();
      return;
    }
    if (event.key === "Escape" && sidebarOpen) {
      setSidebarOpen(false);
    }
  });
  window.addEventListener("resize", () => {
    updateFooterSoon();
    if (!isMobileSidebar()) {
      setSidebarOpen(false);
    }
  });
  window.addEventListener("beforeunload", () => {
    if (dirty && !conflict) {
      void autosaveNow();
    }
  });
  function showSignin() {
    connected = false;
    currentUser = null;
    signinScreen.classList.remove("hidden");
    document.body.classList.add("signed-out");
    updateSaveIndicator();
  }
  function renderUserBadge() {
    if (!currentUser) {
      userBadge.textContent = "";
      btnLogout.classList.add("hidden");
      return;
    }
    userBadge.textContent = currentUser.name || currentUser.login;
    btnLogout.classList.remove("hidden");
  }
  async function bootstrap() {
    showEditor(false);
    let user = null;
    try {
      user = await getCurrentUser();
    } catch (err) {
      setStatus(
        `Could not reach the server: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      );
      connected = false;
      updateSaveIndicator();
      return;
    }
    if (!user) {
      showSignin();
      return;
    }
    currentUser = user;
    connected = true;
    signinScreen.classList.add("hidden");
    document.body.classList.remove("signed-out");
    renderUserBadge();
    try {
      allNotes = await getNotes();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        showSignin();
        return;
      }
      setStatus(
        `Could not load notes: ${err instanceof Error ? err.message : String(err)}`,
        "error"
      );
    }
    renderList();
    updateSaveIndicator();
  }
  void bootstrap();
})();
