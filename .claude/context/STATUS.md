# SIEAmB — Current Status

> Last updated: 2026-12-15. Update this file whenever something meaningful changes.
> Decisions: `docs/adr/` (001 to 013). Session log: `.claude/context/HISTORY.md`. Backlog: GitHub Issues by milestone.
> The long narrative this file had until 2026-11-17 is kept, word for word, at the end of HISTORY.md.

## In short

The II SIEAmB site is live at https://sieamb.org with the public pages, registration, payment and, **since the release of 2026-11-19** (pull request #274), the submission system: accounts, papers, the organisers' panel, announcements and notices. New work lands on https://dev.sieamb.org first and reaches production through a `develop → main` pull request, with Rodrigo's go.

**Release of 2026-12-15: refunds** (pull request #471, `ea7c079`; built in #470, #463 with #464 to #469, ADR-013):

- **Before:** the whole browser suite on the five browser projects against dev passed, with the three refund tests in it. Backup `before-refunds-2026-12-15`, restored and compared by the workflow. The two migrations rehearsed on `sieamb-prod` inside a transaction that was rolled back, then applied. The pair of variables set on Vercel Production.
- **After, without writing data:** `/version.json` at the merge commit; the public pages answer; the refund actions answer 401 without a login; the page of the Pix key opens and refuses an unknown link; 42 registrations and 34 payments before and after, no refund; the background job of 20:30 UTC answered 200 on the new code with no error. Vercel built `main` by itself this time (#459).
- **Not checked on production:** the "Reembolsos" tab and the "Reembolsar" button with a login, and any real refund. Rodrigo does one refund of each kind (card, boleto, Pix); #463 stays open until then.

- **What it is:** an Administrador refunds a paid registration from the panel. Card and Pix go back through Mercado Pago; a boleto goes back through Mercado Pago or by a Pix transfer to a key the person gives on a form reached by a link. A "Reembolsos" tab shows each refund step by step, with what to do next. E-mails and notices at every step. A refunded registration reads "Reembolsada" and cannot be paid again. A refund made directly at Mercado Pago is noticed and recorded.
- **Switch:** `REFUNDS_ENABLED` with `VITE_REFUNDS_ENABLED`, set on Vercel Preview (dev and pull requests) and on Production on 2026-12-15.
- **Database:** migrations `20261215010000_refunds` and `20261215020000_refunds_delete_grant`, applied on `sieamb-dev` and on `sieamb-prod` on 2026-12-15.
- **Tried on dev:** every refunds query against `sieamb-dev`; the browser tests `refunds.spec.ts` on the five browser projects against the preview; one real refund in Mercado Pago's sandbox through the preview (the R$ 30 test card payment of 2026-11-05: returned at once, refund closed, payment `REFUNDED`, a second refund refused). That registration now reads "Reembolsada" on dev, with its refund in the tab.
- **Not tried, only possible with real money:** a refund of a real Pix, of a real boleto and of a real card on production (Rodrigo has one payment of each kind for this), what Mercado Pago answers when the account has no balance, and how long each kind takes to reach the payer.
- **Seen while testing, not from this work:** in about 3 of 150 local browser runs a page stayed on "Carregando…" after a login although the server answered every request. Not reproduced on purpose; the daily run on dev will show whether it is real.

**Release of 2026-12-14** (pull request #458, `d803eee`):

- **Pix** (#456, pull request #457): the Mercado Pago account was verified and has a Pix key. Mercado Pago lists Pix as active for the production account, and the order excludes no payment method, so nothing was built. The site texts and the payment e-mails say "Pix, cartão ou boleto" in the four languages; the pending reminder also names a Pix code generated and not paid. ADR-004, the READMEs, the payments runbook and the personal data inventory were updated.
- **Database:** no change, so no backup was taken.
- **The production build did not start by itself** (#459): ten minutes after the merge Vercel had no deployment for `main`. It was started through Vercel's API for the merge commit.
- **Checked after:** `/version.json` at the merge commit; the public pages, the registration form, login and the panel answer; the new text is in the live site; the order endpoint refuses an unknown token (404); `e2e-preview` on `main` passed.
- **Not checked:** Pix on the Mercado Pago page, the counts of registrations and payments before and after, the background job.
- **Open:** #456 until one real Pix payment is confirmed and refunded (Rodrigo, 2026-12-15); #459.

**Releases of the evening of 2026-12-07** (pull requests #446, `e311926`, and #449, `501e98d`):

- **Panel, Pessoas** (#447, pull request #448, ADR-011 decisions 6 and 7): in the edit form the owner has "Remover" beside each other e-mail, "Tornar principal" beside each confirmed one, and "Adicionar outro e-mail". An address the owner adds counts at once, with no match with the document and no link, and the person is told at the address they log in with. An Administrador who is not the owner keeps the earlier rule. Still refused for everyone: an address with an account of its own or in someone else's list, and one that would put the person twice in a paper.
- **README** (#444, pull request #445): status badges for the workflows the site depends on (CI on `main`, smoke tests against production, the payment background job, the daily run on every browser, DB backup, watchdog and keep-alive).
- **Database:** no change in either release, so no backup was taken.
- **Checked after:** `/version.json` at each merge commit; the pages answer; `account-email-add` refuses a visitor (401). Before #449 the whole suite ran on the five browser projects against dev, started by hand, and the owner's browser test ran against the preview.
- GitHub Actions was down for about four and a half hours that afternoon; the checks of #445 only started when it came back.
- Issue #12 (Rodrigo's own entry on the team page) was closed as not planned, and Rodrigo reversed that on 2026-12-16: the 2027 organization page has a "Equipe de Sistemas" group with him as coordinator and Samuel Araújo Chaves Dias as member (#474).

**Second release of 2026-12-07** (pull request #441, `3dfe369`):

- **Adding an e-mail in Meus dados** (#437, pull request #438, ADR-011 decision 3): "Adicionar outro e-mail" keeps the address as waiting and sends the confirmation link; it counts once the link is used. Refused when the address already counts for someone else. At most three wait at once, five are added per hour, and the person removes one that still waits.
- **Panel** (#435, pull request #436): the form that edits a person's data lists every e-mail of the account, confirmed or waiting.
- **CI** (#439, pull request #440): pull requests, and the push to `main`, run `@smoke` and `@deployed` on Chromium against the deployment. The whole suite on the five browser projects runs once a day against dev (`e2e-nightly.yml`, 06:10 UTC, or by hand) and opens an issue when it fails. Before a release, start it by hand.
- **Vercel is on Pro since 2026-12-07** (#168 closed): Vercel had warned of 90% of the free CDN requests and 75% of the free Active CPU, where projects are paused. On Pro nothing pauses; usage above the monthly credit is charged. `vercel usage` is read weekly.
- **Database:** backup `before-email-added-by-user-2026-12-07` taken and restored by the workflow; migration `20261207020000_email_added_by_user` (one more value in `UserEmailSource`) rehearsed, rolled back, then applied before the merge.
- **Checked after:** `/version.json` at the merge commit; the pages answer; `email-add` and `email-remove` refuse a visitor (401). The form was used on the preview with a test account, later removed.
- **Backlog:** certificates as a subproject, #427 with parts #428 to #434.
- **Open:** #411, #418.

**First release of 2026-12-07** (pull request #424, `3d94732`):

- **Meus dados** (#369, pull request #421): `/<edition>/meus-dados` shows the account next to what was typed in the registration of the edition, each line that differs marked. A name spelled differently is taken into the account with one press; another e-mail or document sends the person to the organisers. Minha área points to it and no longer has the form. The lot of the registration is not shown (the server does not give it to the account yet).
- **A second e-mail confirmed later** (#422, pull request #423, ADR-011 decision 3 amended): an address kept on an account and never confirmed gets a link of the site's own (single use, 24 hours, replaced by the next). Sent by itself at the join of two accounts, from Pessoas ("Enviar link de confirmação") and by the person from Meus dados ("Reenviar link", three an hour). New page `/<edition>/conta/confirmar-email`. The person does not add an address by themselves.
- **Database:** backup `before-email-confirm-2026-12-07` taken and restored by the workflow; migration `20261207010000_email_confirm_link` (two nullable columns and a partial unique index on `user_emails`) rehearsed in a transaction, rolled back, then applied on `sieamb-prod` before the merge.
- **Checked after:** `/version.json` at the merge commit; the public pages, Meus dados and the new page answer; the new actions refuse a visitor (401) and a made-up link (404). Not checked: the link used by hand on production, because no account there holds an unconfirmed second address.
- **Earlier the same day:** Rodrigo pressed "Guardar o e-mail e remover a inscrição não paga" for the pair with two registrations; the audit line, the removed registration and the kept address were confirmed by reading production.
- **Open:** #411 (e2e-preview never starts for a long branch name: keep branch slugs short), #418 (one card for three or more entries of one person, low priority).

**Third and fourth releases, night of 2026-12-06** (pull requests #412 and #415), no migration in either:
- #408: the panel's notice "Mesma pessoa com mais de um e-mail" is one block per person with one row per address, the account's first, and "Guardar na conta" as a button.
- #413: in "Possíveis duplicados", when the account already has a registration and the other side is a second one without an account, the card offers "Guardar o e-mail e remover a inscrição não paga" (soft delete with a reason, address kept) when nothing was paid for it, and no button when it is paid, processing or decided. Found on a real pair on production.
- #416: any confirmed e-mail of an account logs in and recovers the password, with the account's one password (ADR-011, decision 2 rewritten).
- Checked after each: `/version.json` at the merge commit, pages answer, the new actions refuse a visitor. Each was tried on dev or on the preview with test accounts, later removed.
- **Production data, through the panel, by Rodrigo:** the co-author listed under a second address had it kept in the account; the notice is empty now. #371 was closed: that case did not happen. **Still to do there:** the pair with two registrations that led to #413 (one click on its card).
- **Open then:** #369 "Meus dados" (released on 2026-12-07), #411, #418.

**Second release of 2026-12-06** (pull request #405): a person has a list of e-mails (#377, ADR-011) and the panel has a "Possíveis duplicados" tab where an Administrador or the owner joins an account with a registration, or two accounts, with no undo (#370, ADR-012). Backup `before-user-emails-duplicates-2026-12-06` taken and restored by the workflow; migrations `20261206010000_user_emails` and `20261206020000_consolidate_accounts` rehearsed and applied on `sieamb-prod` before the merge. Checked after: `/version.json` at the merge commit, public pages and panel routes answer, the new action refuses a visitor, counts unchanged (23 accounts, 37 registrations, 31 payments, 6 papers), one primary address line per account, background job on time. The data was fixed later the same night (see above).

**Release of 2026-12-06** (pull request #400): the people list of the panel marks accounts whose e-mail was never confirmed and lets an Administrador or the owner send the confirmation link again (#398). The same day the links sent by e-mail went from lasting 1 hour to 24 hours.

**Release of 2026-12-01** (pull request #393): the production backups left the public repository for a private bucket and each one is restored and compared with production, and the account e-mails (sign-up confirmation, new password) go through the outbox with a record and a retry. Some checks of that release were left for the next day: #394.

**Before that release:** testing on a real phone, Rodrigo found that an account could send a paper with nothing but an e-mail. He decided that a person is identified by a document (CPF or passport with its country) at sign-up and on every author line of a paper (ADR-010, issue #342, five parts: #343 to #347). That work went out with the release. The edital says nothing about a document for co-authors: the committee should be told.

**Decided on 2026-11-27, not built:** the review will be blind for the reviewer (#372 to #376, to be recorded in the next free ADR, 013, with the first change).

## What is where

This table is the one place where the state of each part is kept; the README carries a summary and links here. "Live" means switched on and reachable in that environment. It does not by itself mean every path was checked there: what was checked in production after a release is written in the release section below.

| | Production, https://sieamb.org (`main`) | Dev, https://dev.sieamb.org (`develop`) |
|---|---|---|
| Public pages in four languages, two editions | Live | Live |
| Registration form, saved to the database | Live | Live |
| Payment by Pix (since 2026-12-14, production only), card and boleto (Mercado Pago), return page, pay later link | Live since 2026-11-16 | Sandbox |
| E-mails: registration received, payment processing, confirmed, failed, reminders | Live since 2026-11-16 | Live |
| Accounts, Minha área | Live since 2026-11-19 | Live since 2026-11-17 |
| Papers: send, change, withdraw, Meus trabalhos | Live since 2026-11-19 | Live |
| Reviewers: chosen per paper, "Trabalhos para avaliar" | Live since 2026-11-19 | Live |
| Organisers' panel: registrations, papers, people and roles, announcements, requests | Live since 2026-11-19 | Live |
| Notices in the site (bell) | Live since 2026-11-19 | Live |
| Refunds from the panel: Mercado Pago or Pix transfer, "Reembolsos" tab, form of the Pix key | Live since 2026-12-15, no real refund made yet | Live, sandbox |
| A person's list of e-mails; "Guardar na conta" on the panel's notice | Live since 2026-12-06 | Live |
| Panel: "Possíveis duplicados", joining entries of one person | Live since 2026-12-06 | Live |
| Meus dados: the account next to the registration | Live since 2026-12-07 | Live |
| Confirming a second e-mail later (link from the join, the panel and Meus dados) | Live since 2026-12-07 | Live |
| Adding and removing an e-mail of one's own in Meus dados | Live since 2026-12-07 | Live |
| Background job on time, every 10 minutes | Yes since 2026-11-19: the database starts it | Yes: the database starts it |
| Review form, results, blind copy for reviewers, certificates, anais | Not built | Not built |

A part is switched on per deployment by the two variables `VITE_ACCOUNTS_ENABLED` and `ACCOUNTS_ENABLED`; both are set on Vercel Production since 2026-11-19, and the migrations up to `20261206020000` have run on `sieamb-prod`.

## Live in production

- **Site**: `/2027/` (current, 24 to 26 March 2027, online) and `/2025/` (archive); the root goes to the current edition; `/2026/` redirects. pt-BR by default, en, es, zh-CN. Per-edition theme (ADR-001).
- **Content** is files in `packages/frontend/src/data/`: dates, fees (three categories, two lots), thematic areas, team, editais, news, presentation text. All real committee content.
- **Registration**: the form writes to `pre_registrations` (anonymous insert only, nobody reads it from the browser).
- **Payment** (ADR-004): Mercado Pago Checkout Pro with the Orders API, account held by the Empresa Júnior de Engenharia Florestal - UFCG. Card, boleto and, since 2026-12-14, Pix (#456): the account was verified and has a Pix key; the sandbox account has none, so Pix is tried in production only. Fee looked up on the server from the same table the page shows.
- **E-mails** (ADR-005): Resend over SMTP as `inscricoes@sieamb.org`, replies to the committee's Gmail. Every e-mail is first a row in an outbox, sent at once and retried by the background job. Since 2026-12-01 that includes the account e-mails (sign-up confirmation, new password), which used to be sent once with no record (#388). Reminders are on: 1 and 3 days after registering, then 7 days and 1 day before the end of each fee lot, 08:00 to 20:00 only. The Resend plan was upgraded on 2026-11-17.

## The submission system (live on production and dev)

Decisions in ADR-007 (accounts), ADR-008 (the rest), ADR-010 (who a person is), ADR-011 (a person's e-mails) and ADR-012 (joining duplicates).

- **Who a person is** (ADR-010): a CPF, a passport with its country, or both, read the same way in the browser, on the server and in the database. One account per document. Every author of a paper has one; the limits are counted per person; a co-author's place waits for the same e-mail and the same document.
- **Accounts**: create with name, e-mail and document, choose the password after the link in the e-mail (where the document is confirmed or corrected), log in, forgotten password, Minha área with the papers first, the registration, the pay link and the profile. A registration with the same confirmed e-mail joins the account; one under another e-mail with the same CPF or passport is offered and joined by a link sent to that e-mail. Signing up on the way to a page continues to it. Password fields have a show and hide button.
- **Papers**: rules in `submissionRules.json` (window 15/11/2026 to 18/01/2027, up to 5 authors, 3 papers as first author and 5 in any other place, 12 to 15 pages for an article and 4 to 6 for an expanded abstract, PDF or Word up to 10 MB). Authors are one ordered list with name and e-mail; any of them sends the paper; typing a name suggests people already in the system with the e-mail masked. Only whoever sent it changes or withdraws it; the other authors see and download it. The closing date is shown and does not lock; organisers close and reopen by a button.
- **Review**: not blind as built today; blind for the reviewer is decided and not built (#372). Organisers choose one reviewer or more per paper, never one of its authors. A paper with a reviewer is "em avaliação" and locked for its sender. The reviewer has `/:event/avaliacoes` with the file. **The review form is not built.**
- **Panel** `/:event/painel`: registrations (list, search, spreadsheet, manual registration, manual status with a reason, soft delete and restore, reminders one by one or to everyone who owes), papers (authors and their registration, reviewers, file, close and reopen), people and roles, announcements, requests to join a registration to an account. Every action is in `audit_logs`. Whatever is being processed shades its line and says "Processando…".
- **Announcements** to everyone, the registered, the authors, the reviewers or the organisers: recorded, shown in the bell, and e-mailed in the same click for up to 40 seconds, the rest by the background job.
- **Notices in the site**: bell in the top bar and `/:event/notificacoes`.

### Who may do what

| | Dono(a) do site | Administrador | Organizador | Avaliador |
|---|---|---|---|---|
| In the database | `users.is_platform_admin` | `event_members` `ADMIN` | `ORGANIZER` | `REVIEWER` |
| Opens the panel | Yes | Yes | Yes | No |
| Gives and takes roles | All three | Organizador, Avaliador | Avaliador | None |
| Registrations: manual, status, delete, see CPF | Yes | Yes | Sees the list, no documents | No |
| Changes or withdraws someone's paper | Yes | Yes | No | No |
| Chooses reviewers, closes submissions, sends announcements | Yes | Yes | Yes | No |
| Corrects another person's name and institution, sends a new-password e-mail | Anyone | People below them | No | No |
| Changes someone's e-mail or CPF, types a password for them | Yes | No | No | No |

Nobody is shown a role above their own. Roles given to an address without an account wait for that account.

## The release to production

**Done on 2026-11-19**, with Rodrigo's go, after a rehearsal of the twelve migrations on `sieamb-prod` inside a transaction that was rolled back. In order: fresh backup (label `before-submissions-release-2026-11-19`), the twelve migrations, the private bucket `submissions`, the two Vault secrets, the two flags on Vercel Production, pull request #274 merged into `main` (630543a). Checked after: 15 registrations and 9 payments untouched, the 10-minute job answered 200 from sieamb.org, the public pages and the new forms open on desktop and iPhone profile with no error, and nothing was written as a test. Still to do: steps 7 and 8 below, and the one registration with a passport, whose country is stored as BR (unknown) and is to be corrected by hand in the panel. The steps as they were planned:

1. Backup of `sieamb-prod`. One was taken on 2026-11-17 (label `before-submissions-release`); take a fresh one right before the release, since registrations and payments keep arriving.
2. Twelve migrations, `20261117010000_accounts` to `20261119020000_save_submission`. They add, with one exception: `20261119010000_identity_documents` rewrites passport numbers already in `pre_registrations` to upper case without separators (format only). Count the passport registrations on production first: their country is BR, because the form never asked, and is read as "not known".
3. The private storage bucket `submissions`.
4. The two Vault secrets `sieamb_site_url` and `sieamb_cron_secret` on `sieamb-prod`, so the 10-minute job has something to call.
5. `VITE_ACCOUNTS_ENABLED` and `ACCOUNTS_ENABLED` on Vercel Production.
6. Merge, deploy, check the live site without writing test data.
7. Rodrigo creates his account on sieamb.org and it is marked `is_platform_admin`. Without an owner nobody can give Administrador.
8. As owner, Rodrigo gives the roles by e-mail in "Pessoas e papéis": Najara Administrador, Thays Organizador, the reviewers Avaliador. Each person creates their own account with that address and their own document (CPF or passport). No temporary password is needed.

The 43 issues finished on dev close when that pull request reaches `main`.

### Release of 2026-12-06 (pull request #400, `39fb7c2`)

No migrations and no new variables. Before the merge: a backup of production with the label `before-398-2026-12-06`, and the four required checks green. After the merge: `/version.json` showed `39fb7c2`; the public pages, the form, the login and the panel answered; the new action refused a visitor (401); the counts were the same before and after (37 registrations, 30 payments, 22 accounts, 5 papers, 10 roles). Not checked: the new button clicked by hand on production, because no account was left unconfirmed.

What it changed:

- **Pessoas** (#398): "E-mail não confirmado" in red under the person, for everyone who sees the list, and "Reenviar link de confirmação" for an Administrador or the owner (`account-confirm-link`, recorded in `audit_logs`). Whether an e-mail is confirmed is read from Supabase Auth.
- **Links by e-mail last 24 hours** (`mailer_otp_exp`, set on `sieamb-prod` and `sieamb-dev`, not in the code). It was 1 hour, and a person who opened the e-mail two hours later was told the link was no longer valid. 24 hours is the most Supabase allows; the new-password link follows the same setting.

### Release of 2026-12-01 (pull request #393, `c5d14cc`)

No migrations and no new variables. Before the merge: a backup of production with the label `before-release-2026-12-01`, restored and compared by the workflow itself, and one sign-up with a real address on dev whose e-mail was recorded as sent. After the merge: `/version.json` showed the merged commit and the home page answered. Production had 27 registrations, 21 payments, 15 accounts and 3 papers right before.

What it changed:

- **Backups** (#379, #389): encrypted as before, now kept in a private Cloudflare R2 bucket (`sieamb-backups`), not on a public release of this repository. The 24 older files were copied there and removed from the release. The restore steps in the document did not work (nine tables stayed empty); the restore is now `packages/db/scripts/restore.sh`, and the workflow runs it after every backup against a throwaway database and compares every table with production.
- **Account e-mails** (#388): recorded in `outbox_emails`, sent at once, retried by the background job.
- **DMARC** (#392): `sieamb.org` had none; `v=DMARC1; p=none` was added at Cloudflare the same day.
- **Docs**: runbooks (`docs/runbooks/`), the personal data inventory (`docs/personal-data.md`), a link check in CI.

**Not checked yet, in #394:** a backup run from `main` (before Sunday 2026-12-06, when the scheduled one runs), the live site by hand, the counts after, the background job.

## Waiting on Rodrigo

- The checks left from the release of 2026-12-01 (#394). The backup run from `main` has a date: before Sunday 2026-12-06.
- In the Resend dashboard, the two sign-up confirmations a participant reported missing on 2026-11-30 and 2026-12-01: it is the only place that can still say whether they were delivered.
- Paused on 2026-11-19 while the team and the authors use the live site. The owner account is set (step 7). Step 8 is partly done: eight reviewers were given Avaliador by e-mail; Najara (Administrador) and Thays (Organizador) are Rodrigo's to give in "Pessoas e papéis", unless he already did (one other invitation was waiting before the eight).
- The one registration with a passport has its country stored as BR (unknown): correct it in the panel.
- Check in the Resend dashboard that the eight invitations were delivered.
- "Validate the passport number if filled contains the country code" (2026-11-19) was read as "a filled passport requires its country", which is enforced. Confirm that is what was meant.
- The edital says nothing about co-authors' documents; Najara should know the form asks for them.
- Open, low priority: #341 (panel tabs empty for a moment), #328 (hero buttons shift when the fonts arrive), a refusal on screen stays in Portuguese after switching language (not filed).
- One real low-value payment and its refund, and sending the pay link to the people who registered before payments existed (#166). The R$ 30 boleto test and the R$ 70 card test are still to be refunded.
- A boleto paid after its one-day order expires: is it credited? (#167)
- The Vercel plan is Pro since 2026-12-07 (#168); we use 8 functions.
- One real low-value Pix payment on sieamb.org and its refund (#456).
- To confirm, from the hand-over checklist (#229): the edital's limits counted by place in the author list; a paper with a reviewer locked for its sender; "Retirar" taken from organisers together with "Alterar"; one manual reminder per person per day; registering with a CPF does not copy it to the account (logged in, the form now takes the document from the account, ADR-010); no unsubscribe link in announcements and reminders.
- When the committee announces the new schedule: change `closesAt` in `submissionRules.json`.
- Remove `PAYMENTS_NOW` from Vercel Preview: it was for trying lot 1 before 10 November.

## Not built

- The review form (criteria, recommendation, opinions), the committee's decision and results, reviewer certificates (#21).
- Certificates and anais (#22); the ISSN application has not started.
- A screen to issue refunds; the empenho flow; merging two registrations of the same person.
- Knowing when Resend drops an e-mail it had accepted (#261).
- An unsubscribe link.
- A native review of the zh-CN texts, which are machine-drafted (#23).
- The programme: the home page card says "Programação em breve".

## How it runs

Full record in `docs/adr/009-runtime-architecture.md`.

- **Vercel** (team `sieamb`, project `sieamb`, Pro since 2026-12-07): `main` is production, `develop` is dev, every pull request gets a preview. Eight functions under `api/v1/`, logic and tests in `packages/server`.
- **Supabase**, two free projects in sa-east-1: `sieamb-prod` (ref `lmqprlysncmnozjrmrsb`) and `sieamb-dev` (ref `tasvpjomfncmrpdosqwm`, shared by dev, previews, local work and the automatic tests). Postgres, Auth, Storage. Row-level security on every table.
- **Migrations**: hand-written SQL in `packages/db/prisma/migrations`, applied with `DIRECT_URL=<session pooler> npm run migrate:deploy -w @sieamb/db`. Check that the address is the database you mean before running it.
- **Background job**: `POST /api/v1/payments/emails/deliver` with the site's `CRON_SECRET`. The database starts it every 10 minutes (#273), on dev and, since the release of 2026-11-19, on production. `email-sweep.yml` stays as an hourly second line and as the way to start it by hand ("Run workflow").
- **Other scheduled jobs** (GitHub Actions): weekly encrypted backup of production to a private Cloudflare R2 bucket, restored and compared with production on every run (`db-backup.yml`, see `docs/db-backups.md`), keep-alive reads every 4 hours, a watchdog every 6 hours that restores a paused project.
- **Switches**: `VITE_PAYMENTS_ENABLED` (Preview and Production); `VITE_ACCOUNTS_ENABLED` with `ACCOUNTS_ENABLED` (Preview and, since 2026-11-19, Production); `REMINDERS_ENABLED` (Production); `PAYMENTS_NOW` and `SUBMISSIONS_NOW` move the clock on previews only.
- **Secrets**: `.env.local` at the repository root is Rodrigo's vault, never committed. Vercel and GitHub hold their own copies. Nothing secret goes in an issue, a pull request or a migration.
- **Domain**: `sieamb.org` at Cloudflare (registrar and DNS; e-mail routing forwards `inscricoes@` to the committee's Gmail; DKIM and SPF for Resend, DMARC `p=none` since 2026-12-01). The same Cloudflare account holds the R2 bucket of the backups.

## Tests

- Unit and component tests with Vitest: `shared`, `frontend`, `server`, `db` (the last reads the schema and the migration files).
- Browser tests with Playwright, desktop and phone, against a local build and against every Vercel deployment: public pages, a guard against Portuguese leaking into the other languages, and, on dev and previews only, accounts, papers, the panel and notifications.
- The browser tests write to `sieamb-dev` with addresses of their own (`e2e+<run>-…@sieamb.org`), are never mailed, and remove what they created in a step that always runs. Sample data for people to look at: `npm run seed:demo -w @sieamb/e2e` (16 registrations and 5 papers under `demo.*@example.com`).
- Required checks on `develop` and `main`: `quality`, `e2e-smoke`, `e2e-preview` (smoke tests on Chromium since #439; the whole suite runs daily in `e2e-nightly.yml`), `branch-policy`.

## Process

- Every change goes through an issue, even a one-line fix. `feature/<issue>-<slug>` → pull request to `develop` (`Closes #N`) → release pull request `develop` → `main`. Never a direct commit to either.
- Rodrigo admin-merges while he is the only developer.
- A decision that changes how the system is built gets a record in `docs/adr/`, in the same pull request.

## Key links

- Live site: https://sieamb.org · Dev: https://dev.sieamb.org
- Repository: https://github.com/rodrigo-rac2/SIEAmB · Milestones: https://github.com/rodrigo-rac2/SIEAmB/milestones
- Releases: https://github.com/rodrigo-rac2/SIEAmB/pull/274 (2026-11-19), https://github.com/rodrigo-rac2/SIEAmB/pull/393 (2026-12-01) · Hand-over checklist: https://github.com/rodrigo-rac2/SIEAmB/issues/229
- The August 2026 plan, kept as history: `docs/IMPLEMENTATION_PLAN.md`
- Reference site (inspiration): https://engema.org.br/28/
