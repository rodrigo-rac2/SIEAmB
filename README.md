# SIEAmB — Seminário Internacional de Estudos Ambientais

🇺🇸 **English** · 🇧🇷 [Português (Brasil)](README.pt-BR.md)

Web platform of **SIEAmB** (International Seminar on Environmental Studies), an academic event held by UFCG's Graduate Programme in Engineering and Natural Resource Management. This repository holds the event's website, with support for several editions and several languages.

**Production:** [![CI](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/ci.yml) [![Smoke tests on production](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/e2e-preview.yml/badge.svg?branch=main&event=push)](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/e2e-preview.yml) [![Payments and e-mails in the background](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/email-sweep.yml/badge.svg)](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/email-sweep.yml)

**Dev:** [![Daily tests on every browser](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/e2e-nightly.yml/badge.svg)](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/e2e-nightly.yml)

**Database:** [![Backup](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/db-backup.yml/badge.svg)](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/db-backup.yml) [![Watchdog](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/db-watchdog.yml/badge.svg)](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/db-watchdog.yml) [![Keep-alive](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/db-keepalive.yml/badge.svg)](https://github.com/rodrigo-rac2/SIEAmB/actions/workflows/db-keepalive.yml)

🌐 **Live site:** https://sieamb.org · development environment: https://dev.sieamb.org

🗂️ **Backlog:** [GitHub Issues](https://github.com/rodrigo-rac2/SIEAmB/issues) organised by [milestones](https://github.com/rodrigo-rac2/SIEAmB/milestones) (see [Backlog and process](#backlog-and-process))

🧭 **Technical decisions:** [docs/adr/](docs/adr/) (ADR-001 to ADR-013) · the original plan of August 2026, kept as history, is in [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md)

📌 **Current status and history:** [.claude/context/STATUS.md](.claude/context/STATUS.md) and [.claude/context/HISTORY.md](.claude/context/HISTORY.md)

---

## Contents

1. [What this project is](#what-this-project-is)
2. [What is live and the architecture](#what-is-live-and-the-architecture)
3. [Repository structure](#repository-structure)
4. [Running it locally](#running-it-locally)
5. [How the site works (key concepts)](#how-the-site-works-key-concepts)
6. [Accounts, papers and the organisers' panel](#accounts-papers-and-the-organisers-panel)
7. [Where each piece of content lives](#where-each-piece-of-content-lives)
8. [Tests](#tests)
9. [Backlog and process (read before contributing)](#backlog-and-process)
10. [Git workflow](#git-workflow)
11. [CI/CD, environments and deployment](#cicd-environments-and-deployment)
12. [Project conventions](#project-conventions)
13. [Common problems (troubleshooting)](#common-problems-troubleshooting)

---

## What this project is

SIEAmB is an international academic seminar. The site needs:

- **Institutional pages**: about the event, organisation, thematic areas, dates, venue, contact
- **News** of the event
- **Registration** of participants, with payment by Pix, card or boleto through Mercado Pago and confirmation and reminder e-mails
- **Accounts**, **paper submission** and **review** (the organisers choose one or more reviewers per paper; a review that is blind for the reviewer is decided and not built yet, [#372](https://github.com/rodrigo-rac2/SIEAmB/issues/372))
- **Organisers' panel**: registrations, papers, people and roles, announcements
- **Certificates** and **proceedings** (not built yet)

The site is **multi-edition**: each edition has a slug with the year of the event (for example `/2027/`), and past editions stay reachable as an archive. The root domain always redirects to the current edition. Old slugs of an edition (`legacySlugs` on the event, for example `/2026/` → `/2027/`) redirect and keep the rest of the path.

We are the maintainers of this project from here on, so the code must always be in a state someone else can take over.

## What is live and the architecture

| Part | Production (https://sieamb.org) | Development (https://dev.sieamb.org) |
|---|---|---|
| Public pages in 4 languages, two editions | ✅ Live | ✅ |
| Registration saved in the database | ✅ Live | ✅ |
| Payment (Pix, card and boleto, Mercado Pago) and e-mails | ✅ Live since 2026-11-16 | ✅ (sandbox) |
| Accounts, Minha área | ✅ Live since 2026-11-19 | ✅ since 2026-11-17 |
| Paper submission, reviewers, organisers' panel, announcements, notifications | ✅ Live since 2026-11-19 | ✅ |
| Review form, results, certificates, proceedings | Not built | Not built |

Accounts, papers and the panel reached production with the release of 2026-11-19 (PR [#274](https://github.com/rodrigo-rac2/SIEAmB/pull/274)). This table is a summary: the full and current picture, part by part, is in [.claude/context/STATUS.md](.claude/context/STATUS.md), and that is where a change of state is recorded first.

**Stack:** React 18 + TypeScript + Vite (frontend) · Vercel functions in `api/v1/` with the logic in `packages/server` (there is no Express server) · Supabase (PostgreSQL, Auth for the accounts, Storage for the files) · Prisma only for the schema and the migrations · Resend over SMTP (e-mails) · Mercado Pago (payments) · Vitest and Playwright (tests).

**How the pieces fit** (full record in [ADR-009](docs/adr/009-runtime-architecture.md)):

- The **public content** (dates, fees, areas, team, news, editais) is JSON files in the repository. A change of content is a pull request.
- The browser only **saves the registration** straight into the database (anonymous insert, no read). Everything else goes through a Vercel function, which checks who is asking.
- **Accounts and passwords** are in Supabase Auth. **Roles** are per edition (table `event_members`), plus the owner of the site (`users.is_platform_admin`).
- **Every e-mail** is first a row in an outbox table and is sent afterwards. A **background job**, started by the database itself every 10 minutes, resends what failed, records the reminders and checks open payments.
- New parts are **switched on per environment** by a pair of variables (`VITE_ACCOUNTS_ENABLED` and `ACCOUNTS_ENABLED`, or `VITE_REFUNDS_ENABLED` and `REFUNDS_ENABLED`, for example). Switched off, the screens do not appear and the functions answer 503.

## Repository structure

It is a **monorepo** with npm workspaces, several packages in one repository:

```
SIEAmB/
├── .github/workflows/       # CI, E2E against Vercel deployments, branch policy, database backup and watchdog
├── .claude/                 # Context for Claude Code sessions (status, history, skills)
├── api/v1/                  # Vercel functions: the entry points only, the logic is in packages/server
│   ├── account.ts           #   accounts (/api/v1/account/<action>)
│   ├── submissions.ts       #   papers (/api/v1/submissions/<action>)
│   ├── admin.ts             #   organisers' panel (/api/v1/admin/<action>)
│   ├── payments/            #   orders, status, Mercado Pago webhook, background job
│   └── registrations/       #   notice of a registration received
├── docs/
│   ├── adr/                 # Technical decisions (001 to 013): read before changing how something works
│   ├── db-backups.md        # How the backup is made and how to restore it
│   └── IMPLEMENTATION_PLAN.md   # Plan of August 2026, kept as history
├── packages/
│   ├── shared/              # @sieamb/shared — types, validation (zod), CPF, formatting
│   ├── frontend/            # @sieamb/frontend — the site in React
│   │   └── src/
│   │       ├── pages/       # One folder = one page (account, papers, panel, …)
│   │       ├── components/  # Reusable components (layout, news, registration, shared…)
│   │       ├── contexts/    # EventContext (edition in the URL), AuthContext (logged-in account)
│   │       ├── services/    # DataProvider and the calls to the functions (account, submissions, admin, payments)
│   │       ├── locales/     # Translations: pt-BR.json, en.json, es.json, zh-CN.json
│   │       ├── data/        # Site content in JSON, fees and submission rules
│   │       ├── styles/      # tokens.css (visual identity) + base.css
│   │       └── i18n.ts      # Language configuration
│   ├── server/              # @sieamb/server — the logic behind the functions, with its tests
│   │   └── src/             #   payments, account, submissions, admin, core (database and e-mail queue)
│   ├── db/                  # @sieamb/db — Prisma schema and hand-written SQL migrations
│   └── e2e/                 # @sieamb/e2e — browser tests with Playwright
├── vercel.json              # Build, routes of the functions and of the site
├── package.json             # Root: scripts that drive the workspaces
└── CLAUDE.md                # Conventions for Claude Code sessions
```

**Golden rule:** code that serves more than one package of the site (types, validation) goes in `packages/shared`, never duplicated. One known exception: `packages/server` cannot import `shared` once deployed (ADR-009) and keeps its own reading of documents (CPF, passport, country) in `core/document.ts`. The two copies are tested against the same file of cases, `packages/shared/src/utils/document.vectors.json` (ADR-010).

## Running it locally

Requirements: **Node.js 22** (see `.nvmrc`; use `nvm use` if you have nvm) and npm 10+.

```bash
# 1. Clone and install (installs ALL the packages at once)
git clone https://github.com/rodrigo-rac2/SIEAmB.git
cd SIEAmB
npm install

# 2. Run the site in development mode
npm run dev            # opens at http://localhost:5173 with hot reload

# 3. Run the tests
npm run test           # unit and component tests (shared, frontend, server, db)
npm run test:e2e       # end-to-end (builds the site and tests it in the browser)

# 4. Quality checks (CI runs these on every PR)
npm run lint
npm run typecheck
npm run docs:links   # links and anchors of the .md files

# 5. Production build + local preview
npm run build
npm run preview
```

For the E2E tests the first time: `npx playwright install` (Chromium, Firefox and WebKit).

## How the site works (key concepts)

### 1. Multi-edition (multi-event)

Every route of the site lives under `/:eventSlug/` (for example `/2027/inscricoes`). The file `packages/frontend/src/data/events.json` defines the editions, and **exactly one** has `isCurrent: true`: the root `/` redirects to it. Past editions have `isArchived: true` and stay browsable. `EventContext` reads the slug from the URL and makes the edition available to every page.

### 2. DataProvider (data abstraction)

No screen calls `fetch` directly. Everything goes through the `DataProvider` interface (`packages/frontend/src/services/`):

- `StaticDataProvider` — reads the JSON files in `src/data/`; the pre-registration only simulates success (local use and tests)
- `SupabaseDataProvider` — **the current mode in every Vercel environment** (since 2026-10-25, #149). Public content still comes from the JSON files; the pre-registration is saved in the `pre_registrations` table of Supabase with the anonymous key (RLS allows INSERT only, never a read; reading is done in the Supabase dashboard or with the service role)

The variable `VITE_DATA_PROVIDER` (`static` | `supabase`) picks the implementation. Careful: a build without `VITE_DATA_PROVIDER=supabase` goes back to simulating success on the pre-registration and saves nothing.

Accounts, papers, the panel and payments do not go through the `DataProvider`: each has its own service in `src/services/` (`account.ts`, `submissions.ts`, `admin.ts`, `payments.ts`), which calls the matching function in `/api/v1/` with the token of the logged-in account.

### 3. Internationalisation (i18n)

4 languages: **pt-BR (default)**, English, Spanish and Mandarin. Rules:

- No interface text is written straight into a component (hardcoded). Every text comes from `t('translation.key')`, read from the files `src/locales/*.json`
- When you add a new text, add the key **to the 4 files**
- The first visit always renders pt-BR (the browser's language is ignored on purpose). The switch is the flags in the top bar and is saved in `localStorage`
- The content (dates, areas, team, news, texts of the edition) is translated too: each text in the JSON files can be one string in Portuguese only or an object `{ "pt-BR", "en", "es", "zh-CN" }`, resolved by `localize()` / `useLocalized()` with Portuguese as the fallback. A browser test fails if Portuguese shows up in the other languages
- The Mandarin translations were made by machine and need review by a native speaker (#23)
- E-mails to whoever registers or sends a paper go out in the four languages; notices to the organisers and announcements, in Portuguese only

### 4. Visual identity by tokens + a theme per edition

The theme works in **two layers** (decision recorded in [ADR-001](docs/adr/001-per-edition-themes.md)):

1. **`packages/frontend/src/styles/tokens.css`** — global CSS custom properties (`var(--color-primary)` and so on). They are the neutral defaults and the fallback, not the identity of any edition.
2. **The event's `theme`** — each edition can have a `theme` object (type `EventTheme` in shared) in `events.json` that overrides the tokens **for that edition only**. `PageLayout` applies it on the edition's wrapper through `eventThemeVars()` (`src/lib/theme.ts`).

Why this way? The site is permanent, but **the palette changes every edition** (a requirement of the committee), and archived editions keep their palette for good. Compare `/2027/` with `/2025/` (which has a blue theme) to see it working.

Practical rules: the identity of the current edition goes in the event's `theme` (not in tokens.css); never put a fixed colour or font in a component, always `var(--...)`. That is what lets the theme per edition cascade with no change of code.

## Accounts, papers and the organisers' panel

Live in production since 2026-11-19. Decisions in [ADR-007](docs/adr/007-accounts.md), [ADR-008](docs/adr/008-submissions-and-organisation.md), [ADR-010](docs/adr/010-identity-by-document.md) and [ADR-011](docs/adr/011-a-person-has-a-list-of-emails.md).

- **Account**: name, e-mail and document (CPF, passport with its country, or both); the password is chosen after the confirmation link, on the same screen where the person checks the document. Each document has a single account. The account is optional to register and required to send a paper.
- **Who each person is** (ADR-010): the document, not the e-mail. The reading rules (CPF with valid check digits, passport in upper case and without separators, country chosen from a list and never Brazil) are the same in the browser, on the server and in the database.
- **Paper**: the authors are one ordered list with name, e-mail and document, and any of them sends. The limits of the edital are counted per person (by e-mail or by document), not per e-mail. A co-author without an account sees the paper when they create the account with the same e-mail and the same document; if the document is another one, the paper waits until the sender saves it again. An author's document is shown to administrators only. Only the sender changes or withdraws it. The rules (deadline, pages, limits) are in `packages/frontend/src/data/submissionRules.json`, read by the page and by the server. The file is kept in a private bucket.
- **Review**: the organisers choose one or more reviewers per paper, never one of its authors. Today the reviewer sees the file as it was sent. It is decided that the review will be blind for the reviewer ([#372](https://github.com/rodrigo-rac2/SIEAmB/issues/372), not built yet). The review form does not exist yet.
- **Panel** at `/:edition/painel`: registrations, papers, people and roles, announcements and requests.

| | Owner of the site | Administrador | Organizador | Avaliador |
|---|---|---|---|---|
| Opens the panel | Yes | Yes | Yes | No |
| Gives and takes roles | All three | Organizador and Avaliador | Avaliador | None |
| Registrations: add, change status, delete, see the CPF | Yes | Yes | Sees the list only, without documents | No |
| Changes or withdraws someone else's paper | Yes | Yes | No | No |
| Chooses reviewers, closes submissions, sends announcements | Yes | Yes | Yes | No |
| Corrects the name and institution of another account, sends a new-password link | Of anyone | Of those below | No | No |
| Changes the e-mail, CPF or passport of another account, manages its other e-mails, sets the password | Yes | No | No | No |

Nobody sees a role above their own. The owner of the site is marked straight in the database (`users.is_platform_admin`), never through the site.

## Where each piece of content lives

The content of the site is JSON files in `packages/frontend/src/data/`:

| File | Content | Notes |
|---|---|---|
| `events.json` | Editions of the event | `isCurrent` controls the redirect of the root |
| `importantDates.json` | Deadlines and dates | `isExtended: true` shows an "extended" badge |
| `thematicAreas.json` | Thematic areas | |
| `feeTiers.json` | Fee table | Values in **cents** (R$ 80.00 = `8000`) |
| `committee.json` | Organisation and committees | Grouped by `role` on the page |
| `sponsors.json` | Organisers and supporters | |
| `news.json` | News | `status: "PUBLISHED"` to appear; `bodyMd` is markdown |
| `editais.json` | Editais and templates | The files are in `public/docs/<year>/` |
| `submissionRules.json` | Submission rules | Deadline, modalities, pages, limits per person; the server reads the same file |

Interface texts (menus, buttons, messages) are in `src/locales/*.json`. **They are different things**: a fixture is content of the event, a locale is text of the interface.

## Tests

Tests are not optional in this project: CI blocks a PR with a broken test.

- **Unit and component (Vitest):** `packages/shared` (CPF, validation), `packages/frontend` (screens and services), `packages/server` (rules of payments, accounts, papers and the panel, with the database and e-mail simulated) and `packages/db` (reads the schema and the migration files). Run with `npm run test`.
- **E2E (Playwright):** `packages/e2e/tests/`. They simulate a real user in the browser (Chrome, Firefox and Safari on desktop, a Pixel 7 phone and an iPhone 14; Safari is Playwright's WebKit engine, not a real iPhone). One browser only: `npx playwright test --project=webkit`. Against any build: navigation, registration form, language switch, 404. Only against development and previews, using the `sieamb-dev` database: accounts, papers, panel and notifications. Run with `npm run test:e2e`. To debug visually: `cd packages/e2e && npx playwright test --ui`.
- **The browser tests share the development database with real people.** So they use addresses of their own (`e2e+<run>-…@sieamb.org`), which never receive e-mail, they delete what they created in a step that always runs, and anything about test data stays among test accounts. Sample data to look at the panel: `npm run seed:demo -w @sieamb/e2e`.

If you change behaviour of the site, update or add tests in the same PR.

## Backlog and process

All the work on the site lives in **GitHub Issues**, in English. There is no other task list: if it is not in an issue, it is not in the backlog.

- **[Milestones](https://github.com/rodrigo-rac2/SIEAmB/milestones)** are the hard dates of the event and set the order of the backlog. Always work on the nearest milestone:
  1. **Edital (23 Oct 2026)** — correct content live: dates, fees, about, team, editais page
  2. **Registrations + submissions open (10 Nov 2026)** — real registrations, payment path, minimal submission, admin
  3. **Peer review (Jan-Mar 2027)** — review flow (ADR-003)
  4. **Event (24-26 Mar 2027)** — programme, certificates, proceedings
- **Labels** (four only): `content` (texts, dates, fees, team) · `feature` (new functionality) · `infra` (hosting, CI, DNS, backups) · `waiting-committee` (blocked, waiting for the organising committee).
- **How to pick up work**: choose an open issue with no assignee in the current milestone, assign it to yourself, create the branch `feature/<number>-<slug>` and write `Closes #<number>` in the PR. The merge closes the issue.
- **Every change goes through an issue, no exceptions** (decision of 2026-10-11): even a one-line fix that will be resolved at once gets an issue before the PR, because closed issues are the project's resolution log. Requests with more than one topic become separate issues, and one PR can close several (`Closes #a`, `Closes #b`) when they touch the same file.
- **Found a bug or have an idea?** Open an issue before coding. Requests from the committee (WhatsApp) become issues too, with the label `waiting-committee` while information is missing.
- `.claude/context/STATUS.md` is still the narrative summary (where we are, decisions), but the task list is only the issues.

## Git workflow

⚠️ **The branches `main` and `develop` are protected: nobody pushes straight to them, not even the admin.** All work comes in through a pull request (since 2026-10-10 this is the process for everyone, no exceptions).

```
main      ← production. A merge here = automatic deploy to https://sieamb.org. Only takes PRs from develop or hotfix/*
develop   ← integration. A merge here = automatic deploy to https://dev.sieamb.org
feature/* ← your day-to-day work. Each PR gets a preview URL on Vercel
hotfix/*  ← urgent fix straight to production: PR to main AND then PR to develop
```

Step by step to contribute:

```bash
# 1. Always start from an up-to-date develop
git checkout develop && git pull

# 2. Create your branch from the issue (number + slug, in English)
git checkout -b feature/11-editais-page

# 3. Work, run the tests locally, commit
npm run lint && npm run typecheck && npm run test
git add -A && git commit -m "Add the editais page"

# 4. Push and open the PR against develop
git push -u origin feature/11-editais-page
gh pr create --base develop   # in the body, write "Closes #11"
```

- The PR needs green CI + 1 approval to be merged. While there is only one active person, Rodrigo merges with the admin bypass, but always through a PR
- Check the preview URL that the Vercel bot comments on the PR before asking for a review
- When develop has gathered a stable set of changes, a PR `develop → main` is opened; the merge into main publishes the site at https://sieamb.org
- Commits in English, message in the imperative ("Add X", "Fix Y"), explaining the *why* when it is not obvious
- Force push and deletion of main/develop are blocked

## CI/CD, environments and deployment

**Environments (Vercel, Pro plan since 2026-12-07, project `sieamb`; two Supabase databases: `sieamb-prod` for production and `sieamb-dev` for development, previews, local use and tests):**

| Environment | URL | Branch | When it updates |
|---|---|---|---|
| Production | https://sieamb.org (www redirects) | `main` | on every merge into `main` |
| Development | https://dev.sieamb.org | `develop` | on every merge into `develop` |
| Preview | `https://sieamb-<hash>-sieamb.vercel.app` | each PR | on every push to the PR (the Vercel bot comments the URL) |

The domain `sieamb.org` is registered at Cloudflare (DNS there too). The build configuration is in `vercel.json` (monorepo build, `VITE_BASE=/`, SPA rewrites). Vercel is connected to GitHub, so there is no manual deploy step. For an emergency manual deploy: `npx vercel --prod`.

**Workflows in `.github/workflows/`:**

- **`ci.yml`** — runs on every PR and push to main/develop: job `quality` (ESLint, TypeScript, unit and integration tests with Vitest) and job `e2e-smoke` (Playwright against a local build).
- **`e2e-preview.yml`** — on each PR, and on the push to `main` after a release, runs only the `@smoke` and `@deployed` tests (SPA rewrites, persisted language, photos served, www redirect) on Chromium **against the published URL** (`BASE_URL`). The check `e2e-preview` shows on the PR.
- **`e2e-nightly.yml`** — once a day (03:10 in Brasília), and by hand in Actions, runs the whole suite on the five browsers against https://dev.sieamb.org. A failure opens an issue. It has been this way since 2026-12-07 (#439): every test request counts in Vercel's usage, and five browsers on every push were using up the month's allowance.
- **`branch-policy.yml`** — GitHub does not restrict the source branch of a PR, so this check fails when a PR to `main` does not come from `develop` or `hotfix/*`, and when someone tries to merge `main` into `develop`.

- **`db-backup.yml`** — weekly encrypted backup of the production database (Sunday), and by hand before a release. See [docs/db-backups.md](docs/db-backups.md).
- **`db-keepalive.yml`** and **`db-watchdog.yml`** — Supabase's free plan pauses an idle database; the first reads public tables every 4 hours, the second checks every 6 hours and wakes a paused database.
- **`email-sweep.yml`** — starts the background job (resending e-mails, reminders, checking payments) every hour and from the "Run workflow" button. **The database is what keeps the 10-minute schedule** (`pg_cron`, migration `20261118010000_background_job_schedule`): GitHub, at that interval, was running about three times a day.

**Migrations:** hand-written SQL in `packages/db/prisma/migrations/`, applied with `DIRECT_URL=<session pooler of the right database> npm run migrate:deploy -w @sieamb/db`. Check which database the address points at before running. On production, always after a backup.

**Required checks** (ruleset `protect-main-develop`): `quality`, `e2e-smoke`, `e2e-preview` and `branch-policy` must be green to merge into `develop` or `main`. `e2e-preview` works out the URL of the deployment from the branch (`sieamb-git-<branch>-sieamb.vercel.app`, `dev.sieamb.org`, `sieamb.org`), waits for `/version.json` to serve the commit under test and only then runs Playwright, without depending on the Vercel app on GitHub. The test requests carry the secret header `x-sieamb-e2e` (secret `E2E_BYPASS_TOKEN` in GitHub Actions and in `.env.local`), which matches a *Bypass* rule in Vercel's firewall so that the automatic DDoS mitigation does not block our own tests. Issues close automatically only when the release PR reaches `main` (GitHub only processes `Closes #N` on the default branch).

To run the E2E suite against any published environment: `BASE_URL=https://dev.sieamb.org npm run test:e2e`.

## Project conventions

- **Code, comments, commits, names and documentation**: English. **Content the user sees**: pt-BR (through the locales)
- This README has a Portuguese version, [README.pt-BR.md](README.pt-BR.md). A change to one goes into the other in the same PR
- TypeScript `strict`, no gratuitous `any`
- UI text always through i18n, never hardcoded
- Colours and fonts always through CSS tokens, never fixed in a component
- Every content entity carries `eventId` (multi-edition architecture)
- Money in whole cents, never a float
- Dates in ISO with the `-03:00` offset (America/Fortaleza)
- Validations shared between front and back live in `@sieamb/shared` (zod)

## Common problems (troubleshooting)

| Problem | Solution |
|---|---|
| `npm run dev` fails after a pull | `npm install` (new dependencies in the lockfile) |
| E2E fails with "Executable doesn't exist" | `npx playwright install` |
| The published site does not show my change | CDN cache (up to 10 min). Check in a private window |
| Type error in `@sieamb/shared` | shared has no separate build: check `tsconfig` and restart the editor's TS server |
| E2E tests pass locally and fail in CI | CI uses `locale: 'pt-BR'` and a mobile viewport too: run the full `npx playwright test`, not one project only |
| A route gives 404 on a new deployment but works locally | The SPA depends on the `rewrites` in `vercel.json` (everything falls to `index.html`); check that the file is in the build |

---

## Team

- **Rodrigo Alves Costa** ([@rodrigo-rac2](https://github.com/rodrigo-rac2)) — development and maintenance
- **Samuel Araújo Chaves Dias** ([@0Samuel09](https://github.com/0Samuel09)) — maintenance
- SIEAmB/UFCG organising committee — content and direction of the event

Licence: [MIT](LICENSE)
