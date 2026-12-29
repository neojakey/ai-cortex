// Recent Notes page: the Refresh button reloads the list in place, and "Hide journal"
// leaves journal entries out and is remembered.
import { check, finish, createNote, deleteNotes, openBrowser, testDate, APP, shot } from './helpers.js';

const stamp = Date.now();
const plain = await createNote({ title: `Recent plain ${stamp}`, content: 'x' });
const daily = await createNote({ title: `Daily: ${testDate(1848)}`, content: 'x' });
const made = [plain, daily];
const { browser, page, errors } = await openBrowser();
const card = (text) => page.locator('.recent-note-card', { hasText: text }).count();
const dailyText = daily.title.replace('Daily', 'Journal');
const toggle = page.locator('.recent-view-actions button', { hasText: 'journal' });
const refresh = page.locator('.recent-refresh-btn');

await page.goto(`${APP}/#/recent`);
await page.waitForSelector('.recent-notes-grid');
check(await card(plain.title) === 1 && await card(dailyText) === 1, 'both kinds of note are listed at first');

// Refresh, without reloading the page
await page.evaluate(() => { window.stillSamePage = true; });
const added = await createNote({ title: `Recent added ${stamp}`, content: 'x' });
made.push(added);
check(await card(added.title) === 0, 'a note added elsewhere is not there yet');
await refresh.click();
await page.waitForSelector('.recent-refresh-btn.is-updated');
check(await card(added.title) === 1, 'Refresh brings it in');
check(await page.evaluate(() => window.stillSamePage === true), 'the page itself was not reloaded');

// A failed refresh says so and keeps the list
await page.route('**/api/notes?*', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }));
await refresh.click();
await page.waitForSelector('.recent-refresh-btn.is-error');
check(await card(added.title) === 1, 'a failed refresh keeps the notes on screen');
await page.unroute('**/api/notes?*');

// Hide journal entries
await shot(page, 'recent-journal-shown');
await toggle.click();
check(await card(dailyText) === 0 && await card(plain.title) === 1, 'Hide journal leaves out journal entries only');
const shown = await page.locator('.recent-note-card').count();
check(await page.locator('.recent-view-count').innerText() === `(${shown})`, 'the count matches what is shown');
await refresh.click();
await page.waitForSelector('.recent-refresh-btn.is-updated');
check(await card(dailyText) === 0, 'still hidden after a refresh');
await shot(page, 'recent-journal-hidden');
await page.reload();
await page.waitForSelector('.recent-notes-grid');
check(await card(dailyText) === 0, 'still hidden after reloading the page');
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(300);
check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll on a phone');
await shot(page, 'recent-phone');
await toggle.click();
check(await card(dailyText) === 1, 'Show journal brings them back');

check(errors.length === 0, `no page errors ${errors.join(' ')}`);
await browser.close();
await deleteNotes(made);
finish();
