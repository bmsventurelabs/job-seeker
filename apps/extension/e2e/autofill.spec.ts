// Autofill, in the built extension against the real api, Postgres, Mastra and local bucket, on saved-down Greenhouse
// and Lever forms (e2e/pages, served by the test server). There is no model here, so every required question the
// saved answers don't cover is asked: what the form-filler drafts is tested in apps/api.
// Runs first: jobs.spec.ts ends by deleting the seeded profile.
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
    viewport: { width: 400, height: 900 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  page = await context.newPage();
  await page.goto(panel);
  await page.getByRole('button', { name: 'Sign in with Google' }).click();
  await expect(page.getByText('e2e@example.com')).toBeVisible();
});

test.afterAll(() => context?.close());

const shot = (name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });
const row = (label: string) => page.locator('.fill-row').filter({ hasText: label });
const question = () => page.locator('.question');

/** Opens a job from the list and presses autofill → the job page it opened. */
async function autofill(title: string): Promise<Page> {
  await page.getByRole('listitem').filter({ hasText: title }).getByRole('button').click();
  const opened = context.waitForEvent('page');
  await page.getByRole('button', { name: 'Open job page & autofill' }).click();
  const job = await opened;
  await job.waitForLoadState();
  return job;
}

async function backToJobs() {
  await page.getByRole('button', { name: 'Back to job' }).click();
  await page.getByRole('button', { name: 'Back to jobs' }).click();
}

test('fills a Greenhouse form from the profile, attaches the CV, and asks the rest one at a time', async () => {
  const job = await autofill('Financial Accountant');
  await expect(page.getByText('✓ Greenhouse form found')).toBeVisible();

  await expect(job.locator('#first_name')).toHaveValue('Thandi');
  await expect(job.locator('#last_name')).toHaveValue('Nkosi');
  await expect(job.locator('#email')).toHaveValue('thandi@example.com');
  await expect(job.locator('#phone')).toHaveValue('+27 82 555 0101');
  await expect(job.locator('#question_101')).toHaveValue('https://www.linkedin.com/in/thandi-nkosi');
  await expect(job.locator('.file-name[data-for="resume"]')).toHaveText('Thandi Nkosi CV.pdf');
  expect(await job.locator('#resume').evaluate((el: HTMLInputElement) => el.files?.[0]?.size)).toBeGreaterThan(0);

  await expect(row('Resume/CV')).toContainText('Thandi Nkosi CV.pdf');
  await expect(row('First Name')).toContainText('Filled');
  await expect(row('Gender')).toContainText('Left for you');
  await expect(row('Cover Letter')).toContainText('Left for you');
  // Nothing in the page's survey was touched.
  await expect(job.locator('#gender').locator('..').locator('.select__single-value')).toHaveText('');

  // Required questions, one at a time; saved for next time unless unticked.
  await expect(question()).toContainText('Will you now or in the future require visa sponsorship?');
  await expect(row('visa sponsorship')).toContainText('Needs you');
  await expect(row('previously worked')).toContainText('Needs you');
  await shot('greenhouse-question');
  await question().getByRole('button', { name: 'No' }).click();
  await expect(question()).toContainText('Have you previously worked at or consulted for Kitebird Labs?');
  await question().getByRole('checkbox', { name: 'Save this answer to my profile' }).uncheck();
  await question().getByRole('button', { name: 'No' }).click();
  await expect(question()).toHaveCount(0);

  const selected = (id: string) => job.locator(`#${id}`).locator('..').locator('.select__single-value');
  await expect(selected('question_102')).toHaveText('No');
  await expect(selected('question_103')).toHaveText('No');
  await expect(row('visa sponsorship')).toContainText('Filled');
  // Optional, and nothing drafted it: the person's.
  await expect(row('month-end close')).toContainText('Left for you');
  await expect(row('Country')).toContainText('Left for you');
  await expect(page.getByText('8 / 12 fields')).toBeVisible();
  await expect(job.getByRole('button', { name: 'Submit application' })).toBeVisible();
  await shot('greenhouse-done');
  await backToJobs();
});

test('fills a Lever form, reusing the answer saved on the last one', async () => {
  const job = await autofill('Senior Finance Business Partner');
  await expect(page.getByText('✓ Lever form found')).toBeVisible();

  await expect(job.locator('input[name="name"]')).toHaveValue('Thandi Nkosi');
  await expect(job.locator('input[name="email"]')).toHaveValue('thandi@example.com');
  await expect(job.locator('input[name="org"]')).toHaveValue('Bluegum Retail');
  await expect(job.locator('input[name="location"]')).toHaveValue('Durban, KwaZulu-Natal, South Africa');
  await expect(job.locator('input[name="urls[LinkedIn]"]')).toHaveValue('https://www.linkedin.com/in/thandi-nkosi');
  expect(await job.locator('input[name="resume"]').evaluate((el: HTMLInputElement) => el.files?.[0]?.name)).toBe(
    'Thandi Nkosi CV.pdf',
  );
  // Saved on the Greenhouse form: not asked again.
  await expect(job.getByRole('radio', { name: 'No' })).toBeChecked();

  // Not saved last time, and a different company anyway: asked.
  await expect(question()).toContainText('Have you ever been previously employed by Lumen Health?');
  await question().getByRole('button', { name: 'No', exact: true }).click();
  await expect(question()).toHaveCount(0);
  await expect(job.getByRole('checkbox', { name: 'No', exact: true })).toBeChecked();
  await expect(job.getByRole('checkbox', { name: 'Yes - Intern' })).not.toBeChecked();

  await expect(row('Which best describes you?')).toContainText('Left for you');
  await expect(job.locator('select[name="eeo[gender]"]')).toHaveValue('');
  await shot('lever-done');
  await backToJobs();
});

