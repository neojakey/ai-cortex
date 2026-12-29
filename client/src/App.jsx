import React, { useState, useEffect, useCallback, useRef } from 'react';
import { parseHash, formatHash } from './lib/route.js';
import { localDateString } from './lib/dates.js';
import Sidebar from './components/Sidebar.jsx';
import NoteEditor from './components/NoteEditor.jsx';
import RecentNotesView from './components/RecentNotesView.jsx';
import TableView from './components/TableView.jsx';
import JournalView from './components/JournalView.jsx';
import SearchPalette from './components/SearchPalette.jsx';
import SettingsModal from './components/SettingsModal.jsx';
import { Trash2, RotateCcw, XCircle } from 'lucide-react';

import { applyColorScheme } from './theme/palettes.js';
import { displayTitle } from './lib/noteTitle.js';

// localStorage can throw (private mode, blocked site data); never let that break the app.
const storage = {
  get(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  },
  set(key, value) {
    try { localStorage.setItem(key, value); } catch { /* ignore */ }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }
};

const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 480;
const DEFAULT_SIDEBAR_WIDTH = 290;
const clampSidebarWidth = (w) => Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, w));

export default function App() {
  const [notes, setNotes] = useState([]);
  const [activeNoteId, setActiveNoteId] = useState(() => parseHash(window.location.hash).noteId);
  const [activeNote, setActiveNote] = useState(null);
  const [journalMonth, setJournalMonth] = useState(() => parseHash(window.location.hash).month || null); // 'YYYY-MM' or null = this month
  const [activeView, setActiveView] = useState(() => parseHash(window.location.hash).view); // 'document', 'table', 'tasks', 'trash'
  const [tags, setTags] = useState([]);
  const [selectedTag, setSelectedTag] = useState(null);
  const [projects, setProjects] = useState([]);
  const [folderTree, setFolderTree] = useState([]);
  const folderTreeRef = useRef(folderTree);
  useEffect(() => {
    folderTreeRef.current = folderTree;
  }, [folderTree]);
  const [selectedProject, setSelectedProject] = useState(null);
  const [health, setHealth] = useState(null);
  const [dailyStatus, setDailyStatus] = useState(null);

  // Draggable sidebar width, persisted across sessions like the theme prefs.
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = parseInt(storage.get('ai_cortex_sidebar_width'), 10);
    return Number.isFinite(saved) ? clampSidebarWidth(saved) : DEFAULT_SIDEBAR_WIDTH;
  });
  const [isResizingSidebar, setIsResizingSidebar] = useState(false);

  const handleSidebarResizeStart = useCallback((e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    let latestWidth = startWidth;
    setIsResizingSidebar(true);

    const handleMouseMove = (moveEvent) => {
      latestWidth = clampSidebarWidth(startWidth + (moveEvent.clientX - startX));
      setSidebarWidth(latestWidth);
    };

    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      setIsResizingSidebar(false);
      storage.set('ai_cortex_sidebar_width', String(latestWidth));
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  }, [sidebarWidth]);

  // Prevent text selection / show the resize cursor for the whole page while dragging.
  useEffect(() => {
    if (!isResizingSidebar) return;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizingSidebar]);

  // Theme Mode: 'dark' | 'light' | 'system'
  const [themeMode, setThemeMode] = useState(() => storage.get('ai_cortex_theme_mode') || 'system');

  // System OS Dark Mode Listener
  const [systemIsDark, setSystemIsDark] = useState(() => {
    return typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  useEffect(() => {
    if (!window.matchMedia) return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e) => setSystemIsDark(e.matches);
    media.addEventListener('change', handler);
    return () => media.removeEventListener('change', handler);
  }, []);

  const resolvedTheme = themeMode === 'system' ? (systemIsDark ? 'dark' : 'light') : themeMode;

  // Color Scheme Management: 16-palette selector
  const [colorScheme, setColorScheme] = useState(() => storage.get('ai_cortex_color_scheme') || 'cobalt');
  const [customColor, setCustomColor] = useState(() => storage.get('ai_cortex_custom_color') || null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', resolvedTheme);
    storage.set('ai_cortex_theme_mode', themeMode);
    applyColorScheme(colorScheme, resolvedTheme === 'dark', customColor);
  }, [themeMode, resolvedTheme, colorScheme, customColor]);

  const handleSelectScheme = useCallback((schemeId) => {
    setColorScheme(schemeId);
    setCustomColor(null);
    storage.set('ai_cortex_color_scheme', schemeId);
    storage.remove('ai_cortex_custom_color');
  }, []);

  const handleSelectCustomColor = useCallback((hex) => {
    setCustomColor(hex);
    storage.set('ai_cortex_custom_color', hex);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeMode((prev) => {
      if (prev === 'dark') return 'light';
      if (prev === 'light') return 'system';
      return 'dark';
    });
  }, []);

  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Keep the URL hash in step with the view/note so Back and Forward work.
  useEffect(() => {
    const wanted = formatHash(activeView, activeNoteId, journalMonth);
    const current = window.location.hash || '#/';
    if (current === wanted) return;
    // The first automatic selection replaces the empty URL instead of adding a history entry,
    // and so does paging between months in the journal (Back should leave it, not undo each month).
    const monthPaging = current.startsWith('#/journal') && wanted.startsWith('#/journal');
    if (!window.location.hash || monthPaging) window.history.replaceState(null, '', wanted);
    else window.location.hash = wanted;
  }, [activeView, activeNoteId, journalMonth]);

  useEffect(() => {
    const onHashChange = () => {
      const { view, noteId, month } = parseHash(window.location.hash);
      setActiveView(view);
      if (noteId) setActiveNoteId(noteId);
      if (view === 'journal') setJournalMonth(month || null);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // Fetch all active notes and tags. Resolves to true if the lists were updated.
  const fetchData = useCallback(async () => {
    try {
      const notesParams = new URLSearchParams({ status: 'active' });
      if (selectedTag) notesParams.set('tag', selectedTag);
      if (selectedProject) notesParams.set('project', selectedProject);

      const [notesRes, tagsRes, projectsRes, healthRes, treeRes] = await Promise.all([
        fetch(`/api/notes?${notesParams.toString()}`),
        fetch('/api/tags'),
        fetch('/api/projects'),
        fetch('/api/health'),
        fetch('/api/notes/tree')
      ]);

      // Keep the list that's on screen rather than replacing it with an error's empty one.
      if (!notesRes.ok) throw new Error(`Loading notes failed (${notesRes.status})`);

      const notesData = await notesRes.json();
      const tagsData = await tagsRes.json();
      const projectsData = await projectsRes.json();
      const healthData = await healthRes.json();
      const treeData = await treeRes.json();

      setNotes(notesData.notes || []);
      setTags(tagsData.tags || []);
      setProjects(projectsData.projects || []);
      setHealth(healthData);
      setFolderTree(treeData.folders || []);

      // Passive check for the sidebar's photo-of-the-day indicator (never creates the note)
      try {
        const dailyRes = await fetch(`/api/daily/status?date=${localDateString()}`);
        if (dailyRes.ok) setDailyStatus(await dailyRes.json());
      } catch { /* indicator is optional */ }

      // Default select first note if none selected
      setActiveNoteId((cur) => cur || (notesData.notes && notesData.notes[0]?.id) || null);
      return true;
    } catch (err) {
      console.error('Error fetching AI-Cortex data:', err);
      return false;
    }
  }, [selectedTag, selectedProject]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Fetch full details of active note when ID changes
  useEffect(() => {
    if (!activeNoteId) {
      setActiveNote(null);
      return;
    }

    let isMounted = true;
    fetch(`/api/notes/${activeNoteId}`)
      .then((res) => res.json())
      .then((data) => {
        if (isMounted && data.note) {
          setActiveNote(data.note);
        }
      })
      .catch(console.error);

    return () => {
      isMounted = false;
    };
  }, [activeNoteId]);

  // Create a new note
  const handleCreateNote = useCallback(async () => {
    try {
      const res = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'Untitled Note',
          content: '# Untitled Note\n\nStart writing or type [[ to link other notes...',
          status: 'active'
        })
      });
      const data = await res.json();
      if (data.note) {
        await fetchData();
        setActiveNoteId(data.note.id);
        setActiveView('document');
      }
    } catch (err) {
      console.error('Failed to create note:', err);
    }
  }, [fetchData]);

  // Jump to or create today's daily note
  const handleOpenDaily = useCallback(async () => {
    try {
      const res = await fetch(`/api/daily?date=${localDateString()}`);
      const data = await res.json();
      if (data.note) {
        await fetchData();
        setActiveNoteId(data.note.id);
        setActiveView('document');
      }
    } catch (err) {
      console.error('Failed to load daily note:', err);
    }
  }, [fetchData]);

  const fetchTree = useCallback(async () => {
    try {
      const res = await fetch('/api/notes/tree');
      if (res.ok) {
        const data = await res.json();
        const folders = data.folders || [];
        folderTreeRef.current = folders;
        setFolderTree(folders);
      }
    } catch (err) {
      console.error('Failed to fetch folder tree:', err);
    }
  }, []);

  // Update note
  const handleUpdateNote = async (id, updatePayload) => {
    try {
      const res = await fetch(`/api/notes/${id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updatePayload)
      });
      const data = await res.json();
      if (!res.ok || !data.note) {
        // Carry the machine-readable parts so the editor can tell a conflict from a failure
        throw Object.assign(new Error(data.error || `Save failed (${res.status})`), {
          status: res.status,
          code: data.code,
          currentRevision: data.currentRevision
        });
      }
      if (data.note) {
        // Update local notes list title/preview if changed
        setNotes((prev) =>
          prev.map((n) =>
            n.id === id
              ? {
                  ...n,
                  title: data.note.title,
                  status: data.note.status,
                  dueDate: data.note.dueDate,
                  tags: data.note.tags,
                  contentPreview: (data.note.content || '').slice(0, 1600),
                  projectName: data.note.project?.name ?? null,
                  thumbAttachmentId:
                    data.note.attachments?.find(
                      (a) => (a.mimeType || '').startsWith('image/') || a.mimeType === 'application/pdf'
                    )?.id ?? n.thumbAttachmentId ?? null,
                  journalTitle: data.note.properties?.journal_title ?? null
                }
              : n
          )
        );

        if (activeNote && activeNote.id === id) {
          setActiveNote(data.note);
        }

        // Only refetch when the saved note's title, status or project differs from what the tree holds
        const currentTree = folderTreeRef.current || [];
        let noteInTree = null;
        let folderInTree = null;
        for (const f of currentTree) {
          const found = (f.notes || []).find((n) => n.id === id);
          if (found) {
            noteInTree = found;
            folderInTree = f;
            break;
          }
        }

        const savedNote = data.note;
        const isDaily = /^Daily: \d{4}-\d{2}-\d{2}$/.test(savedNote.title || '');
        let treeNeedsUpdate = false;

        if (noteInTree) {
          const treeProjectId = folderInTree?.project?.id || null;
          const savedProjectId = savedNote.project?.id || null;
          if (savedNote.status !== 'active' || isDaily) {
            treeNeedsUpdate = true;
          } else if (savedNote.title !== noteInTree.title) {
            treeNeedsUpdate = true;
          } else if (treeProjectId !== savedProjectId) {
            treeNeedsUpdate = true;
          }
        } else {
          if (savedNote.status === 'active' && !isDaily) {
            treeNeedsUpdate = true;
          }
        }

        if (treeNeedsUpdate) {
          fetchTree();
        }

        if (data.note.status !== 'active') {
          fetchData();
        }
      }
      return data.note;
    } catch (err) {
      console.error('Failed to update note:', err);
      throw err; // let callers (e.g. the editor's save indicator) react to the failure
    }
  };

  // Re-fetch a note from the server (e.g. after an AI edited it via MCP) and return it
  const handleRefreshNote = async (id) => {
    const res = await fetch(`/api/notes/${id}`);
    const data = await res.json();
    if (!res.ok || !data.note) throw new Error(data.error || `Refresh failed (${res.status})`);
    setActiveNote(data.note);
    fetchData(); // keep sidebar titles/tags/backlinks in sync too
    return data.note;
  };

  // Soft delete note to trash
  const handleDeleteNote = useCallback(async (id) => {
    try {
      await fetch(`/api/notes/${id}`, { method: 'DELETE' });
      // Clear selection if the deleted note was active; fetchData re-selects the first note.
      setActiveNoteId((cur) => (cur === id ? null : cur));
      await fetchData();
    } catch (err) {
      console.error('Failed to delete note:', err);
    }
  }, [fetchData]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e) => {
      // Cmd/Ctrl + K -> Global Search
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setIsSearchOpen((prev) => !prev);
      }

      // Alt + D -> Today's Daily Note
      if (e.altKey && (e.key === 'd' || e.key === 'D')) {
        e.preventDefault();
        handleOpenDaily();
      }

      // Alt + T -> Toggle Theme (Light / Dark)
      if (e.altKey && (e.key === 't' || e.key === 'T')) {
        e.preventDefault();
        toggleTheme();
      }

      // Cmd/Ctrl + N -> New Note
      if ((e.metaKey || e.ctrlKey) && (e.key === 'n' || e.key === 'N') && !e.shiftKey) {
        e.preventDefault();
        handleCreateNote();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleOpenDaily, handleCreateNote, toggleTheme]);

  return (
    <div className="app-container">
      {/* Sidebar */}
      <Sidebar
        notes={notes}
        activeNoteId={activeNoteId}
        onSelectNote={(id) => {
          setActiveNoteId(id);
          setActiveView('document');
        }}
        onCreateNote={handleCreateNote}
        onOpenDaily={handleOpenDaily}
        dailyStatus={dailyStatus}
        activeView={activeView}
        onChangeView={(view) => {
          if (view === 'journal') setJournalMonth(null); // the sidebar item opens the current month
          setActiveView(view);
        }}
        onOpenSearch={() => setIsSearchOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
        tags={tags}
        selectedTag={selectedTag}
        onSelectTag={(tag) => {
          setSelectedTag(tag);
          if (tag && activeView !== 'recent' && activeView !== 'table') {
            setActiveView('recent');
          }
        }}
        projects={projects}
        selectedProject={selectedProject}
        onSelectProject={setSelectedProject}
        health={health}
        width={sidebarWidth}
        folders={folderTree}
      />

      {/* Sidebar resize handle */}
      <div
        className={`sidebar-resize-handle ${isResizingSidebar ? 'active' : ''}`}
        onMouseDown={handleSidebarResizeStart}
        onDoubleClick={() => {
          setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
          storage.set('ai_cortex_sidebar_width', String(DEFAULT_SIDEBAR_WIDTH));
        }}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        title="Drag to resize · double-click to reset"
      />

      {/* Main View Router */}
      <main className="main-view">
        {activeView === 'recent' && (
          <RecentNotesView
            notes={notes}
            projects={projects}
            activeNoteId={activeNoteId}
            onSelectNote={(id) => {
              setActiveNoteId(id);
              setActiveView('document');
            }}
            onCreateNote={handleCreateNote}
            onRefresh={fetchData}
            selectedTag={selectedTag}
            onSelectTag={setSelectedTag}
          />
        )}

        {activeView === 'document' && (
          <NoteEditor
            projects={projects}
            note={activeNote}
            allNotes={notes}
            onUpdateNote={handleUpdateNote}
            onRefreshNote={handleRefreshNote}
            onDeleteNote={handleDeleteNote}
            onSelectNote={(id) => setActiveNoteId(id)}
            onOpenJournal={(month) => {
              setJournalMonth(month);
              setActiveView('journal');
            }}
          />
        )}

        {activeView === 'journal' && (
          <JournalView
            month={journalMonth}
            onMonthChange={setJournalMonth}
            onSelectNote={(id) => {
              setActiveNoteId(id);
              setActiveView('document');
              fetchData();
            }}
          />
        )}

        {activeView === 'table' && (
          <TableView
            notes={notes}
            onSelectNote={(id) => {
              setActiveNoteId(id);
              setActiveView('document');
            }}
            onCreateNote={handleCreateNote}
            onUpdateNote={handleUpdateNote}
          />
        )}

        {activeView === 'trash' && (
          <TrashView
            onRestoreNote={async (id) => {
              await fetch(`/api/notes/${id}/restore`, { method: 'POST' });
              await fetchData();
              setActiveNoteId(id);
              setActiveView('document');
            }}
          />
        )}
      </main>

      {/* Search Modal (Cmd/Ctrl + K) */}
      <SearchPalette
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
        onSelectNote={(id) => {
          setActiveNoteId(id);
          setActiveView('document');
        }}
      />

      {/* Settings & AI Integrations Hub */}
      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
        health={health}
        onRefreshData={fetchData}
        themeMode={themeMode}
        resolvedTheme={resolvedTheme}
        onSelectThemeMode={setThemeMode}
        colorScheme={colorScheme}
        customColor={customColor}
        onSelectScheme={handleSelectScheme}
        onSelectCustomColor={handleSelectCustomColor}
      />
    </div>
  );
}

// Trash View Component
function TrashView({ onRestoreNote }) {
  const [trashNotes, setTrashNotes] = useState([]);

  useEffect(() => {
    fetch('/api/notes?status=trash')
      .then((res) => res.json())
      .then((data) => setTrashNotes(data.notes || []))
      .catch(console.error);
  }, []);

  return (
    <div style={{ padding: '32px 28px', maxWidth: 700, margin: '0 auto', width: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
        <Trash2 size={22} color="var(--accent-rose)" />
        <h2 style={{ fontSize: 20, fontWeight: 700 }}>Trash Bin</h2>
      </div>

      {trashNotes.length === 0 ? (
        <div style={{ color: 'var(--text-muted)', fontSize: 13, fontStyle: 'italic' }}>
          Trash is empty.
        </div>
      ) : (
        trashNotes.map((n) => (
          <div
            key={n.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '12px 16px',
              background: 'var(--bg-surface)',
              border: '1px solid var(--border-dim)',
              borderRadius: 'var(--radius-md)',
              marginBottom: 8
            }}
          >
            <div>
              <div style={{ fontWeight: 500, fontSize: 14 }}>{displayTitle(n.title, n.journalTitle)}</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                Deleted {new Date(n.updatedAt).toLocaleDateString()}
              </div>
            </div>

            <button
              className="btn-primary"
              style={{ fontSize: 12, padding: '5px 10px' }}
              onClick={() => onRestoreNote(n.id)}
            >
              <RotateCcw size={13} />
              <span>Restore</span>
            </button>
          </div>
        ))
      )}
    </div>
  );
}
