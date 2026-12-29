// Small per-browser preferences. localStorage can throw (private mode, blocked site data),
// so every access is guarded and falls back to the default.
export const THUMB_SIZES = ['small', 'medium', 'large'];
const THUMB_KEY = 'ai_cortex_thumb_default';
const HIDE_JOURNAL_KEY = 'ai_cortex_recent_hide_journal';

export function getDefaultThumbSize() {
  try {
    const v = localStorage.getItem(THUMB_KEY);
    return THUMB_SIZES.includes(v) ? v : 'medium';
  } catch {
    return 'medium';
  }
}

export function setDefaultThumbSize(size) {
  try { localStorage.setItem(THUMB_KEY, size); } catch { /* ignore */ }
}

/** Whether the Recent Notes page leaves out journal entries. */
export function getHideJournal() {
  try { return localStorage.getItem(HIDE_JOURNAL_KEY) === '1'; } catch { return false; }
}

export function setHideJournal(hide) {
  try { localStorage.setItem(HIDE_JOURNAL_KEY, hide ? '1' : '0'); } catch { /* ignore */ }
}
