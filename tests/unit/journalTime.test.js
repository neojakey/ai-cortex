import test from 'node:test';
import assert from 'node:assert/strict';
import { dailyDateOf, journalStamp, stampEntries } from '../../core/services/journalTime.js';

test.beforeEach(() => { delete process.env.JOURNAL_TIME_ZONE; });

test('stamp: Mexico City time by default, whatever zone the machine is in', () => {
  assert.equal(journalStamp(new Date('2026-12-28T20:32:00Z'), '2026-12-28'), '14:32');
});

test('stamp: just after midnight is 00:05, and the UTC date does not leak in', () => {
  assert.equal(journalStamp(new Date('2026-12-28T06:05:00Z'), '2026-12-28'), '00:05');
  assert.equal(journalStamp(new Date('2026-12-29T05:59:00Z'), '2026-12-28'), '23:59');
});

test('stamp: the date is included when the note is for another day', () => {
  assert.equal(journalStamp(new Date('2026-12-29T06:20:00Z'), '2026-12-28'), '2026-12-29 00:20');
});

test('stamp: JOURNAL_TIME_ZONE changes the zone; an unknown one falls back', (t) => {
  t.mock.method(console, 'error', () => {});
  process.env.JOURNAL_TIME_ZONE = 'Europe/London';
  assert.equal(journalStamp(new Date('2026-12-28T20:32:00Z'), '2026-12-28'), '20:32');
  process.env.JOURNAL_TIME_ZONE = 'Mars/Base';
  assert.equal(journalStamp(new Date('2026-12-28T20:32:00Z'), '2026-12-28'), '14:32');
  assert.equal(console.error.mock.callCount(), 1);
});

test('dailyDateOf: daily slugs only', () => {
  assert.equal(dailyDateOf('daily-2026-12-28'), '2026-12-28');
  assert.equal(dailyDateOf('daily-2026-12-28-2'), null);
  assert.equal(dailyDateOf('daily-standup'), null);
  assert.equal(dailyDateOf(undefined), null);
});

const cases = [
  ['one bullet', '- done', '- 14:32 - done'],
  ['every main bullet, not nested ones or continuation lines', '- one\n  - detail\n  more\n- two', '- 14:32 - one\n  - detail\n  more\n- 14:32 - two'],
  ['other markers', '* a\n+ b\n1. c', '* 14:32 - a\n+ 14:32 - b\n1. 14:32 - c'],
  ['checkboxes keep their box', '- [ ] todo\n- [x] did', '- [ ] 14:32 - todo\n- [x] 14:32 - did'],
  ['an indented block counts from its own indent', '  - one\n    - detail', '  - 14:32 - one\n    - detail'],
  ['text without bullets', '\nJust text\nmore', '\n14:32 - Just text\nmore'],
  ['bullets in a code block are left alone', '- ran\n```\n- not mine\n```', '- 14:32 - ran\n```\n- not mine\n```'],
  ['a heading stays a heading', '#### Notes\ntext', '14:32\n\n#### Notes\ntext'],
  ['bullets under a heading', '#### Notes\n- a', '#### Notes\n- 14:32 - a'],
  ["a time the agent wrote is kept after the server's", '- 10:00 call', '- 14:32 - 10:00 call'],
  ['bold text is not a bullet', '**Done** today', '14:32 - **Done** today'],
  ['empty content is unchanged', '  \n', '  \n']
];
for (const [name, input, expected] of cases) {
  test(`stampEntries: ${name}`, () => assert.equal(stampEntries(input, '14:32'), expected));
}
