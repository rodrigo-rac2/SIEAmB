# E-mails

**Who:** reading the panel, any Administrador. Everything else on this page, the owner.

## How e-mails leave the site

Resend over SMTP, as `inscricoes@sieamb.org` (ADR-005). There are three kinds, and they leave different traces:

| Kind | Examples | Where the trace is |
|---|---|---|
| Registration and payment | registration received, payment processing, confirmed, failed, reminders | table `payment_emails` (`kind`, `status`, `attempts`, `last_error`, `sent_at`) |
| Everything else the site announces | paper received, reviewer chosen, account changed, announcements | table `outbox_emails` (`to_email`, `subject`, `status`, `attempts`, `last_error`, `sent_at`) |
| Account e-mails | sign-up confirmation, forgotten password | **no row**. Only the function log on Vercel (`account_email_sent`, `account_email_failed`) and the Resend dashboard |

`status` is `PENDING`, `SENT` or `SKIPPED`. A `PENDING` row is tried again by the background job, up to 6 times, with a 2-minute lock between tries. The job is started by the database every 10 minutes, and by `email-sweep.yml` every hour as a second line.

`SENT` means Resend accepted the message. It does not mean the person's mail server delivered it (see #261 for the case where Resend accepts and then drops).

## "I never got the e-mail"

1. **Which e-mail?** Find the kind in the table above.
2. **Registration, payment or outbox e-mail:** look for the row by the registration (`payment_emails.pre_registration_id`) or by the address (`outbox_emails.to_email`).
   - No row: the event that writes it did not happen. Go back to the registration, payment or paper.
   - `PENDING` with `last_error`: the send is failing. Read the error; see "E-mails are piling up".
   - `SENT`: it left the site. Go to step 4.
3. **Account e-mail:** there is no row to read. Go to step 4. The person can ask for a new confirmation link themselves by signing up again with the same address.
4. **Resend dashboard** (Emails, search by the address): `delivered` means the person's server took it, so ask them to check spam and any filter of their institution; `bounced` or `complained` says why; missing means it never reached Resend.
5. If institutional addresses keep losing mail, check the domain's records (below).

## Sending one again

- **Registration or payment e-mail:** set the row back to `PENDING` with `attempts = 0`; the next run of the job sends it. It goes to the address on the registration (`pre_registrations.email`), so correct that first if it is wrong.
- **Outbox e-mail:** the text is erased from the row once sent, so the row cannot be sent again. Repeat the action that wrote it (for example, save the change again in the panel).
- **To start the job now:** Actions, "Payment background job", "Run workflow".

## E-mails are piling up

1. Count `PENDING` rows in both tables and read `last_error`.
2. Authentication errors: the SMTP password on Vercel (`SMTP_PASS`) no longer matches the Resend key. Create a key in Resend, set it on Vercel Production, redeploy.
3. Quota errors: dev and production share one Resend account and its daily limit (#261). Wait for the reset or raise the plan; the rows stay `PENDING` and go out by themselves.
4. Nothing is sent and there is no error: the job is not running. Check the `cron.job_run_details` of `sieamb-prod`, then run `email-sweep.yml` by hand.
5. A row that reached 6 attempts stops being tried. After the cause is fixed, set `attempts` back to 0.

## The domain's records

`sieamb.org` is at Cloudflare. For Resend it needs the DKIM key at `resend._domainkey` and the MX and SPF records of `send.sieamb.org`, exactly as the Resend dashboard lists them under Domains, where the domain must read "verified". A DMARC record at `_dmarc.sieamb.org` is expected by many institutional mail servers; on 2026-12-01 there was none.
