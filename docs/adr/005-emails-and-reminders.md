# ADR-005: E-mails through an outbox table, a background job, and payment reminders

**Date:** 2026-11-16 · **Status:** Accepted, live on sieamb.org since 2026-11-16 (reminders on since the same day) · **Issues:** #18, #185, #187, #195, #201

## Context

People registered and heard nothing back, and the ones who registered before payments existed never got a link to pay. The site runs on Vercel functions on the Hobby plan: a function has a few seconds to answer, there is no long-running process, and Vercel's own scheduled jobs run at most once a day on that plan. An e-mail sent inside the request that records a payment would be lost whenever the mail server is slow, and two paths (the webhook and the return page) can record the same status at the same moment.

## Decisions

1. **Every e-mail is first a row in `payment_emails`** (an outbox), then delivered. Kinds: `RECEIVED` (registration received, with the pay link), `PROCESSING`, `CONFIRMED`, `FAILED`, `REMINDER`.
2. **Never the same e-mail twice.** Each row has a unique `dedupe_key` (`<payment>:<kind>`, `received:<registration>`, `reminder:<registration>:<n>`, `deadline:<registration>:<date>:<days>`). Recording the same thing again is a no-op.
3. **Delivery is claimed with a compare-and-swap** on `attempts`, with a two-minute lock, so the request that recorded the status and the background job cannot both send. At most six attempts.
4. **What an e-mail says is re-checked at delivery time.** A "payment failed" for a payment that has since been approved, or a reminder for someone who paid in the meantime, is marked `SKIPPED` instead of sent.
5. **A background job every 10 minutes**, started by the database of each site (2026-11-17, #273): `POST /api/v1/payments/emails/deliver` with `Authorization: Bearer <CRON_SECRET>`. It was first started by GitHub Actions (`email-sweep.yml`, cron `*/10`), which in practice ran it about three times a day: a failed e-mail waited hours and an announcement sat in the queue. Now `pg_cron` runs `private.run_background_job()` every 10 minutes and `pg_net` makes the call (migration `20261118010000_background_job_schedule`). The site's address and the secret are in Supabase Vault (`sieamb_site_url`, `sieamb_cron_secret`), set by hand once per database and never in a file; without them the job calls nothing. The function is in the `private` schema, which the REST API does not expose, and nobody but the database owner may run it. Rodrigo chose this over Vercel Cron (once a day on the free plan) and an outside timer (a third party holding the secret). The GitHub workflow stays as an hourly second line and as the way to start the job by hand. Each run re-reads open payments at Mercado Pago, records `RECEIVED` for registrations of the last 24 hours that have none, records the reminders that are due, and delivers the outbox. The endpoint answers with counts only.
6. **`RECEIVED` is sent right after the form is submitted** (`POST /api/v1/registrations/received`), because the browser writes the registration straight to the database and the server would otherwise not know about it. The job is the safety net.
7. **Reminders** for registrations that are not paid, only between 08:00 and 20:00 in Brazil, switched by `REMINDERS_ENABLED=true`:
   - 1 day and 3 days after registering
   - 7 days and 1 day before the end of each fee lot, counted on the Brazilian calendar. The text gives the current fee, the date and the next fee, or says registration is closing when it is the last lot
   - never while a card is under Mercado Pago's review, never after payment, and never within 20 hours of another e-mail to the same person (6 hours for a date reminder, which cannot wait)
   - a boleto that was generated and not paid gets the first two with its own text, and no date reminders
   - one-off notices for other dates will be announcements from the submission system, not part of this schedule
8. **Sender: Resend, over SMTP.** `mailer.ts` uses nodemailer and reads `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_REPLY_TO`, so the provider can be changed with variables only. From `II SIEAmB <inscricoes@sieamb.org>`, replies to the committee's Gmail. The domain is verified at Resend (DKIM and SPF records in Cloudflare).
9. **`inscricoes@sieamb.org` also receives**: Cloudflare Email Routing forwards it to the committee's Gmail, so an answer sent to the address itself is not lost.
10. **Texts in the four languages of the site** (`emailTemplates.ts`), in the language the person registered in. Dates are written day first in every language.
11. **Our own test registrations are never mailed**: `e2e+…@sieamb.org` and the domains reserved for examples.
12. **The account e-mails go through the general outbox too** (2026-12-01, #388): sign-up confirmation, "you already have an account", new password and joining a registration. They used to be sent once, straight from the request, with no row. A participant reported two confirmation links that never arrived and there was nothing to check. Now each is a row of `outbox_emails`, tried right away and retried by the background job. The link stays in the row only until the e-mail leaves. If the row cannot be written, the e-mail is still sent once.

## Consequences

- Up to 10 minutes can pass between a status change and its e-mail when the first attempt fails.
- The job depends on the database's scheduler and on two Vault secrets per database (decision 5) matching the site's address and its `CRON_SECRET`. A restored or new database has neither until someone sets them. The scheduler fails silently; the hourly GitHub run, which turns red when an e-mail could not be sent, is what tells us.
- **An e-mail the sender accepts and then drops is recorded as sent** (#261, seen on 2026-11-17 when the daily limit was reached): nothing on our side notices and nothing is retried. Detecting it needs Resend's webhook or a status check by message id. Not built.
- Reminder dates come from the fee table only. Dates that depend on being an author (the authors' registration deadline) are not covered until the submission system knows who the authors are.
- Resend's free plan allows about 100 e-mails a day. It was used up on 2026-11-17 by the automatic tests mailing the real organisers on dev (#255, fixed), which also stopped production's e-mails for some hours, because dev and production share the account. Rodrigo upgraded the plan the same day. They still share it.
- There is no automated check of a real inbox yet. A specialised service (testmail.app or MailSlurp) was chosen over Gmail for that and is not set up.
- There is no unsubscribe link. A person stops the reminders by paying or by answering the e-mail. Announcements exist since ADR-008 and have none either; each says why the person receives it. Still to decide.
