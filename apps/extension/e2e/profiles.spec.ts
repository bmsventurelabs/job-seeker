// The profile screens, in the built extension against the real api, Postgres and local bucket. The worker's CV reader
// is stood in (apps/api/src/e2e-seed.ts): it checks the file reached the bucket, then fills in made-up fields.
// Runs after jobs.spec.ts, which ends by deleting the seeded profile, so this starts with none.
import path from 'node:path';
import { type BrowserContext, chromium, expect, type Page, test } from '@playwright/test';
import { DEV_EXTENSION_ID } from '../playwright.config';

const extension = path.resolve(import.meta.dirname, '../.output/e2e/chrome-mv3-dev');
const panel = `chrome-extension://${DEV_EXTENSION_ID}/sidepanel.html`;
let context: BrowserContext;
let page: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    viewport: { width: 400, height: 760 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  page = await context.newPage();
  await page.goto(panel);
  await page.getByRole('checkbox', { name: /I agree to the privacy policy/ }).check();
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test.afterAll(() => context?.close());

const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
const field = (label: string) => page.getByLabel(label, { exact: true });
// A dropdown's name includes the option it shows.
const notice = () => page.getByRole('combobox', { name: /^Notice period/ });
const card = (name: string) => page.locator('.profile-card').filter({ hasText: name });
const fileInput = () => page.locator('.new-profile input[type="file"]');
const parse = () => page.getByRole('button', { name: 'Parse with AI' });
const pdf = (name: string) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 a CV') });

test('opens on profiles when there is none, and refuses a file it can’t read', async () => {
  await expect(page.getByRole('heading', { name: 'Your profiles' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Profiles' })).toHaveAttribute('aria-current', 'page');
  await expect(parse()).toBeDisabled();
  await field('Profile name').fill('Bookkeeper');
  await fileInput().setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from('png') });
  await expect(page.getByText('Use a .pdf, .docx, .doc, .txt file')).toBeVisible();
  await expect(parse()).toBeDisabled();
  await shot('profiles-empty');
});

test('makes a profile from an uploaded CV, shows it being read, then what was found', async () => {
  await fileInput().setInputFiles(pdf('Thandi CV.pdf'));
  await expect(page.getByText('Thandi CV.pdf')).toBeVisible();
  await parse().click();
  await expect(page.getByText('Reading your CV…')).toBeVisible();
  await expect(page.getByText('8 key fields filled from Thandi CV.pdf. 3 need you.')).toBeVisible({
    timeout: 10_000,
  });
  await expect(field('Full name')).toHaveValue('Thandi Mokoena');
  await expect(field('Location')).toHaveValue('Durban');
  await expect(page.getByRole('heading', { name: 'Needs your input' })).toBeVisible();
  // Flagged: empty after the read. Not flagged: found.
  await expect(page.locator('.field[data-flagged]')).toHaveCount(2);
  await expect(page.locator('.field', { has: field('Phone') })).toHaveAttribute('data-flagged', 'true');
  await expect(page.locator('.field', { has: field('Expected salary (monthly)') })).toHaveAttribute(
    'data-flagged',
    'true',
  );
  await expect(page.getByText('Needs you: Add your qualifications.')).toBeVisible();
  await expect(notice()).toHaveValue('1 month');
  await shot('editor');
});

test('edits every kind of field, saves, and keeps it after a reload', async () => {
  await field('Phone').fill('082 555 0101');
  await expect(page.locator('.field', { has: field('Phone') })).not.toHaveAttribute('data-flagged');
  await field('Expected salary (monthly)').fill('R 28 000');
  await notice().selectOption('2 weeks');
  await field('Allowed to work in').fill('South Africa, Botswana');

  await page.getByRole('button', { name: '+ Add skill' }).click();
  await page.getByRole('textbox', { name: 'Add a skill' }).fill('Pastel');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Remove Excel' }).click();

  const experience = page.getByRole('region', { name: 'Experience' });
  await experience.getByRole('button', { name: /Bookkeeper/ }).click();
  await experience.getByLabel('Job title').fill('Senior Bookkeeper');
  await experience.getByRole('button', { name: 'Done' }).click();
  await expect(experience.getByText('Bluegum Retail · 2019 – now · Durban')).toBeVisible();

  const education = page.getByRole('region', { name: 'Education' });
  await education.getByRole('button', { name: 'Add education' }).click();
  await education.getByLabel('Qualification').fill('BCom Accounting');
  await education.getByLabel('Institution').fill('UKZN');
  await education.getByLabel('Started').fill('2012');
  await education.getByLabel('Finished').fill('2015');
  await education.getByRole('button', { name: 'Done' }).click();
  // An entry started and left empty isn't saved.
  await experience.getByRole('button', { name: 'Add experience' }).click();
  await experience.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your profiles' })).toBeVisible();
  await expect(card('Bookkeeper')).toContainText('Active');
  await expect(card('Bookkeeper')).toContainText('From Thandi CV.pdf · Durban');
  await expect(card('Bookkeeper')).toContainText('100% complete');

  // With a profile, the panel opens on its jobs.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Jobs', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('button', { name: 'Profiles' }).click();
  await card('Bookkeeper')
    .getByRole('button', { name: /Bookkeeper/ })
    .click();
  await expect(field('Phone')).toHaveValue('082 555 0101');
  await expect(field('Expected salary (monthly)')).toHaveValue('R 28 000');
  await expect(notice()).toHaveValue('2 weeks');
  await expect(field('Allowed to work in')).toHaveValue('South Africa, Botswana');
  await expect(page.getByText('Pastel')).toBeVisible();
  await expect(page.getByText('Excel', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Experience' }).locator('.entry')).toHaveCount(1);
  await expect(page.getByText('Senior Bookkeeper')).toBeVisible();
  await expect(page.getByText('UKZN · 2012 – 2015')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Preferences' })).toBeVisible();
  await expect(page.locator('.field[data-flagged]')).toHaveCount(0);
});

test('cancel leaves the profile as it was', async () => {
  await field('Full name').fill('Somebody Else');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await card('Bookkeeper')
    .getByRole('button', { name: /Bookkeeper/ })
    .click();
  await expect(field('Full name')).toHaveValue('Thandi Mokoena');
  await page.getByRole('button', { name: 'Back to profiles' }).click();
});

test('makes a second profile from pasted text, and makes it the one jobs are ranked for', async () => {
  await field('Profile name').fill('Payroll');
  await page.getByRole('button', { name: 'Paste text' }).click();
  await field('Your CV as text').fill('Thandi Mokoena\nPayroll administrator, Durban');
  await parse().click();
  await expect(page.getByText('from your pasted CV')).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Back to profiles' }).click();

  await expect(page.locator('.profile-card')).toHaveCount(2);
  await expect(card('Payroll')).toContainText('From pasted text · Durban');
  await expect(card('Payroll')).toContainText('3 fields need you');
  await card('Payroll').getByRole('button', { name: 'Make active' }).click();
  await expect(card('Payroll')).toContainText('Active');
  await expect(card('Bookkeeper').getByRole('button', { name: 'Make active' })).toBeVisible();
  await shot('profiles');

  await page.getByRole('button', { name: 'Jobs', exact: true }).click();
  await expect(page.locator('.profile-chip')).toHaveText('Payroll');
  await expect(page.getByText('No jobs yet')).toBeVisible();
  await page.getByRole('button', { name: 'Profiles' }).click();
});

test('says when a CV couldn’t be read, and deletes that profile', async () => {
  await field('Profile name').fill('Broken');
  await page.getByRole('button', { name: 'Upload CV' }).click();
  await fileInput().setInputFiles(pdf('unreadable.pdf'));
  await parse().click();
  await expect(page.getByText('Your CV couldn’t be read. This file has no text in it.')).toBeVisible({
    timeout: 10_000,
  });
  await page.getByRole('button', { name: 'Delete profile' }).click();
  await expect(page.getByText('This can’t be undone.')).toBeVisible();
  await page.getByRole('button', { name: 'Delete profile' }).click();
  await expect(page.getByRole('heading', { name: 'Your profiles' })).toBeVisible();
  await expect(page.locator('.profile-card')).toHaveCount(2);
  await expect(card('Broken')).toHaveCount(0);
});

test('fits the narrowest side panel', async () => {
  await page.setViewportSize({ width: 320, height: 760 });
  const overflows = () => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(await overflows()).toBe(false);
  await shot('profiles-narrow');
  await card('Bookkeeper')
    .getByRole('button', { name: /Bookkeeper/ })
    .click();
  await expect(field('Full name')).toBeVisible();
  expect(await overflows()).toBe(false);
  await shot('editor-narrow');
  await page.getByRole('button', { name: 'Back to profiles' }).click();
  await page.setViewportSize({ width: 400, height: 760 });
});