test('fills a Workday application a page at a time, as the person continues', async () => {
  const job = await autofill('Bookkeeper');
  await expect(page.getByText('✓ Workday form found')).toBeVisible();
  const box = (id: string) => job.locator(`[data-fkit-id="${id}"]`);
  const exactRow = (label: string) =>
    page.locator('.fill-row').filter({ has: page.locator('.fill-label', { hasText: new RegExp(`^${label}$`) }) });

  // My Information: the name from the profile, the phone without the code the page shows beside it.
  await expect(box('name--legalName--firstName').locator('input')).toHaveValue('Thandi');
  await expect(box('name--legalName--lastName').locator('input')).toHaveValue('Nkosi');
  await expect(box('phoneNumber--phoneNumber').locator('input')).toHaveValue('825550101');
  // Already chosen on the page: kept.
  await expect(exactRow('Country')).toContainText('Filled');
  await expect(exactRow('Country Phone Code')).toContainText('Filled');
  await expect(box('country--country').locator('button')).toHaveText('South Africa');

  await expect(question()).toContainText('Have you worked for Protea Foods before?');
  await question().getByRole('button', { name: 'No' }).click();
  await expect(question()).toContainText('How Did You Hear About Us?');
  await question().getByRole('textbox', { name: 'Your answer' }).fill('LinkedIn');
  await question().getByRole('button', { name: 'Use this answer' }).click();
  await expect(question()).toHaveCount(0);
  await expect(job.getByRole('radio', { name: 'No' })).toBeChecked();
  await expect(box('source--source').locator('[data-automation-id="selectedItem"]')).toHaveText('LinkedIn');
  await expect(page.getByText('Review each page, then continue on the page.')).toBeVisible();
  await shot('workday-my-information');

  // My Experience: read again once the person continues.
  await job.getByRole('button', { name: 'Save and Continue' }).click();
  await expect(row('Upload a file')).toContainText('Thandi Nkosi CV.pdf');
  await expect(
    box('resumeAttachments--attachments').locator('[data-automation-id="file-upload-item-name"]'),
  ).toHaveText('Thandi Nkosi CV.pdf');
  await expect(box('socialNetworkAccounts--linkedInAccount').locator('input')).toHaveValue(
    'https://www.linkedin.com/in/thandi-nkosi',
  );

  // Application Questions: the answer saved on the Greenhouse form.
  await job.getByRole('button', { name: 'Save and Continue' }).click();
  await expect(row('visa sponsorship')).toContainText('Filled');
  await expect(box('primaryQuestionnaire--q1').locator('button')).toHaveText('No');
  await expect(row('When can you start?')).toContainText('Left for you');
  await expect(row('Why do you want to join')).toContainText('Left for you');

  // Voluntary Disclosures: the person's own, consent included.
  await job.getByRole('button', { name: 'Save and Continue' }).click();
  await expect(row('Gender')).toContainText('Left for you');
  await expect(row('I Agree')).toContainText('Left for you');
  await expect(box('personalInfoPerson--gender').locator('button')).toHaveText('Select One');
  await expect(box('termsAndConditions--acceptTermsAndAgreements').locator('input')).not.toBeChecked();

  await job.getByRole('button', { name: 'Save and Continue' }).click();
  await expect(page.getByText('Nothing to fill on this page.')).toBeVisible();
  await shot('workday-review');
  await backToJobs();
});

test('says when the page has no form, and scans again', async () => {
  const job = await autofill('Management Accountant');
  // It looks for a while first: forms are often drawn late.
  await expect(page.getByRole('heading', { name: 'No application form on this page' })).toBeVisible({
    timeout: 10_000,
  });
  await shot('no-form');
  await job.goto(job.url().replace('no-form.html', 'greenhouse.html'));
  await page.getByRole('button', { name: 'Scan again' }).click();
  await expect(page.getByText('✓ Greenhouse form found')).toBeVisible();
  // The answer saved on the first form.
  await expect(row('visa sponsorship')).toContainText('Filled');
  await backToJobs();
});

test('fits the narrowest side panel', async () => {
  await page.setViewportSize({ width: 320, height: 900 });
  await autofill('Financial Accountant');
  await expect(page.getByText('✓ Greenhouse form found')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await shot('narrow');
  await page.setViewportSize({ width: 400, height: 900 });
  await backToJobs();
});
