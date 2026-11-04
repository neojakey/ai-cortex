import React, { useState, useEffect, useRef } from 'react';
import {
  Sparkles,
  Paperclip,
  Trash2,
  Calendar,
  Tag,
  ArrowLeftRight,
  Check,
  Clock,
  Download,
  ExternalLink,
  Plus,
  HelpCircle,
  Eye,
  Pencil,
  Maximize2,
  Minimize2,
  Save,
  RefreshCw,
  Loader2,
  Camera,
  ChevronLeft,
  ChevronRight,
  CalendarDays,
  AlertCircle,
  Crop,
  ImagePlus,
  Folder
} from 'lucide-react';
import { renderNoteMarkdown, toggleTaskAtIndex, WIKILINK_PREFIX } from '../lib/renderMarkdown.js';
import { getDefaultThumbSize } from '../lib/prefs.js';
import { createSaveCoordinator } from '../lib/saveCoordinator.js';
import { draftStorage, shouldResumeDraft, shouldPersistEdits, purgeLegacyDrafts } from '../lib/draftStorage.js';
import CropModal from './CropModal.jsx';
import GooglePhotosModal from './GooglePhotosModal.jsx';
import { displayTitle, savedJournalTitle, journalTitleSave } from '../lib/noteTitle.js';
import { normalizeProjectName } from '../lib/projectLabels.js';

// Once per browser, before any note loads: drop drafts written before the note-switch fix.
purgeLegacyDrafts();

// The fields the editor saves, in one comparable shape (used to detect "nothing to save").
function editorFields({ note, title, content, status, dueDate, journalTitle }) {
  return { noteId: note ? note.id : null, title, content, status, dueDate: dueDate || null, journalTitle: journalTitle || '' };
}
function noteFields(n) {
  return {
    noteId: n.id,
    title: n.title || '',
    content: n.content || '',
    status: n.status || 'active',
    dueDate: n.dueDate ? n.dueDate.slice(0, 10) : null,
    journalTitle: savedJournalTitle(n)
  };
}

// localStorage can throw (private mode, blocked site data); never let that break the app.
// Photo types the server can crop (see CROPPABLE_TYPES in core/services/photoCrop.js).
const CROPPABLE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const viewModeStorage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* ignore */ }
  }
};

