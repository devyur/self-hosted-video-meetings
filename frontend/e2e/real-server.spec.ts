import { expect, test, type Page } from '@playwright/test';
import { E2E_DOWN_PORT, E2E_HTTP_PORT, SEEDED_ENV } from './realServerPorts';
import type { SeededInfo, SeededRoom } from './seededServer';

// Against the real server (#9): the seeded dev server started by global-setup.ts, reached
// through a Vite dev server with VITE_BACKEND=http and its /api proxy. Each project (pc,
// phone) has its own set of rooms, and the tests of a project run one after another in one
// worker, so seat counts and "room full" never depend on another test.

test.describe.configure({ mode: 'default' });

const APP = `http://127.0.0.1:${E2E_HTTP_PORT}`;
const DOWN = `http://127.0.0.1:${E2E_DOWN_PORT}`;

function seeded(): SeededInfo {
  const raw = process.env[SEEDED_ENV];
  if (!raw) throw new Error(`${SEEDED_ENV} is not set: global-setup.ts didn't start the seeded server.`);
  return JSON.parse(raw) as SeededInfo;
}

function room(key: SeededRoom['key']): SeededRoom {
  const set = test.info().project.name;
  const found = seeded().rooms.find((r) => r.key === key && r.set === set);
  if (!found) throw new Error(`No seeded room "${key}" for project "${set}"`);
  return found;
}

async function openPreJoin(page: Page, target: SeededRoom) {
  await page.goto(`${APP}${target.path}`);
  await expect(page.getByRole('heading', { name: target.name })).toBeVisible();
}

async function join(page: Page, target: SeededRoom, name: string, password = target.password) {
  await openPreJoin(page, target);
  await page.getByLabel('Your name').fill(name);
  if (password !== null) await page.getByLabel('Room password').fill(password);
  await page.getByRole('button', { name: 'Join meeting' }).click();
  await expect(page.getByRole('navigation', { name: 'Meeting controls' })).toBeVisible();
  await expect(page.getByRole('article', { name: `${name} (you)` })).toBeVisible();
}

/** The count on the room's pre-join screen, freshly loaded in `observer`. */
async function previewCount(observer: Page, target: SeededRoom): Promise<number> {
  await observer.goto(`${APP}${target.path}`);
  // "Nobody is in the meeting yet · room holds 4" or "2 people are in the meeting · room holds 4".
  const text = (await observer.getByText(/(Nobody is|\d+ (person is|people are)) in the meeting/).textContent()) ?? '';
  const match = /(\d+) (person is|people are) in the meeting/.exec(text);
  return match ? Number(match[1]) : 0;
}

test('joins the password room, and a wrong password is refused', async ({ page }) => {
  const target = room('password');
  await openPreJoin(page, target);
  await page.getByLabel('Your name').fill('Wrong');
  await page.getByLabel('Room password').fill('not-it');
  await page.getByRole('button', { name: 'Join meeting' }).click();
  await expect(page.locator('#password-error')).toContainText("That password doesn't match");
  await expect(page.getByRole('navigation', { name: 'Meeting controls' })).toHaveCount(0);

  await page.getByLabel('Room password').fill(target.password ?? '');
  await page.getByLabel('Your name').fill('Playwright');
  const joinResponse = page.waitForResponse((r) => r.url().endsWith(`${target.path.replace('/r/', '/api/rooms/')}/join`) && r.status() === 201);
  await page.getByRole('button', { name: 'Join meeting' }).click();
  await expect(page.getByRole('navigation', { name: 'Meeting controls' })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Playwright (you)' })).toBeVisible();
  await expect(page.getByRole('heading', { name: target.name })).toBeVisible();
  // The proxy keeps the dev server's Host (changeOrigin off), so the invite link is the dev server's.
  const { session } = (await (await joinResponse).json()) as { session: { joinUrl: string } };
  expect(session.joinUrl).toBe(`${APP}${target.path}`);

  await page.getByRole('button', { name: 'Leave', exact: true }).click();
});

test('turns the mic off and renames through the server', async ({ page }) => {
  const target = room('password');
  await join(page, target, 'Mic test');

  await page.getByRole('button', { name: 'Mute' }).click();
  await expect(page.getByRole('button', { name: 'Unmute' })).toBeVisible();
  const me = page.getByRole('article', { name: 'Mic test (you)' });
  await expect(me.getByRole('img', { name: 'Microphone off' })).toBeVisible();

  await page.getByRole('button', { name: 'Name', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Display name' });
  await input.fill('Renamed');
  await input.press('Enter');
  const renamed = page.getByRole('article', { name: 'Renamed (you)' });
  await expect(renamed).toBeVisible();
  await expect(renamed.getByRole('img', { name: 'Microphone off' })).toBeVisible();

  await page.getByRole('button', { name: 'Leave', exact: true }).click();
});

test('the 2-person room, once full, shows the room-full screen', async ({ page }) => {
  const target = room('small');
  const second = await page.context().newPage();
  const third = await page.context().newPage();
  await join(page, target, 'First');
  await join(second, target, 'Second');

  await openPreJoin(third, target);
  await third.getByLabel('Your name').fill('Third');
  await third.getByRole('button', { name: 'Join meeting' }).click();
  await expect(third.getByRole('heading', { name: 'This room is full' })).toBeVisible();

  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  await second.getByRole('button', { name: 'Leave', exact: true }).click();
});

test('Leave frees the seat at once', async ({ page }) => {
  const target = room('open');
  const observer = await page.context().newPage();
  const before = await previewCount(observer, target);
  await join(page, target, 'Leaver');
  await expect.poll(() => previewCount(observer, target)).toBe(before + 1);

  await page.getByRole('button', { name: 'Leave', exact: true }).click();
  // Within 2 s, so it's the leave that frees the seat, not the grace period (10 minutes here).
  await expect.poll(() => previewCount(observer, target), { timeout: 2000, intervals: [100] }).toBe(before);
});

test('navigating away from the meeting frees the seat (pagehide with keepalive)', async ({ page }) => {
  const target = room('temporary');
  const observer = await page.context().newPage();
  const before = await previewCount(observer, target);
  await join(page, target, 'Wanderer');
  await expect.poll(() => previewCount(observer, target)).toBe(before + 1);

  await page.goto('about:blank');
  await expect.poll(() => previewCount(observer, target), { timeout: 2000, intervals: [100] }).toBe(before);
});

test('an unknown link shows "This link doesn\'t work"', async ({ page }) => {
  await page.goto(`${APP}/r/NoSuchRoom234567`);
  await expect(page.getByRole('heading', { name: "This link doesn't work" })).toBeVisible();
});

test('with the backend unreachable, a room link shows "The host isn\'t reachable"', async ({ page }) => {
  // This dev server's proxy points at a port nothing listens on.
  await page.goto(`${DOWN}${room('open').path}`);
  await expect(page.getByRole('heading', { name: "The host isn't reachable" })).toBeVisible();
});
