import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { projectKeys, splitProjectLabel, normalizeProjectName } from './projectLabels.js';

marked.setOptions({ gfm: true, breaks: false });

const escapeHtml = (text) => String(text)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

// Raw HTML in a note is shown as the text it is, never interpreted: notes are markdown,
// and words in angle brackets (<title>, <person>, <input>) are almost always prose. Read as
// HTML they vanished, and some (<title>, <textarea>) hid everything after them. Links in
// brackets (<https://…>) are links, not HTML, so they're unaffected. DOMPurify below stays
// as a second layer.
marked.use({
  renderer: {
    html({ text, block }) {
      const shown = escapeHtml(text);
      return block ? `<p>${shown.replace(/\n/g, '<br>')}</p>\n` : shown;
    }
  }
});

// Mirrors core/services/parser.js's extractWikilinks regex, but rewrites
// [[Target]] / [[Target|Alias]] into a plain markdown link so `marked`
// renders it as a normal <a>, distinguished by a `wikilink:` URL scheme.
function wikilinksToMarkdownLinks(content) {
  return content.replace(/(^|[^\\])\[\[([^\]\n]+)\]\]/g, (match, prefix, rawTarget) => {
    const trimmed = rawTarget.trim();
    if (!trimmed) return match;

    let target = trimmed;
    let alias = trimmed;
    if (trimmed.includes('|')) {
      const parts = trimmed.split('|');
      target = parts[0].trim();
      alias = parts.slice(1).join('|').trim() || target;
    }

    return `${prefix}[${alias}](wikilink:${encodeURIComponent(target)})`;
  });
}

/**
 * Renders note markdown to sanitized HTML for read-mode display.
 * External links open in a new tab; wikilinks are left for the caller
 * to intercept (href starts with "wikilink:"); checkboxes are disabled
 * (read-only display, not an editable task list).
 * With `projectNames`, a bullet that starts with one of them and a colon shows the name
 * as a tag (used on daily notes; see projectLabels.js).
 */
export function renderNoteMarkdown(content, { projectNames } = {}) {
  if (!content || !content.trim()) return '';

  const withLinks = wikilinksToMarkdownLinks(content);
  const rawHtml = marked.parse(withLinks);
  // DOMPurify strips href values with schemes it doesn't recognize; extend its
  // default allow-list with our synthetic `wikilink:` scheme so the anchors survive.
  const cleanHtml = DOMPurify.sanitize(rawHtml, {
    ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|wikilink):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i
  });

  const container = document.createElement('div');
  container.innerHTML = cleanHtml;

  container.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (!href.startsWith('wikilink:')) {
      a.setAttribute('target', '_blank');
      a.setAttribute('rel', 'noopener noreferrer');
    }
  });

  // marked doesn't mark up task-list <li>s with a class, so it's done here —
  // used by CSS to drop the bullet in favor of the checkbox, and enabled so
  // users can tick/untick tasks directly in Read mode.
  let taskIndex = 0;
  container.querySelectorAll('li').forEach((li) => {
    const checkbox =
      li.querySelector(':scope > input[type="checkbox"]') ||
      li.querySelector(':scope > p > input[type="checkbox"]');
    if (!checkbox) return;
    li.classList.add('task-list-item');
    checkbox.removeAttribute('disabled');
    checkbox.disabled = false;
    checkbox.setAttribute('data-task-index', String(taskIndex));
    if (checkbox.checked) li.classList.add('is-checked');
    taskIndex += 1;
  });

  const keys = projectKeys(projectNames);
  if (keys.size > 0) {
    container.querySelectorAll('li').forEach((li) => tagProjectLabel(li, keys));
    container.querySelectorAll('h2, h3, h4').forEach((h) => tagProjectHeading(h, keys));
  }

  container.querySelectorAll('pre').forEach((pre) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'code-copy-btn';
    btn.setAttribute('title', 'Copy to clipboard');
    btn.setAttribute('aria-label', 'Copy to clipboard');
    btn.innerHTML =
      '<svg class="icon-copy" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>' +
      '<svg class="icon-check" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    pre.appendChild(btn);
  });

  return container.innerHTML;
}

// The bullet's opening plain text: its first child (after a task checkbox), or the first
// child of its paragraph in a loose list. Formatted openings (bold, links) are left alone.
function openingTextNode(li) {
  let node = li.firstChild;
  if (node && node.nodeType === Node.ELEMENT_NODE && node.matches('input[type="checkbox"]')) node = node.nextSibling;
  if (node && node.nodeType === Node.ELEMENT_NODE && node.tagName === 'P') node = node.firstChild;
  return node && node.nodeType === Node.TEXT_NODE ? node : null;
}

// A heading that is exactly a project name ("### BolsaHotelera") shows it as the tag.
function tagProjectHeading(heading, keys) {
  if (heading.children.length || !keys.has(normalizeProjectName(heading.textContent))) return;
  const tag = document.createElement('span');
  tag.className = 'project-label';
  tag.textContent = heading.textContent.trim();
  heading.replaceChildren(tag);
  heading.classList.add('project-heading');
}

function tagProjectLabel(li, keys) {
  const textNode = openingTextNode(li);
  if (!textNode) return;
  const parts = splitProjectLabel(textNode.nodeValue, keys);
  if (!parts) return;
  const tag = document.createElement('span');
  tag.className = 'project-label';
  tag.textContent = parts.label;
  textNode.replaceWith(
    ...(parts.before ? [document.createTextNode(parts.before)] : []),
    tag,
    document.createTextNode(parts.after)
  );
}

// Toggle the Nth GFM task checkbox ([ ] <-> [x]) in raw markdown, skipping fenced code blocks.
export function toggleTaskAtIndex(markdown, targetIndex, checked) {
  if (typeof markdown !== 'string' || !Number.isInteger(targetIndex) || targetIndex < 0) {
    return markdown;
  }
  const lines = markdown.split('\n');
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  let currentIndex = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const char = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!inFence) {
        inFence = true;
        fenceChar = char;
        fenceLen = len;
      } else if (char === fenceChar && len >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    const taskMatch = line.match(/^((?:>\s*)*\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\]\s+.*)$/);
    if (taskMatch) {
      if (currentIndex === targetIndex) {
        const nextMark = checked === undefined
          ? (taskMatch[2].toLowerCase() === 'x' ? ' ' : 'x')
          : (checked ? 'x' : ' ');
        lines[i] = `${taskMatch[1]}${nextMark}${taskMatch[3]}`;
        return lines.join('\n');
      }
      currentIndex += 1;
    }
  }
  return markdown;
}

export const WIKILINK_PREFIX = 'wikilink:';
