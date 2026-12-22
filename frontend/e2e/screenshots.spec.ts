import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, type Page } from '@playwright/test';

/**
 * Pictures of the main screens, for design review. Only runs with `npm run screenshots`
 * (SCREENSHOTS=1). Saved to `screenshots/<pc|phone>/<screen>.png`, or under the folder given
 * in SCREENSHOT_DIR, e.g. to keep "before" and "after" sets for a design proposal.
 */



const root = process.env.SCREENSHOT_DIR ?? 'screenshots';

async function shoot(page: Page, project: string, name: string) {
  const dir = join(root, project);
  mkdirSync(dir, { recursive: true });
  // Let the fake camera and the mock's latency settle.
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(dir, `${name}.png`), fullPage: true, animations: 'disabled' });
}

async function joinFriday(page: Page) {
  await page.goto('/r/fq8Zr2LkP0xa');
  await page.getByLabel('Your name').fill('Alex');
  await page.getByLabel('Room password').fill('friday');
  await page.getByRole('button', { name: 'Join meeting' }).click();
  await page.getByRole('navigation', { name: 'Meeting controls' }).waitFor();
}

test('dashboard', async ({ page }, info) => {
  await page.goto('/dashboard');
  await page.getByRole('heading', { name: 'Host dashboard' }).waitFor();
  await shoot(page, info.project.name, 'dashboard');
});

test('pre-join', async ({ page }, info) => {
  await page.goto('/r/fq8Zr2LkP0xa');
  await page.getByLabel('Your name').waitFor();
  await shoot(page, info.project.name, 'prejoin');
});

test('meeting, with and without the chat panel', async ({ page }, info) => {
  await joinFriday(page);
  await shoot(page, info.project.name, 'meeting-chat');
  await page.getByRole('button', { name: 'Chat' }).click(); // the panel starts open
  await shoot(page, info.project.name, 'meeting');
});

test('room full', async ({ page }, info) => {
  await page.goto('/r/Qc4nB8yUe1Ko');
  await page.getByLabel('Your name').fill('Alex');
  await page.getByRole('button', { name: 'Join meeting' }).click();
  await page.getByRole('alert').waitFor();
  await shoot(page, info.project.name, 'room-full');
});

test('room not found', async ({ page }, info) => {
  await page.goto('/r/NoSuchRoom000');
  await page.getByRole('alert').waitFor();
  await shoot(page, info.project.name, 'not-found');
});
