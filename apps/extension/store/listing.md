# Chrome Web Store listing

What to paste into the Developer Dashboard for Job Crawler. `pnpm --filter @job-crawler/extension build:store`
builds it for the live hosts and zips it: upload the zip in `apps/extension/.output`. Each upload needs a higher
`version` in `apps/extension/package.json`.

Still to fill in before submitting: the [bracketed] items here and in `apps/site/public/privacy.html`.

## Store listing

**Name:** Job Crawler

**Summary** (132 characters at most):

> Find jobs in South Africa that fit your CV, fill in applications faster, and track them. You always press Submit.

**Category:** Productivity → Tools

**Language:** English (South Africa)

**Description:**

> Job Crawler finds jobs in South Africa, ranks them against your CV, and helps you apply.
>
> • Jobs that fit you: every morning Job Crawler searches job boards and company career pages, and scores each job
> against your profile, with the reasons it fits and what's missing.
> • Several profiles: keep a CV for each kind of job you're after, and switch between them.
> • Autofill: on a job's application form, press Autofill and Job Crawler fills in your details, attaches your CV and
> drafts answers to the questions. You check everything and press Submit yourself.
> • Cover letters: a draft for each job, written from your CV and the job description, for you to edit.
> • Tracker: every application in one place, with reminders to follow up and a draft follow-up email.
> • Alerts: a notification when a new job scores over the mark you choose.
>
> Free: 1 profile, jobs ranked every morning, 5 autofills and 3 cover letters a day. Unlimited: R39 a month through
> PayFast, with no daily limits and a second search each afternoon. Cancel any time in Settings.
>
> Your data is stored in South Africa, with 30-day backup copies in the EU. The text for AI tasks goes through
> OpenRouter to providers that keep none of it.
> Delete my data in Settings removes your account and everything in it.

**Privacy policy URL:** https://jobcrawler.online/privacy

**Homepage URL:** https://jobcrawler.online/

**Support email:** [support email]

### Images

| Item | Size | Content |
| --- | --- | --- |
| Store icon | 128×128 PNG | `public/icon/128.png` |
| Screenshots (1 to 5) | 1280×800 PNG | Take on the live extension with a real profile, the panel open beside a job page: 1. ranked jobs; 2. a job's fit and reasons; 3. Autofill on an application form; 4. the tracker with a follow-up due; 5. settings |
| Small promo tile | 440×280 PNG | Optional |

## Privacy practices

### Single purpose

> Job Crawler helps a person in South Africa find jobs that fit their CV and apply to them: it ranks job listings
> against their profile, fills in application forms they choose to fill, and tracks their applications.

### Permission justifications

| Permission | Justification |
| --- | --- |
| `sidePanel` | Job Crawler's whole interface is a side panel that stays open beside the job page the person is reading or applying on. |
| `identity` | Sign-in with Google through `chrome.identity.launchWebAuthFlow`. The extension never sees the Google password. |
| `storage` | Keeps the person's session (tokens for our own API) and the last alert check on this computer. |
| `activeTab` | When the person presses Autofill or "Save job from this tab", Job Crawler reads the job description and form fields of that tab only. |
| `scripting` | Injects the form-filling script into the job page only when the person presses Autofill; nothing is injected on its own. |
| `alarms` | An hourly check for new jobs over the person's alert score and follow-ups due, which they set in Settings. |
| `notifications` | Tells the person about those new jobs and follow-ups. Job alerts stop when the person chooses "Never" in Settings. |
| Host permission for `https://api.jobcrawler.online/*` | The extension's own API, where accounts, profiles and job scores are kept. |
| Optional host permissions `https://*/*`, `http://*/*` | Requested at the moment of use, never at install: one site when the person autofills a job there, or all sites when they turn on "Pages I visit" to save jobs from any job page. Application forms live on thousands of employer and job board sites, so they can't be listed in advance. |

**Remote code:** No. All code ships in the package; the API returns data only.

### Data usage

Tick these categories:

| Category | Collected | What |
| --- | --- | --- |
| Personally identifiable information | Yes | Name and email from Google sign-in; name, contact details and address in the CV |
| Health information | No | |
| Financial and payment information | No | |
| Authentication information | No | Google sign-in happens on Google's page; no passwords are seen or kept |
| Personal communications | No | |
| Location | Yes | The town or address in the CV, and where the person wants to work |
| Web history | No | |
| User activity | No | |
| Website content | Yes | The job description and form fields of a page, only when the person presses Autofill or "Save job from this tab" there |

Tick all three certifications:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

The approved use cases cover the AI processing: CV and job text go through OpenRouter, to zero-retention providers
only, to provide the features the person uses, as the privacy policy says.

## Before submitting

- Register Wathu Group's Information Officer with the Information Regulator, and put their details in the policy.
- Deploy the site so the privacy policy URL works.
- Sign in on the store build once: the consent box links to the live policy.
