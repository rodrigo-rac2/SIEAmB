# Personal data: what the site holds and what follows from it

A working inventory for whoever maintains the site (#381). It describes what is stored today, read from the schema and the code. It is not legal advice: the points under "Open" need a decision by the organisation, and some of them a lawyer or the university's data protection officer.

## Who answers for the data

- The **organising committee of the SIEAmB** (UFCG, graduate programme in Engineering and Natural Resource Management) decides why and how the data is used. Under the LGPD that is the controller's role.
- **Rodrigo** maintains the site and is today the only person with access to the database, the hosting and the secrets.
- The companies below process data on the site's behalf.

## What is stored

| Data | Whose | Where | Why it is asked |
|---|---|---|---|
| Name, e-mail, CPF or passport with its country, institution, category, modality, language, moment of consent | Everyone who registers | `pre_registrations` | To register the person, charge the right fee, issue the certificate |
| Name, e-mail, CPF or passport with its country, institution, Lattes, ORCID, phone (when given) | Everyone with an account | `users`; the login (e-mail, password hash, sign-in times) in Supabase Auth | To identify the person: one account per document (ADR-010) |
| E-mail with the document given at a sign-up not yet confirmed | People who started a sign-up | `signup_documents` | To put the document on the account when the link is opened |
| Name, e-mail, CPF or passport with its country of every author | Authors and co-authors, with or without an account | `submission_authors` | To count the limits of the edital per person and to show a co-author their paper |
| The paper: title, abstract, keywords, the file and the name the author gave it | Authors | `submissions`; the file in the private Storage bucket `submissions` | The review and the anais |
| Who reviews which paper | Reviewers | `submission_reviewers` | The review |
| Roles and invitations by e-mail | Committee and reviewers | `event_members`, `event_member_invites` | Access to the panel |
| Payments: amount, state, Mercado Pago's order id and a trimmed copy of the order (states and amounts, no payer data) | Everyone who starts a payment | `payments` | To know who paid. No card number is ever seen or stored by the site |
| Refunds: amount, reason, who asked and who acted, Mercado Pago's code when it refuses. For a refund by Pix transfer, the **Pix key** the person gives (a CPF, an e-mail, a phone or a random key), erased when the refund is paid or cancelled | People who are refunded | `refunds` | To give the money back and to know who did what (ADR-013). The key is shown only to administrators and never goes into e-mails, notices, logs or the audit trail |
| E-mails sent: kind, state, time; for the outbox also address and subject (the text is erased once sent) | Everyone who is e-mailed | `payment_emails`, `outbox_emails` | To send once and to retry |
| Requests to join a registration to an account | The person asking | `registration_link_requests` | To decide the request |
| Notices shown in the site, with small details such as a paper's title | Account holders | `notifications` | The bell |
| Who did what in the panel, with the e-mail of the account acted on | Organisers and the people acted on | `audit_logs` | To answer "who changed this, and when" |
| Counters against abuse, keyed by a hash, never by a readable address | Anyone using the forms | `rate_limit_hits` | To limit repeated attempts |

Public pages also name the committee and speakers, with photo and affiliation, as content files in the repository. That is published on purpose and is not part of this inventory.

## Where copies exist outside the database

| Place | What it gets |
|---|---|
| **Supabase** (database, login, files; region sa-east-1, São Paulo) | Everything above |
| **Vercel** (the site and its functions) | Requests in transit and the function logs. The logs are meant to carry event names and ids, not documents; check a new log line against that before merging it |
| **Resend** (e-mail) | Address, subject and text of every e-mail sent |
| **Mercado Pago** (payment) | What the payer types there: name, e-mail, document, card or boleto data, or the Pix payment. The account is held by the Empresa Júnior de Engenharia Florestal - UFCG |
| **Cloudflare** (domain; forwards `inscricoes@sieamb.org` to the committee's Gmail; private R2 bucket for the backups) | The replies people send. The weekly backup of production, encrypted before it leaves GitHub Actions (see [db-backups.md](db-backups.md)) |
| **The committee's Gmail** | Those replies, and the notices the site sends to organisers |
| **Spreadsheets exported from the panel** | Whatever the organiser who exported them keeps on their computer |

## Who sees what, in the site

- **Nobody reads a table from the browser.** Row-level security is on for every table; the registration form can only insert. Everything else goes through the server functions, which check the role first.
- **Documents** (CPF, passport) of a registration or of an author are shown to Administrador and to the owner only. Organizador sees the lists without them (ADR-008, ADR-010).
- **Only the owner** changes someone's e-mail or document, or sets a password.
- **Reviewers** see the papers given to them. Today that is the file as sent, with the authors; a copy without authors is decided and not built (#372).
- **Files** of papers are in a private bucket and are handed out by the server through short-lived links.

## How long it is kept

Nothing is erased automatically today. Deleting a registration or a paper in the panel marks it as deleted, with who and why, and it can be restored (ADR-006). Really erasing a person's fields for a privacy request is foreseen in ADR-006, decision 6, and is done by hand by the owner.

## When a person asks

| They ask to | What is done |
|---|---|
| Know what the site holds about them | The owner reads the rows by their e-mail and document in the tables above and answers |
| Correct their data | Name and institution: an Administrador in the panel. E-mail or document: the owner (accounts runbook, `docs/runbooks/accounts.md`, #380) |
| Stop receiving reminders | An Administrador sets the registration's situation by hand; announcements stop when the registration is deleted |
| Be removed | Before paying: delete the registration in the panel (a mark). To erase for good: the owner clears the personal fields by hand and keeps the payment record, as ADR-006 says. A paid registration and a paper under review are first settled with the committee |

Answer through the committee's address, and note the request and what was done in `HISTORY.md` without the person's name or document.

## Secrets

- They live in three places: `.env.local` on Rodrigo's computer, Vercel's environment variables, and GitHub Actions secrets. Never in the repository, an issue or a pull request.
- The ones that open personal data: the Supabase service-role keys and database addresses, the backup passphrase, the Resend key, the Mercado Pago access token.
- Rotate one when someone who had it leaves, when it may have been pasted somewhere, and after an incident: create the new value at the provider, set it in the three places, redeploy, revoke the old one.

## If something leaks

1. Stop it: revoke the key or close the access.
2. Write down what was exposed, whose, since when, and how it was found.
3. Tell the committee the same day. The LGPD asks the controller to tell the authority (ANPD) and the people affected when the incident can bring them relevant risk or harm; that decision is the committee's.
4. Record it in `HISTORY.md` and open an issue for what has to change.

## Open

These are not decided, and the page should change when they are:

- **No privacy notice on the site.** The registration form asks for consent in one sentence; there is no page saying who the controller is, what is kept, for how long, and how to ask.
- **No contact named for data requests** (the "encarregado" of the LGPD). UFCG may already have one.
- **No retention period.** How long registrations, documents and papers are kept after the event, and what the anais need for good.
- **Co-authors' documents** are given by whoever sends the paper, not by the co-authors themselves, and the edital does not mention it.
- **One person holds every access.**
