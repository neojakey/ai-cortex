// The time an AI agent logged something in the daily journal, so the journal doubles as a
// work record. The server supplies it: agents have no reliable clock of their own.
//
// The zone is explicit rather than the machine's, because a hosted server usually runs in UTC.

const DEFAULT_TIME_ZONE = 'America/Mexico_City';

function formatterFor(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23' // midnight is 00:05, never 24:05
  });
}

function configuredFormatter() {
  const zone = process.env.JOURNAL_TIME_ZONE;
  if (zone) {
    try {
      return formatterFor(zone);
    } catch {
      // stderr, not stdout: stdout carries the MCP protocol.
      console.error(`JOURNAL_TIME_ZONE "${zone}" is not a known time zone; using ${DEFAULT_TIME_ZONE}.`);
    }
  }
  return formatterFor(DEFAULT_TIME_ZONE);
}

/** The YYYY-MM-DD in a daily note's slug, or null if the note isn't a daily note. */
export function dailyDateOf(slug) {
  return /^daily-(\d{4}-\d{2}-\d{2})$/.exec(slug || '')?.[1] ?? null;
}

/** "14:32", or "2026-12-29 00:20" when `now` isn't on the note's own date. */
export function journalStamp(now, noteDate) {
  const parts = Object.fromEntries(configuredFormatter().formatToParts(now).map((p) => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  return date === noteDate ? time : `${date} ${time}`;
}

// A list marker, with its checkbox if it has one: the time goes after both, so tasks stay tasks.
const LIST_ITEM = /^([ \t]*)((?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)(?=\S)/;
const FENCE = /^\s*(```|~~~)/;

/**
 * Put `stamp` at the start of every main bullet in `content` ("- 14:32 - text"). Nested bullets, continuation
 * lines and code blocks are left alone. With no bullets, the first line of text gets it.
 */
export function stampEntries(content, stamp) {
  const lines = String(content ?? '').replace(/\r\n/g, '\n').split('\n');
  const first = lines.findIndex((line) => line.trim());
  if (first === -1) return content;

  const baseIndent = /^[ \t]*/.exec(lines[first])[0].length;
  let inFence = false;
  let stamped = false;
  const out = lines.map((line) => {
    if (FENCE.test(line)) { inFence = !inFence; return line; }
    const item = inFence ? null : LIST_ITEM.exec(line);
    if (!item || item[1].length > baseIndent) return line;
    stamped = true;
    return `${item[0]}${stamp} - ${line.slice(item[0].length)}`;
  });
  if (stamped) return out.join('\n');

  // A heading, code block, table or quote only works at the start of its line, so the time
  // goes on a line of its own above it.
  if (/^\s*(#{1,6}[ \t]|```|~~~|\||>)/.test(lines[first])) out.splice(first, 0, stamp, '');
  else out[first] = `${stamp} - ${lines[first].trimStart()}`;
  return out.join('\n');
}
