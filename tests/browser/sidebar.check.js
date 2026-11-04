// Sidebar highlight: "Today's Journal" while today's daily note is open, "Notes Editor"
// for any other note, "Journal" for the calendar.
import { check, finish, createNote, deleteNotes, openBrowser, testDate, APP, shot } from './helpers.js';

const other = await createNote({ title: `Sidebar check ${Date.now()}`, content: 'x' });
const oldDaily = await createNote({ title: `Daily: ${testDate(1850)}`, content: 'x' });
const { browser, page, errors } = await openBrowser();
const active = () => page.$$eval('.nav-views .nav-item.active', (els) => els.map((e) => e.querySelector('span').textContent));

await page.goto(`${APP}/#/note/${other.id}`);
await page.waitForSelector('.nav-views');
await page.waitForTimeout(600);
const navLabels = await page.$$eval('.nav-views .nav-item span:first-of-type', (els) => els.map((e) => e.textContent));
check(navLabels[0] === 'Recent Notes' && navLabels[1] === 'Notes Editor' && !navLabels.includes('Global Tasks'), `"Recent Notes" is above "Notes Editor" and "Global Tasks" is removed (${JSON.stringify(navLabels)})`);
check(await page.locator('.sidebar .recent-notes-section').count() === 0, 'the old Recent (100) section in the sidebar is removed');
check(JSON.stringify(await active()) === '["Notes Editor"]', `ordinary note: Notes Editor (${await active()})`);

await page.click('.nav-item:has-text("Recent Notes")');
await page.waitForSelector('.recent-notes-grid');
await page.waitForTimeout(400);
check(JSON.stringify(await active()) === '["Recent Notes"]', `Recent Notes view: Recent Notes (${await active()})`);
check(await page.locator('.recent-note-card .recent-note-thumb').count() > 0, 'Recent Notes page renders thumbnails');

await page.click('.nav-item:has-text("Today\'s Journal")');
await page.waitForSelector('.journal-title-input');
await page.waitForTimeout(600);
check(JSON.stringify(await active()) === '["Today\'s Journal"]', `today's note: Today's Journal (${await active()})`);

await page.goto(`${APP}/#/note/${oldDaily.id}`);
await page.waitForTimeout(800);
check(JSON.stringify(await active()) === '["Notes Editor"]', `an older daily note: Notes Editor (${await active()})`);

await page.keyboard.press('Alt+d');
await page.waitForTimeout(1000);
check(JSON.stringify(await active()) === '["Today\'s Journal"]', `Alt+D: Today's Journal (${await active()})`);

await page.click('.nav-item:has-text("Journal") >> nth=1');
await page.waitForTimeout(800);
check(JSON.stringify(await active()) === '["Journal"]', `calendar: Journal only (${await active()})`);

// The Recent Notes page shows two tags (alphabetical, like the editor) and "+N" for the rest.
const tagged = await createNote({ title: `Sidebar tags ${Date.now()}`, content: '#zz-three #aa-one #mm-two' });
await page.goto(`${APP}/#/note/${tagged.id}`);
await page.reload(); // a hash-only change keeps the old note list
await page.waitForSelector('.note-title-input');
await page.waitForTimeout(800);
const editorTags = await page.$$eval('.badge-tag', (els) => els.filter((e) => !e.closest('.note-item')).map((e) => e.textContent));
await page.click('.nav-item:has-text("Recent Notes")');
await page.waitForSelector('.recent-notes-grid');
const item = page.locator('.note-item', { hasText: tagged.title });
const chips = await item.locator('.badge-tag').allInnerTexts();
check(JSON.stringify(chips) === '["#aa-one","#mm-two","+1"]', `recent notes card: first two tags in order, then +1 (${JSON.stringify(chips)})`);
check(await item.locator('.badge-tag-more').getAttribute('title') === '#zz-three', 'hovering +1 names the rest');
check(JSON.stringify(editorTags.slice(0, 3)) === '["#aa-one","#mm-two","#zz-three"]', `editor shows all, same order (${JSON.stringify(editorTags)})`);
await shot(page, 'recent-notes');
await deleteNotes([tagged]);

check(errors.length === 0, `no page errors ${errors.join(' ')}`);
await browser.close();
await deleteNotes([other, oldDaily]);
finish();