// Crop / remove buttons shown on a photo or attachment card on hover. They sit inside
// a link to the file, so a click must not also open it.
function AttachmentActions({ onCrop, onRemove, busy }) {
  const act = (fn) => (e) => { e.preventDefault(); e.stopPropagation(); if (!busy) fn(); };
  return (
    <div className="photo-actions">
      {onCrop && (
        <button type="button" className="photo-action-btn crop-btn" title="Crop to a square" aria-label="Crop to a square" disabled={busy} onClick={act(onCrop)}>
          <Crop size={14} />
        </button>
      )}
      {onRemove && (
        <button type="button" className="photo-action-btn remove-btn" title="Remove from note" aria-label="Remove from note" disabled={busy} onClick={act(onRemove)}>
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}

function AttachmentThumb({ att, onCrop, onRemove, busy }) {
  // 0 = resized preview from the server, 1 = the original file, 2 = icon only
  const [stage, setStage] = useState(0);
  const isImage = (att.mimeType || '').startsWith('image/');
  const isPdf = att.mimeType === 'application/pdf';
  const thumb = `/api/attachments/${att.id}/thumb`;
  const src = stage === 0 && (isImage || isPdf) ? thumb : stage === 1 && isImage ? att.url : null;
  return (
    <a className="attachment-card" href={att.url} target="_blank" rel="noreferrer" title={att.filename}>
      <div className="attachment-thumb">
        <AttachmentActions onCrop={onCrop} onRemove={onRemove} busy={busy} />
        {src ? (
          <img key={src} src={src} alt={att.filename} loading="lazy" onError={() => setStage((s) => s + 1)} />
        ) : (
          <Paperclip size={28} />
        )}
      </div>
      <div className="attachment-name">{att.filename}</div>
      <div className="attachment-meta">{Math.round(att.fileSize / 1024)} KB</div>
    </a>
  );
}

export default function NoteEditor({
  note,
  allNotes,
  projects = [],
  onUpdateNote,
  onRefreshNote,
  onDeleteNote,
  onSelectNote,
  onOpenJournal
}) {
  // Hooks MUST be called unconditionally at the top level
  const [title, setTitle] = useState(note?.title || '');
  const [content, setContent] = useState(note?.content || '');
  const [status, setStatus] = useState(note?.status || 'active');
  const [dueDate, setDueDate] = useState(note?.dueDate ? note.dueDate.slice(0, 10) : '');
  // A daily note's title ("Journal: <this> - <date>"); saved as the journal_title property.
  const [journalTitle, setJournalTitle] = useState(savedJournalTitle(note));
  // Which note the fields above were loaded from. Lags `note` by one render on a switch;
  // nothing may be saved until they match (see shouldPersistEdits).
  const [loadedNoteId, setLoadedNoteId] = useState(null);
  const [copiedContext, setCopiedContext] = useState(false);
  // Coordinator state: { status: 'idle' | 'saving' | 'error' | 'conflict', conflict }.
  // The displayed `saveStatus` (below) adds 'saved' / 'unsaved' on top of it.
  const [saveState, setSaveState] = useState({ status: 'idle', conflict: null });
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const [copiedMine, setCopiedMine] = useState(false);
  // 'idle' | 'loading' | 'updated' (server had newer content) | 'current' (already up to date) | 'error'
  const [refreshState, setRefreshState] = useState('idle');
  const refreshTimerRef = useRef(null);
  const saveTimerRef = useRef(null);
  const pendingFlushRef = useRef(null); // fields still waiting on the 600ms debounce, if any
  const latestRef = useRef({});
  latestRef.current = { note, loadedNoteId, title, content, status, dueDate, journalTitle };
  const onUpdateNoteRef = useRef(onUpdateNote);
  onUpdateNoteRef.current = onUpdateNote;

  // Serializes saves and sends the note's revision with each one, so an edit made
  // elsewhere (e.g. by an AI over MCP) is reported as a conflict, never overwritten.
  const saveRef = useRef(null);
  if (!saveRef.current) {
    saveRef.current = createSaveCoordinator({
      getFields: () => editorFields(latestRef.current),
      send: (fields, expectedRevision) => {
        const { noteId, journalTitle: name, ...payload } = fields;
        return onUpdateNoteRef.current(noteId, { ...payload, ...journalTitleSave(payload.title, name), expectedRevision });
      },
      onChange: setSaveState,
      onSaved: (saved) => {
        setLastSavedAt(new Date());
        draftStorage.clear(saved.id); // now safely on the server; no local draft needed
      }
    });
  }
  const [isUploading, setIsUploading] = useState(false);
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [isMovingFolder, setIsMovingFolder] = useState(false);
  const [cropTarget, setCropTarget] = useState(null); // the attachment open in the crop window
  const [removingId, setRemovingId] = useState(null); // the attachment being removed, if any
  const [googlePhotosFor, setGooglePhotosFor] = useState(null); // note id the Google Photos window adds to
  const [viewMode, setViewMode] = useState(() => viewModeStorage.get('ai_cortex_view_mode') || 'read');
  const [thumbSize, setThumbSize] = useState(getDefaultThumbSize);
  const [fullWidth, setFullWidth] = useState(() => viewModeStorage.get('ai_cortex_full_width') === 'true');

  // Wikilink autocomplete state
  const [showWikilinks, setShowWikilinks] = useState(false);
  const [wikilinkSearch, setWikilinkSearch] = useState('');
  const [wikilinkCursorPos, setWikilinkCursorPos] = useState(null);
  const textareaRef = useRef(null);
  const fileInputRef = useRef(null);
  const photoInputRef = useRef(null);
  const isDailyNote = /^Daily: \d{4}-\d{2}-\d{2}$/.test(note?.title || '');
  const [adjacent, setAdjacent] = useState(null); // nearest daily notes either side, for prev/next

  useEffect(() => {
    if (!isDailyNote) { setAdjacent(null); return undefined; }
    let cancelled = false;
    fetch(`/api/journal/adjacent?date=${note.title.slice('Daily: '.length)}`)
      .then((r) => r.json())
      .then((d) => { if (!cancelled) setAdjacent(d); })
      .catch(() => { if (!cancelled) setAdjacent(null); });
    return () => { cancelled = true; };
  }, [note?.id, isDailyNote]);

  // Sync state when active note changes. A draft left over from a previous session
  // (tab closed or reloaded before the 600ms autosave fired) is resumed here if it's
  // still based on the note's current revision; otherwise it's stale (the note moved
  // on without it) and is dropped in favor of the server's own version.
  useEffect(() => {
    if (!note) return;
    const draft = draftStorage.load(note.id);
    const resumeDraft = shouldResumeDraft(draft, note);
    if (draft && !resumeDraft) draftStorage.clear(note.id);

    setTitle((resumeDraft ? draft.title : note.title) || '');
    setContent((resumeDraft ? draft.content : note.content) || '');
    setStatus((resumeDraft ? draft.status : note.status) || 'active');
    setDueDate((resumeDraft ? draft.dueDate : (note.dueDate ? note.dueDate.slice(0, 10) : '')) || '');
    // Drafts from before the journal title existed have no journalTitle: keep the saved one.
    setJournalTitle(resumeDraft && typeof draft.journalTitle === 'string' ? draft.journalTitle : savedJournalTitle(note));
    setLoadedNoteId(note.id);
    // The coordinator's baseline is always the server's own revision: if a draft was
    // resumed, it now looks "dirty" relative to that baseline, so the normal debounced
    // autosave (and the existing conflict UI, unchanged) picks it up like any other edit.
    saveRef.current.reset(note.revision, noteFields(note));
    setLastSavedAt(null);
    setRefreshState('idle');
    setShowWikilinks(false);
    setThumbSize(getDefaultThumbSize());
    setCropTarget(null);
    setIsCreatingFolder(false);
    setNewFolderName('');
    setIsMovingFolder(false);
  }, [note?.id]);

  const isDirty = !!note && (
    title !== note.title ||
    content !== note.content ||
    status !== note.status ||
    dueDate !== (note.dueDate ? note.dueDate.slice(0, 10) : '') ||
    journalTitle !== savedJournalTitle(note)
  );

  // 'saved' | 'unsaved' (edited, debounce pending) | 'saving' | 'error' | 'conflict'
  const saveStatus = saveState.status === 'idle' ? (isDirty ? 'unsaved' : 'saved') : saveState.status;

  // Persist the current fields immediately (used by auto-save, the Save button, and Ctrl/Cmd+S)
  const saveNow = () => {
    const { note: current, loadedNoteId: loaded } = latestRef.current;
    if (!current || loaded !== current.id) return Promise.resolve(); // mid-switch: fields aren't this note's
    clearTimeout(saveTimerRef.current);
    pendingFlushRef.current = null; // this save makes the debounced flush redundant
    return saveRef.current.save();
  };

  const copyMyText = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopiedMine(true);
      setTimeout(() => setCopiedMine(false), 2000);
    } catch (err) {
      console.error('Could not copy to clipboard:', err);
    }
  };

  // Reload the note from the server, replacing what's in the editor (e.g. after an AI edited it)
  const refreshNow = async ({ skipConfirm = false } = {}) => {
    if (!note || refreshState === 'loading') return;
    if (!skipConfirm && isDirty && !window.confirm('You have unsaved changes in this note. Reload from the server and discard them?')) {
      return;
    }
    clearTimeout(saveTimerRef.current);
    clearTimeout(refreshTimerRef.current);
    setRefreshState('loading');
    try {
      const fresh = await onRefreshNote(note.id);
      const changed =
        fresh.title !== title ||
        fresh.content !== content ||
        fresh.status !== status ||
        (fresh.dueDate ? fresh.dueDate.slice(0, 10) : '') !== dueDate ||
        savedJournalTitle(fresh) !== journalTitle;
      setTitle(fresh.title || '');
      setContent(fresh.content || '');
      setStatus(fresh.status || 'active');
      setDueDate(fresh.dueDate ? fresh.dueDate.slice(0, 10) : '');
      setJournalTitle(savedJournalTitle(fresh));
      saveRef.current.reset(fresh.revision, noteFields(fresh));
      setRefreshState(changed ? 'updated' : 'current');
    } catch (err) {
      setRefreshState('error');
    }
    refreshTimerRef.current = setTimeout(() => setRefreshState('idle'), 2500);
  };

  useEffect(() => () => clearTimeout(refreshTimerRef.current), []);

  // Debounced auto-save. Paused while a conflict is unresolved (the banner handles it).
  // The draft is written synchronously (not debounced) so a tab closed moments after a
  // keystroke still has it; pendingFlushRef tracks the same fields so a *same-session*
  // note switch (handled by the next effect) can flush them over the network instead of
  // just losing them when this effect's cleanup cancels the timer.
  useEffect(() => {
    if (!shouldPersistEdits({ noteId: note?.id, loadedNoteId, isDirty, conflict: saveState.conflict })) {
      pendingFlushRef.current = null;
      return;
    }
    const pending = { noteId: note.id, revision: note.revision, title, content, status, dueDate, journalTitle };
    pendingFlushRef.current = pending;
    draftStorage.save(note.id, { baseRevision: note.revision, title, content, status, dueDate, journalTitle });

    saveTimerRef.current = setTimeout(() => {
      if (pendingFlushRef.current === pending) pendingFlushRef.current = null;
      saveNow();
    }, 600);
    return () => clearTimeout(saveTimerRef.current);
  }, [title, content, status, dueDate, journalTitle, note, loadedNoteId, saveState.conflict]);

  // Flushes a still-pending debounce over the network when leaving this note (switch or
  // unmount) within the 600ms window, so a fast edit-then-navigate is never silently
  // discarded. Keyed only on note?.id, unlike the effect above, so this cleanup fires
  // once per actual switch/unmount rather than on every keystroke.
  useEffect(() => {
    return () => {
      const pending = pendingFlushRef.current;
      if (pending && pending.noteId === note?.id) {
        pendingFlushRef.current = null;
        // Best-effort: if this fails (e.g. a genuine conflict), the draft already
        // written to localStorage above is the fallback, checked when the note reopens.
        onUpdateNoteRef.current(pending.noteId, {
          title: pending.title,
          content: pending.content,
          status: pending.status,
          dueDate: pending.dueDate || null,
          ...journalTitleSave(pending.title, pending.journalTitle),
          expectedRevision: pending.revision
        }).catch(() => {});
      }
    };
  }, [note?.id]);

  // Copy AI context bundle for Claude / Gemini web apps
  const copyAiContext = () => {
    const backlinksText = note && note.backlinks && note.backlinks.length
      ? note.backlinks.map((b) => `- [[${b.title}]]`).join('\n')
      : 'None';

    const tagsText = note && note.tags && note.tags.length
      ? note.tags.map((t) => `#${t}`).join(', ')
      : 'None';

    const promptBundle = `# Note: ${title}
Status: ${status} | Due Date: ${dueDate || 'None'}
Hashtags: ${tagsText}

## Content
${content}

---
## Linked Backlinks in AI-Cortex
${backlinksText}

---
[AI-Cortex Context Bundle: You can answer questions, summarize, or propose edits to this note]
`;

    navigator.clipboard.writeText(promptBundle);
    setCopiedContext(true);
    setTimeout(() => setCopiedContext(false), 2500);
  };

  // Cmd/Ctrl + Shift + C -> copy AI context bundle
  useEffect(() => {
    if (!note) return;
    const handleKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        copyAiContext();
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        saveNow();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [note, title, status, dueDate, content]);

  // Now conditional render can safely happen after all hooks
  if (!note) {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
        Select a note or create a new one to begin.
      </div>
    );
  }

  // Handle textarea typing for wikilink detection
  const handleContentChange = (e) => {
    const val = e.target.value;
    const pos = e.target.selectionStart;
    setContent(val);

    // Look for [[ preceding cursor
    const textBeforeCursor = val.slice(0, pos);
    const lastOpen = textBeforeCursor.lastIndexOf('[[');
    const lastClose = textBeforeCursor.lastIndexOf(']]');

    if (lastOpen !== -1 && lastOpen > lastClose) {
      const query = textBeforeCursor.slice(lastOpen + 2);
      if (!query.includes('\n') && query.length < 30) {
        setWikilinkSearch(query.toLowerCase());
        setWikilinkCursorPos(lastOpen);
        setShowWikilinks(true);
        return;
      }
    }
    setShowWikilinks(false);
  };

  // Insert chosen wikilink
  const insertWikilink = (targetTitle) => {
    if (wikilinkCursorPos === null) return;
    const before = content.slice(0, wikilinkCursorPos);
    const pos = textareaRef.current ? textareaRef.current.selectionStart : content.length;
    const after = content.slice(pos);
    const newContent = `${before}[[${targetTitle}]]${after}`;
    setContent(newContent);
    setShowWikilinks(false);

    // Trigger update
    onUpdateNote(note.id, { content: newContent, expectedRevision: note.revision });
  };

  // Upload one or more files in order, then add all their links to the note in one save.
  // With embed: false the files are only attached (shown as the cover / thumbnails), and the
  // note text is left untouched.
  const uploadFiles = async (files, { embed = true } = {}) => {
    if (!files.length) return;
    setIsUploading(true);
    let links = '';
    let uploaded = 0;
    const failed = [];
    try {
      for (const file of files) {
        try {
          const formData = new FormData();
          formData.append('file', file);
          formData.append('noteId', note.id);
          const res = await fetch('/api/attachments', { method: 'POST', body: formData });
          if (!res.ok) throw new Error('Upload failed');
          const { attachment } = await res.json();
          uploaded += 1;
          if (embed) links += file.type.startsWith('image/')
            ? `\n\n![${attachment.filename}](${attachment.url})\n`
            : `\n\n[📎 ${attachment.filename}](${attachment.url})\n`;
        } catch {
          failed.push(file.name);
        }
      }
      if (links) {
        const updatedContent = content + links;
        setContent(updatedContent);
        await onUpdateNote(note.id, { content: updatedContent, expectedRevision: note.revision });
      } else if (uploaded) {
        await onRefreshNote(note.id);
      }
      if (failed.length) alert(`Could not attach: ${failed.join(', ')}`);
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const imageAttachments = (note?.attachments || []).filter((a) => (a.mimeType || '').startsWith('image/'));
  // On a daily note the photos live in a side panel, so the same images are left out of the
  // rendered text and out of the attachment grid (the stored markdown is untouched).
  const readContent = isDailyNote
    ? imageAttachments
        .reduce((text, a) => text.split(`![Photo](${a.url})`).join(''), content)
        .replace(/\n{3,}/g, '\n\n')
    : content;
  const gridAttachments = isDailyNote
    ? (note?.attachments || []).filter((a) => !(a.mimeType || '').startsWith('image/'))
    : (note?.attachments || []);

  const handleFileUpload = (e) => uploadFiles(Array.from(e.target.files || []));

  const hasFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
  const handleDragOver = (e) => { if (hasFiles(e)) e.preventDefault(); };
  const handleDrop = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (!isUploading) uploadFiles(Array.from(e.dataTransfer.files));
  };

  // A photo added from a Google Photos share link (GooglePhotosModal) is only attached,
  // never written into the text: refresh the attachments if that note is still open.
  // The note's text and revision don't change, so unsaved typing is unaffected.
  const handleGooglePhotoAdded = async (noteId) => {
    if (latestRef.current.note?.id !== noteId || latestRef.current.loadedNoteId !== noteId) return;
    try {
      await onRefreshNote(noteId);
    } catch {
      /* the photo is saved; it shows up on the next reload */
    }
  };

  // Move note to another folder (or clear folder with null)
  // Saved first and revision-checked, like a crop or remove.
  const moveFolder = async (targetProjectName) => {
    if (!note || isMovingFolder) return;
    const noteId = note.id;
    setIsMovingFolder(true);
    try {
      const expectedRevision = await saveBeforeServerEdit('note could not be moved');
      const res = await fetch(`/api/notes/${noteId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: targetProjectName || null,
          expectedRevision
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.code === 'REVISION_CONFLICT'
          ? conflictMessage
          : data.error || `Could not move note (${res.status})`);
      }
      setIsCreatingFolder(false);
      setNewFolderName('');
      if (latestRef.current.note?.id === noteId && latestRef.current.loadedNoteId === noteId) {
        await refreshNow({ skipConfirm: true });
      }
    } catch (err) {
      alert(err.message);
    } finally {
      setIsMovingFolder(false);
    }
  };

  const submitNewFolder = async (e) => {
    if (e) e.preventDefault();
    const trimmed = newFolderName.trim().slice(0, 255);
    if (!trimmed) {
      setIsCreatingFolder(false);
      return;
    }
    // Same folder if the names match ignoring case, spaces and punctuation ("ai cortex" is "AI-Cortex").
    const typed = normalizeProjectName(trimmed);
    const existing = typed ? projects.find((p) => normalizeProjectName(p.name) === typed) : null;
    if (existing) {
      await moveFolder(existing.name);
      return;
    }
    if (window.confirm(`Create new folder "${trimmed}" and move note here? Folders cannot be renamed or deleted once created.`)) {
      await moveFolder(trimmed);
    }
  };

  const cancelNewFolder = () => {
    setIsCreatingFolder(false);
    setNewFolderName('');
  };

  const trimmedNewName = newFolderName.trim().slice(0, 255);
  const normalizedTyped = normalizeProjectName(trimmedNewName);
  const matchingProjects = normalizedTyped
    ? projects.filter((p) => {
        const normP = normalizeProjectName(p.name);
        return normP.includes(normalizedTyped) || (normalizedTyped.length >= 3 && normalizedTyped.includes(normP));
      })
    : [];

  // Save a square crop of a photo (CropModal picks it, core/services/photoCrop.js does it).
  // Unsaved typing is saved first, so the server repoints the note's text on exactly what's
  // on screen, and the note's revision is sent so a change made elsewhere meanwhile is a
  // conflict rather than being overwritten. Throws to keep the window open with the error.
  // Before the server edits this note's text (crop, remove): save what's typed and wait for
  // it, then return the revision the server's copy is at. Throws if it couldn't be saved.
  const saveBeforeServerEdit = async (what) => {
    await saveNow();
    for (let i = 0; i < 100 && saveRef.current.state.status === 'saving'; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (saveRef.current.state.status !== 'idle') {
      throw new Error(`Your note couldn't be saved, so the ${what}. Fix that first, then try again.`);
    }
    return saveRef.current.baseRevision;
  };
  const conflictMessage = 'This note changed somewhere else. Reload the note and try again.';

  const saveCrop = async (square) => {
    const noteId = note.id;
    const attachmentId = cropTarget.id;
    const expectedRevision = await saveBeforeServerEdit("photo wasn't cropped");

    const res = await fetch(`/api/attachments/${attachmentId}/crop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...square, expectedRevision })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.code === 'REVISION_CONFLICT'
        ? conflictMessage
        : data.error || `Could not crop the photo (${res.status})`);
    }

    setCropTarget(null);
    if (latestRef.current.note?.id === noteId && latestRef.current.loadedNoteId === noteId) {
      await refreshNow({ skipConfirm: true });
    }
  };

  // Remove an attachment for good (core/services/attachmentRemoval.js), including its links
  // in the text. Saved first and revision-checked, like a crop.
  const removeAttachment = async (att) => {
    if (removingId) return;
    if (!window.confirm(`Remove "${att.filename}" from this note? This can't be undone.`)) return;
    const noteId = note.id;
    setRemovingId(att.id);
    try {
      const expectedRevision = await saveBeforeServerEdit('attachment was not removed');
      const res = await fetch(`/api/attachments/${att.id}/remove`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.code === 'REVISION_CONFLICT'
          ? conflictMessage
          : data.error || `Could not remove the attachment (${res.status})`);
      }
      if (latestRef.current.note?.id === noteId && latestRef.current.loadedNoteId === noteId) {
        await refreshNow({ skipConfirm: true });
      }
    } catch (err) {
      alert(err.message);
    } finally {
      setRemovingId(null);
    }
  };

  const changeViewMode = (mode) => {
    setViewMode(mode);
    viewModeStorage.set('ai_cortex_view_mode', mode);
  };

  const toggleFullWidth = () => {
    const next = !fullWidth;
    setFullWidth(next);
    viewModeStorage.set('ai_cortex_full_width', String(next));
  };

  // Intercept clicks on rendered [[wikilinks]] to navigate within the app,
  // handle task checkbox toggles in Read mode,
  // and handle copy-to-clipboard buttons inside rendered code blocks;
  // real links (attachments, external URLs) fall through to default <a> behavior.
  const handleRenderedClick = (e) => {
    const checkbox = e.target.closest('input[type="checkbox"][data-task-index]');
    if (checkbox) {
      const idx = Number(checkbox.getAttribute('data-task-index'));
      const nextContent = toggleTaskAtIndex(content, idx, checkbox.checked);
      if (nextContent !== content) {
        setContent(nextContent);
      }
      return;
    }

    const copyBtn = e.target.closest('.code-copy-btn');
    if (copyBtn) {
      e.preventDefault();
      const pre = copyBtn.closest('pre');
      const codeEl = pre?.querySelector('code') || pre;
      const rawText = (codeEl?.textContent || '').replace(/\n$/, '');
      const fallbackCopy = () => {
        try {
          const ta = document.createElement('textarea');
          ta.value = rawText;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          ta.style.pointerEvents = 'none';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          document.body.removeChild(ta);
        } catch (err) {
          console.error('Could not copy code block to clipboard:', err);
        }
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(rawText).catch(fallbackCopy);
      } else {
        fallbackCopy();
      }
      copyBtn.classList.add('is-copied');
      copyBtn.setAttribute('title', 'Copied!');
      copyBtn.setAttribute('aria-label', 'Copied!');
      clearTimeout(copyBtn._copyTimer);
      copyBtn._copyTimer = setTimeout(() => {
        copyBtn.classList.remove('is-copied');
        copyBtn.setAttribute('title', 'Copy to clipboard');
        copyBtn.setAttribute('aria-label', 'Copy to clipboard');
      }, 2000);
      return;
    }

    const anchor = e.target.closest('a[href]');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (!href.startsWith(WIKILINK_PREFIX)) return;

    e.preventDefault();
    const targetTitle = decodeURIComponent(href.slice(WIKILINK_PREFIX.length)).trim().toLowerCase();
    const target = allNotes.find((n) => n.title.trim().toLowerCase() === targetTitle);
    if (target) onSelectNote(target.id);
  };

  const filteredWikilinks = allNotes
    .filter((n) => n.id !== note.id && n.title.toLowerCase().includes(wikilinkSearch))
    .slice(0, 6);

  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
  const readingTime = Math.max(1, Math.ceil(wordCount / 200));

  // Quick markdown insertion helper
  const insertMarkdown = (prefix, suffix = '') => {
    if (!textareaRef.current) return;
    const textarea = textareaRef.current;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selected = content.substring(start, end);
    const replacement = `${prefix}${selected || 'text'}${suffix}`;
    const newContent = content.substring(0, start) + replacement + content.substring(end);
    setContent(newContent);
    onUpdateNote(note.id, { content: newContent, expectedRevision: note.revision });
    setTimeout(() => {
      textarea.focus();
      textarea.setSelectionRange(start + prefix.length, start + prefix.length + (selected || 'text').length);
    }, 10);
  };

  // Toggle or insert a markdown task checkbox on the current line in Edit mode
  const toggleOrInsertTask = () => {
    if (!textareaRef.current) return;
    const textarea = textareaRef.current;
    const pos = textarea.selectionStart;
    const lineStart = content.lastIndexOf('\n', pos - 1) + 1;
    const lineEndIdx = content.indexOf('\n', pos);
    const lineEnd = lineEndIdx === -1 ? content.length : lineEndIdx;
    const line = content.slice(lineStart, lineEnd);

    const taskMatch = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s*)(.*)$/);
    let nextLine;
    let cursorDelta = 0;
    if (taskMatch) {
      const nextMark = taskMatch[2].toLowerCase() === 'x' ? ' ' : 'x';
      nextLine = `${taskMatch[1]}${nextMark}${taskMatch[3]}${taskMatch[4]}`;
    } else {
      const bulletMatch = line.match(/^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/);
      if (bulletMatch) {
        nextLine = `${bulletMatch[1]}[ ] ${bulletMatch[2]}`;
        cursorDelta = 4;
      } else {
        nextLine = `- [ ] ${line}`;
        cursorDelta = 6;
      }
    }

    const newContent = content.slice(0, lineStart) + nextLine + content.slice(lineEnd);
    setContent(newContent);
    setTimeout(() => {
      textarea.focus();
      const nextPos = Math.min(lineStart + nextLine.length, pos + cursorDelta);
      textarea.setSelectionRange(nextPos, nextPos);
    }, 10);
  };

  // In Edit mode, clicking directly on a `[ ]` or `[x]` checkbox token toggles it in place
  const handleTextareaClick = (e) => {
    const textarea = e.currentTarget;
    if (textarea.selectionStart !== textarea.selectionEnd) return;
    const pos = textarea.selectionStart;
    const lineStart = content.lastIndexOf('\n', pos - 1) + 1;
    const lineEndIdx = content.indexOf('\n', pos);
    const lineEnd = lineEndIdx === -1 ? content.length : lineEndIdx;
    const line = content.slice(lineStart, lineEnd);

    const match = line.match(/^((?:>\s*)*\s*(?:[-*+]|\d+[.)])\s+)(\[([ xX])\])/);
    if (!match) return;
    const bracketStart = lineStart + match[1].length;
    const bracketEnd = bracketStart + match[2].length;
    if (pos >= bracketStart && pos <= bracketEnd) {
      const nextMark = match[3].toLowerCase() === 'x' ? ' ' : 'x';
      const newLine = `${match[1]}[${nextMark}]${line.slice(match[0].length)}`;
      const newContent = content.slice(0, lineStart) + newLine + content.slice(lineEnd);
      setContent(newContent);
      setTimeout(() => {
        textarea.setSelectionRange(pos, pos);
      }, 0);
    }
  };

  const noteBody = (
    <>
        {/* Notion-style Properties Bar */}
        <div className="properties-bar">
          <div className="prop-field">
            <span style={{ fontSize: 12 }}>Status:</span>
            <select 
              className="prop-select" 
              value={status} 
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
            </select>
          </div>

          <div className="prop-field">
            <Calendar size={13} />
            <span style={{ fontSize: 12 }}>Due Date:</span>
            <input 
              type="date" 
              className="prop-input" 
              value={dueDate} 
              onChange={(e) => setDueDate(e.target.value)}
            />
          </div>

          {!isDailyNote && (
            <div className="prop-field folder-prop-field">
              <Folder size={13} />
              <span style={{ fontSize: 12 }}>Folder:</span>
              {isCreatingFolder ? (
                <div className="folder-create-container">
                  <input
                    type="text"
                    className="prop-input folder-create-input"
                    placeholder="Folder name..."
                    maxLength={255}
                    autoFocus
                    value={newFolderName}
                    onChange={(e) => setNewFolderName(e.target.value.slice(0, 255))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') submitNewFolder(e);
                      if (e.key === 'Escape') cancelNewFolder();
                    }}
                    disabled={isMovingFolder}
                  />
                  <button
                    type="button"
                    className="folder-confirm-btn"
                    onClick={submitNewFolder}
                    disabled={isMovingFolder || !newFolderName.trim()}
                    title="Confirm folder"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    className="folder-cancel-btn"
                    onClick={cancelNewFolder}
                    disabled={isMovingFolder}
                    title="Cancel"
                  >
                    Cancel
                  </button>
                  {matchingProjects.length > 0 && (
                    <div className="folder-suggestions-popover">
                      <span className="folder-suggestions-label">Existing folders:</span>
                      <div className="folder-suggestions-list">
                        {matchingProjects.slice(0, 5).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className="folder-suggestion-chip"
                            onClick={() => moveFolder(p.name)}
                            disabled={isMovingFolder}
                          >
                            {p.name}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <select
                  className="prop-select folder-select"
                  value={note?.project?.name || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === '__NEW_FOLDER__') {
                      setIsCreatingFolder(true);
                      setNewFolderName('');
                    } else {
                      moveFolder(val || null);
                    }
                  }}
                  disabled={isMovingFolder}
                >
                  <option value="">No folder</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.name}>{p.name}</option>
                  ))}
                  <option value="__NEW_FOLDER__">+ New folder...</option>
                </select>
              )}
            </div>
          )}

          {note.tags && note.tags.length > 0 && (
            <div className="prop-field" style={{ marginLeft: 'auto' }}>
              <Tag size={13} />
              <div style={{ display: 'flex', gap: 4 }}>
                {note.tags.map((t) => (
                  <span key={t} className="badge-tag">#{t}</span>
                ))}
              </div>
            </div>
          )}
        </div>

        {viewMode === 'edit' ? (
          <>
            {/* Editorial Quick-Format Ribbon */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '2px 0 6px', borderBottom: '1px solid var(--border-dim)' }}>
              <button type="button" className="footer-btn" style={{ padding: '3px 8px', fontSize: 12, fontWeight: 700 }} onClick={() => insertMarkdown('**', '**')} title="Bold">
                B
              </button>
              <button type="button" className="footer-btn" style={{ padding: '3px 8px', fontSize: 12, fontStyle: 'italic' }} onClick={() => insertMarkdown('*', '*')} title="Italic">
                I
              </button>
              <button type="button" className="footer-btn" style={{ padding: '3px 8px', fontSize: 11, fontWeight: 600 }} onClick={() => insertMarkdown('# ')} title="Heading 1">
                H1
              </button>
              <button type="button" className="footer-btn" style={{ padding: '3px 8px', fontSize: 11, fontWeight: 600 }} onClick={() => insertMarkdown('## ')} title="Heading 2">
                H2
              </button>
              <button type="button" className="footer-btn" style={{ padding: '3px 8px', fontSize: 11, fontFamily: 'var(--font-mono)' }} onClick={toggleOrInsertTask} title="Insert or Toggle Checkbox Task">
                [ ] Task
              </button>
              <button type="button" className="footer-btn" style={{ padding: '3px 8px', fontSize: 12 }} onClick={() => insertMarkdown('> ')} title="Callout Quote">
                “ Quote
              </button>
              <button type="button" className="footer-btn" style={{ padding: '3px 8px', fontSize: 11, fontFamily: 'var(--font-mono)' }} onClick={() => insertMarkdown('`', '`')} title="Code">
                &lt;/&gt;
              </button>
              <button type="button" className="footer-btn" style={{ padding: '3px 8px', fontSize: 11, color: 'var(--accent-primary)', fontWeight: 600 }} onClick={() => insertMarkdown('[[', ']]')} title="Wikilink">
                ⇄ [[Link]]
              </button>
            </div>

            {/* Note Textarea with Wikilink Autocomplete */}
            <div style={{ position: 'relative' }}>
              <textarea
                ref={textareaRef}
                className="note-textarea mode-edit"
                placeholder="Write your thoughts in Markdown... Type [[ to link notes, or #tags to categorize..."
                value={content}
                onChange={handleContentChange}
                onClick={handleTextareaClick}
              />

              {/* Floating Wikilink Popup */}
              {showWikilinks && (
                <div className="wikilink-popup" style={{ top: 40, left: 20 }}>
                  <div style={{ padding: '6px 10px', fontSize: 11, color: 'var(--text-muted)', borderBottom: '1px solid var(--border-dim)' }}>
                    Link to existing note:
                  </div>
                  {filteredWikilinks.length > 0 ? (
                    filteredWikilinks.map((target) => (
                      <div
                        key={target.id}
                        className="wikilink-item"
                        onClick={() => insertWikilink(target.title)}
                      >
                        <span>⇄</span>
                        <span>{displayTitle(target.title, target.journalTitle)}</span>
                      </div>
                    ))
                  ) : (
                    <div style={{ padding: '8px 12px', fontSize: 12, color: 'var(--text-muted)' }}>
                      No matching notes found
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        ) : (
          content.trim() ? (
            <div
              className="note-rendered"
              onClick={handleRenderedClick}
              dangerouslySetInnerHTML={{ __html: renderNoteMarkdown(readContent, { projectNames: isDailyNote ? projects.map((p) => p.name) : undefined }) }}
            />
          ) : (
            <div className="note-rendered-empty">
              Nothing here yet. Switch to Edit to start writing.
            </div>
          )
        )}

    </>
  );

  return (
    <div className="editor-wrapper">
      {/* Top Header Action Bar */}
      <div className="editor-header-bar">
        <div className="editor-breadcrumbs">
          <span style={{ fontWeight: 600, color: 'var(--text-main)' }}>{displayTitle(title, journalTitle) || 'Untitled'}</span>
          <span style={{ opacity: 0.4 }}>•</span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{wordCount} words</span>
          <span style={{ opacity: 0.4 }}>•</span>
          <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{readingTime} min read</span>
          <span
            key={saveStatus === 'saved' ? `saved-${lastSavedAt?.getTime() ?? 0}` : saveStatus}
            className={`save-status save-status-${saveStatus} ${lastSavedAt ? 'just-saved' : ''}`}
            role="status"
            aria-live="polite"
          >
            {saveStatus === 'saving' && <Loader2 size={13} className="spin" />}
            {saveStatus === 'saved' && <Check size={13} />}
            {saveStatus === 'unsaved' && <span className="save-status-dot" />}
            {(saveStatus === 'error' || saveStatus === 'conflict') && <AlertCircle size={13} />}
            <span>
              {saveStatus === 'saving' && 'Saving…'}
              {saveStatus === 'unsaved' && 'Unsaved changes'}
              {saveStatus === 'error' && 'Save failed'}
              {saveStatus === 'conflict' && 'Not saved: conflict'}
              {saveStatus === 'saved' && (lastSavedAt
                ? `Saved at ${lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
                : 'All changes saved')}
            </span>
          </span>
        </div>

        <div className="editor-actions">
          {/* Read / Edit mode toggle */}
          <div className="view-mode-toggle">
            <button
              type="button"
              className={`view-mode-btn ${viewMode === 'read' ? 'active' : ''}`}
              onClick={() => changeViewMode('read')}
              title="Read: rendered markdown"
            >
              <Eye size={13} />
              <span>Read</span>
            </button>
            <button
              type="button"
              className={`view-mode-btn ${viewMode === 'edit' ? 'active' : ''}`}
              onClick={() => changeViewMode('edit')}
              title="Edit: raw markdown source"
            >
              <Pencil size={13} />
              <span>Edit</span>
            </button>
          </div>

          {/* Reload from server (pick up edits made by an AI) */}
          <button
            type="button"
            className={`btn-refresh ${refreshState !== 'idle' && refreshState !== 'loading' ? `is-${refreshState}` : ''}`}
            onClick={() => refreshNow()}
            disabled={refreshState === 'loading'}
            title="Reload this note from the server (picks up changes made by an AI)"
          >
            {refreshState === 'updated' || refreshState === 'current' ? <Check size={14} /> : <RefreshCw size={14} className={refreshState === 'loading' ? 'spin' : ''} />}
            <span>
              {refreshState === 'updated' && 'Updated'}
              {refreshState === 'current' && 'Up to date'}
              {refreshState === 'error' && 'Refresh failed'}
              {(refreshState === 'idle' || refreshState === 'loading') && 'Refresh'}
            </span>
          </button>

          {/* Save now */}
          <button
            type="button"
            className="btn-save"
            onClick={saveNow}
            disabled={saveStatus === 'saving' || saveStatus === 'conflict' || (!isDirty && saveStatus !== 'error')}
            title="Save now (Ctrl/Cmd + S)"
          >
            <Save size={14} />
            <span>{saveStatus === 'error' ? 'Retry' : 'Save'}</span>
          </button>

          {/* Full-width toggle */}
          <button
            type="button"
            className={`btn-icon ${fullWidth ? 'active' : ''}`}
            onClick={toggleFullWidth}
            title={fullWidth ? 'Switch to readable column width' : 'Expand content to full width'}
            aria-pressed={fullWidth}
          >
            {fullWidth ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>

          {/* Copy Context for Claude / Gemini */}
          <button 
            className="btn-ai-context" 
            onClick={copyAiContext}
            title="Bundle note and backlinks for Claude Pro, Gemini Advanced, or ChatGPT (Cmd/Ctrl + Shift + C)"
          >
            {copiedContext ? <Check size={14} color="#10b981" /> : <Sparkles size={14} />}
            <span>{copiedContext ? 'Context Copied!' : 'Copy for AI (Claude / Gemini)'}</span>
          </button>

          {/* Attachment button */}
          <input 
            type="file" 
            multiple
            ref={fileInputRef} 
            style={{ display: 'none' }} 
            onChange={handleFileUpload} 
          />
          <button 
            className="btn-icon" 
            onClick={() => fileInputRef.current?.click()}
            title="Attach file (stored on disk with SHA-256 deduplication)"
          >
            <Paperclip size={15} />
          </button>
          <button
            className="btn-icon"
            onClick={() => setGooglePhotosFor(note.id)}
            title="Add a photo from a Google Photos share link"
            aria-label="Add from Google Photos"
          >
            <ImagePlus size={15} />
          </button>

          {/* Delete note */}
          <button 
            className="btn-icon" 
            onClick={() => onDeleteNote(note.id)}
            title="Move to Trash"
            style={{ color: 'var(--accent-rose)' }}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {saveState.conflict && (
        <div className="conflict-banner" role="alert">
          <AlertCircle size={18} />
          <div className="conflict-banner-text">
            <strong>This note was changed somewhere else.</strong>
            <span>
              Your latest edits are not saved. The saved version is now at revision {saveState.conflict.currentRevision}.
              Copy your text first if you want to keep it.
            </span>
          </div>
          <div className="conflict-banner-actions">
            <button type="button" className="btn-conflict" onClick={copyMyText}>
              {copiedMine ? 'Copied' : 'Copy my text'}
            </button>
            <button type="button" className="btn-conflict" onClick={() => refreshNow({ skipConfirm: true })}>
              Reload (discard my edits)
            </button>
            <button type="button" className="btn-conflict btn-conflict-danger" onClick={() => saveRef.current.overwrite()}>
              Overwrite the latest version
            </button>
          </div>
        </div>
      )}

      {/* Editor Content Area */}
      <div onDragOver={handleDragOver} onDrop={handleDrop} className={`editor-content-container ${fullWidth ? 'is-full-width' : ''} ${isDailyNote ? 'is-daily' : ''}`}>
        {/* Previous day / back to this month's calendar / next day */}
        {isDailyNote && (
          <div className="daily-nav">
            <button
              type="button"
              className="daily-nav-btn"
              disabled={!adjacent?.prev}
              onClick={() => adjacent?.prev && onSelectNote(adjacent.prev.noteId)}
              title={adjacent?.prev ? `Open ${adjacent.prev.date}` : 'No earlier entry'}
            >
              <ChevronLeft size={15} /> {adjacent?.prev ? adjacent.prev.date : 'Earlier'}
            </button>
            <button
              type="button"
              className="daily-nav-btn daily-nav-calendar"
              onClick={() => onOpenJournal && onOpenJournal(note.title.slice('Daily: '.length, 'Daily: '.length + 7))}
              title="Back to this month in the journal calendar"
            >
              <CalendarDays size={15} /> Calendar
            </button>
            <button
              type="button"
              className="daily-nav-btn"
              disabled={!adjacent?.next}
              onClick={() => adjacent?.next && onSelectNote(adjacent.next.noteId)}
              title={adjacent?.next ? `Open ${adjacent.next.date}` : 'No later entry'}
            >
              {adjacent?.next ? adjacent.next.date : 'Later'} <ChevronRight size={15} />
            </button>
          </div>
        )}

        {/* Title. A daily note's stored title is how the app finds it, so it never changes:
            only its journal title is typed here, between "Journal:" and the date. */}
        {isDailyNote ? (
          <div className="journal-title-row">
            <span className="journal-title-fixed">Journal:</span>
            <input
              type="text"
              className="note-title-input journal-title-input"
              placeholder="Add a title"
              aria-label="Journal title"
              size={Math.max(journalTitle.length, 'Add a title'.length)}
              value={journalTitle}
              onChange={(e) => setJournalTitle(e.target.value)}
            />
            <span className="journal-title-fixed">- {title.slice('Daily: '.length)}</span>
          </div>
        ) : (
          <input
            type="text"
            className="note-title-input"
            placeholder="Untitled Note"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        )}

        {isDailyNote && (
          <input
            type="file"
            accept="image/*"
            ref={photoInputRef}
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) uploadFiles([file], { embed: false });
            }}
          />
        )}

        {isDailyNote ? (
          <div className="daily-split">
            <div className="daily-text">{noteBody}</div>
            <aside className="daily-photos">
              {imageAttachments.length > 0 ? (
                imageAttachments.map((a) => (
                  <a key={a.id} className="daily-photo" href={a.url} target="_blank" rel="noreferrer" title={a.filename}>
                    <AttachmentActions
                      onCrop={CROPPABLE_TYPES.has(a.mimeType) ? () => setCropTarget(a) : null}
                      onRemove={() => removeAttachment(a)}
                      busy={removingId === a.id}
                    />
                    <img src={a.url} alt={a.filename} />
                  </a>
                ))
              ) : (
                <>
                  <button
                    type="button"
                    className="daily-photo-empty"
                    disabled={isUploading}
                    onClick={() => photoInputRef.current?.click()}
                  >
                    <Camera size={20} />
                    <span>{isUploading ? 'Adding photo…' : 'Add a photo to document today'}</span>
                  </button>
                  <button type="button" className="daily-photo-google" onClick={() => setGooglePhotosFor(note.id)}>
                    <ImagePlus size={15} />
                    <span>From Google Photos</span>
                  </button>
                </>
              )}
            </aside>
          </div>
        ) : noteBody}

        {/* Attachments Section */}
        {gridAttachments.length > 0 && (
          <div style={{ padding: '14px 0', borderTop: '1px solid var(--border-dim)' }}>
            <div className="attachments-header">
              <span>Attachments ({gridAttachments.length})</span>
              <div className="view-mode-toggle" role="group" aria-label="Thumbnail size">
                {['small', 'medium', 'large'].map((size) => (
                  <button
                    key={size}
                    type="button"
                    className={`view-mode-btn ${thumbSize === size ? 'active' : ''}`}
                    onClick={() => setThumbSize(size)}
                  >
                    {size[0].toUpperCase() + size.slice(1)}
                  </button>
                ))}
              </div>
            </div>
            <div className={`attachment-grid size-${thumbSize}`}>
              {gridAttachments.map((att) => (
                <AttachmentThumb
                  key={att.id}
                  att={att}
                  onCrop={CROPPABLE_TYPES.has(att.mimeType) ? () => setCropTarget(att) : null}
                  onRemove={() => removeAttachment(att)}
                  busy={removingId === att.id}
                />
              ))}
            </div>
          </div>
        )}

        {/* Backlinks & Linked Mentions Drawer */}
        <div className="backlinks-section">
          <div className="backlinks-header">
            <ArrowLeftRight size={15} color="#818cf8" />
            <span>Linked Mentions ({note.backlinks ? note.backlinks.length : 0})</span>
          </div>

          {note.backlinks && note.backlinks.length > 0 ? (
            <div className="backlinks-grid">
              {note.backlinks.map((b) => (
                <div 
                  key={b.id} 
                  className="backlink-card"
                  onClick={() => onSelectNote(b.id)}
                >
                  <div className="backlink-card-title">{displayTitle(b.title, b.journalTitle)}</div>
                  <div className="backlink-card-meta">
                    <span>Updated {new Date(b.updatedAt).toLocaleDateString()}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 13, color: 'var(--text-muted)', fontStyle: 'italic' }}>
              No other notes link to this page yet. Type <code>[[{title || 'Note Title'}]]</code> inside any note to link here.
            </div>
          )}
        </div>
      </div>

      {googlePhotosFor && (
        <GooglePhotosModal
          noteId={googlePhotosFor}
          onClose={() => setGooglePhotosFor(null)}
          onAdded={() => handleGooglePhotoAdded(googlePhotosFor)}
        />
      )}

      {cropTarget && (
        <CropModal
          key={cropTarget.id}
          attachment={cropTarget}
          onCancel={() => setCropTarget(null)}
          onSave={saveCrop}
        />
      )}
    </div>
  );
}
