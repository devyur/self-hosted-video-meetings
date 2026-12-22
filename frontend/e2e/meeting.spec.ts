import { expect, test } from '@playwright/test';

// Runs against the mock backend, which starts fresh on every page load.

test('the dashboard lists the rooms', async ({ page }) => {
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Host dashboard' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Join Family Sunday' })).toBeVisible();
});

test('a participant joins with a password and chats', async ({ page }) => {
  await page.goto('/dashboard');
  await page.getByRole('link', { name: 'Join Family Sunday' }).click();

  await page.getByLabel('Your name').fill('Playwright');
  await page.getByLabel('Room password').fill('sunday');
  await page.getByRole('button', { name: 'Join meeting' }).click();

  await expect(page.getByRole('navigation', { name: 'Meeting controls' })).toBeVisible();

  // The chat panel is open when you join.
  await page.getByPlaceholder('Write a message').fill('Hello from the browser test');
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByRole('list', { name: 'Messages' })).toContainText('Hello from the browser test');
});

test('a wrong password is refused', async ({ page }) => {
  await page.goto('/r/Hm3sV9qTt7Wd');
  await page.getByLabel('Your name').fill('Playwright');
  await page.getByLabel('Room password').fill('not-it');
  await page.getByRole('button', { name: 'Join meeting' }).click();
  await expect(page.locator('#password-error')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Meeting controls' })).toHaveCount(0);
});

test('a full room explains why you cannot join', async ({ page }) => {
  await page.goto('/r/Qc4nB8yUe1Ko');
  await page.getByLabel('Your name').fill('Playwright');
  await page.getByRole('button', { name: 'Join meeting' }).click();
  await expect(page.getByRole('alert')).toContainText(/full/i);
});
