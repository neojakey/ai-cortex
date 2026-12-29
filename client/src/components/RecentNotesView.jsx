import React, { useState, useMemo, useRef, useEffect } from 'react';
import { Clock, Tag, X, Plus, RefreshCw, Check, Eye, EyeOff } from 'lucide-react';
import { displayTitle, isDailyTitle } from '../lib/noteTitle.js';
import { getHideJournal, setHideJournal } from '../lib/prefs.js';
import { renderNoteMarkdown } from '../lib/renderMarkdown.js';

function NoteThumbnail({ note, isDaily, projectNames }) {
  const [imgFailed, setImgFailed] = useState(false);
  const rawMarkdown = (note.contentPreview ?? note.preview ?? '').trim();
  const hasImage = !!note.thumbAttachmentId && !imgFailed;

  const renderedHtml = useMemo(() => {
    if (!rawMarkdown) return '';
    return renderNoteMarkdown(rawMarkdown, {
      projectNames: isDaily ? projectNames : undefined
    });
  }, [rawMarkdown, isDaily, projectNames]);

  // If the note has no text content (or is a photo-first daily entry without text) and has an image, show the full image
  if (hasImage && !renderedHtml) {
    return (
      <div className="recent-note-thumb has-image">
        <img
          src={`/api/attachments/${note.thumbAttachmentId}/thumb`}
          alt={displayTitle(note.title, note.journalTitle) || 'Note thumbnail'}
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      </div>
    );
  }

  return (
    <div className="recent-note-thumb is-doc">
      {renderedHtml ? (
        <div
          className="recent-doc-mini-page note-rendered"
          dangerouslySetInnerHTML={{ __html: renderedHtml }}
        />
      ) : (
        <div className="recent-doc-lines" aria-hidden="true">
          <span style={{ width: '78%' }} />
          <span style={{ width: '92%' }} />
          <span style={{ width: '64%' }} />
        </div>
      )}

      {hasImage && (
        <div className="recent-doc-corner-photo">
          <img
            src={`/api/attachments/${note.thumbAttachmentId}/thumb`}
            alt=""
            loading="lazy"
            onError={() => setImgFailed(true)}
          />
        </div>
      )}
    </div>
  );
}

export default function RecentNotesView({
  notes = [],
  projects = [],
  activeNoteId,
  onSelectNote,
  onCreateNote,
  onRefresh,
  selectedTag,
  onSelectTag
}) {
  const projectNames = useMemo(() => projects.map((p) => p.name), [projects]);

  const [hideJournal, setHide] = useState(getHideJournal);
  const toggleJournal = () => {
    setHideJournal(!hideJournal);
    setHide(!hideJournal);
  };
  const journalCount = notes.filter((n) => isDailyTitle(n.title)).length;
  const shownNotes = hideJournal ? notes.filter((n) => !isDailyTitle(n.title)) : notes;

  // Reload the list in place, keeping the scroll position and tag filter.
  const [refreshState, setRefreshState] = useState('idle'); // 'idle' | 'loading' | 'updated' | 'error'
  const refreshTimer = useRef(null);
  useEffect(() => () => clearTimeout(refreshTimer.current), []);
  const refresh = async () => {
    clearTimeout(refreshTimer.current);
    setRefreshState('loading');
    const ok = await onRefresh();
    setRefreshState(ok ? 'updated' : 'error');
    refreshTimer.current = setTimeout(() => setRefreshState('idle'), 2500);
  };

  return (
    <div className="recent-view-container">
      <div className="recent-view-header">
        <div className="recent-view-title-group">
          <Clock size={20} style={{ color: 'var(--accent-primary)' }} />
          <h2 className="recent-view-title">
            {selectedTag ? `Recent Notes · #${selectedTag}` : 'Recent Notes'}
          </h2>
          <span className="recent-view-count">({shownNotes.length})</span>
          {selectedTag && (
            <button
              type="button"
              className="recent-clear-tag-btn"
              onClick={() => onSelectTag(null)}
              title="Clear tag filter"
            >
              <Tag size={11} />
              <span>#{selectedTag}</span>
              <X size={12} />
            </button>
          )}
        </div>

        <div className="recent-view-actions">
          <button
            type="button"
            className="btn-refresh"
            onClick={toggleJournal}
            title={hideJournal ? 'Show journal entries in this list' : 'Leave journal entries out of this list'}
          >
            {hideJournal ? <Eye size={14} /> : <EyeOff size={14} />}
            <span>{hideJournal ? `Show journal (${journalCount})` : 'Hide journal'}</span>
          </button>
          <button
            type="button"
            className={`btn-refresh recent-refresh-btn ${refreshState === 'updated' || refreshState === 'error' ? `is-${refreshState}` : ''}`}
            onClick={refresh}
            disabled={refreshState === 'loading'}
            title="Reload this list (picks up notes added or changed by an AI)"
          >
            {refreshState === 'updated' ? <Check size={14} /> : <RefreshCw size={14} className={refreshState === 'loading' ? 'spin' : ''} />}
            <span aria-live="polite">
              {refreshState === 'updated' ? 'Updated' : refreshState === 'error' ? 'Refresh failed' : 'Refresh'}
            </span>
          </button>
          <button type="button" className="btn-primary" onClick={onCreateNote} style={{ padding: '8px 14px', fontSize: 13 }}>
            <Plus size={15} />
            <span>New Note</span>
          </button>
        </div>
      </div>

      {shownNotes.length === 0 ? (
        <div className="recent-view-empty">
          {notes.length > 0 ? (
            <p>Only journal entries here, and they&rsquo;re hidden. Click &ldquo;Show journal&rdquo; to see them.</p>
          ) : selectedTag ? (
            <>
              <p>No active notes tagged with <strong>#{selectedTag}</strong>.</p>
              <button type="button" className="search-trigger-btn" onClick={() => onSelectTag(null)}>
                Clear filter
              </button>
            </>
          ) : (
            <p>No recent notes yet. Click &ldquo;New Note&rdquo; to create one.</p>
          )}
        </div>
      ) : (
        <div className="recent-notes-grid">
          {shownNotes.map((note) => {
            const isDaily = isDailyTitle(note.title);
            const shownTitle = displayTitle(note.title, note.journalTitle) || 'Untitled';
            const isActive = activeNoteId === note.id;

            return (
              <div
                key={note.id}
                className={`recent-note-card note-item ${isActive ? 'active' : ''}`}
                onClick={() => onSelectNote(note.id)}
                title={shownTitle}
              >
                <NoteThumbnail note={note} isDaily={isDaily} projectNames={projectNames} />

                <div className="recent-note-body">
                  <div className="note-item-title recent-note-title">{shownTitle}</div>
                  <div className="note-item-meta">
                    <span>
                      {new Date(note.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
                    </span>
                    {note.backlinkCount > 0 && (
                      <span title={`${note.backlinkCount} backlinks`} style={{ color: '#818cf8' }}>
                        ⇄ {note.backlinkCount}
                      </span>
                    )}
                    {note.tags && note.tags.slice(0, 2).map((t) => (
                      <span key={t} className="badge-tag">#{t}</span>
                    ))}
                    {note.tags && note.tags.length > 2 && (
                      <span className="badge-tag badge-tag-more" title={note.tags.slice(2).map((t) => `#${t}`).join(' ')}>
                        +{note.tags.length - 2}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
