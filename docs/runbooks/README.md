# Runbooks

Step-by-step pages for the operations that are done by hand. Each one says who may do it. They describe what exists today; when a step changes, change the page in the same pull request.

| Page | When to open it |
|---|---|
| [E-mails](emails.md) | Someone says an e-mail never arrived, or e-mails are piling up |
| [Accounts and registrations](accounts.md) | A wrong e-mail, an account that was never confirmed, a registration under another address |
| [Payments](payments.md) | Someone paid and the site does not show it, or the reverse; giving money back |
| [Release and rollback](release.md) | Taking `develop` to production, and going back |
| [Database backups and restore](../db-backups.md) | Losing data, or rebuilding a database |

## Rules that hold for all of them

- **Read before writing.** Look at the rows first, with a read-only query, and write down what they show.
- **Production is `sieamb-prod`** (ref `lmqprlysncmnozjrmrsb`); dev is `sieamb-dev` (ref `tasvpjomfncmrpdosqwm`). Check which one an address points at before running anything.
- **One person's data at a time.** A fix touches the rows of the person it is about and nothing else.
- **The panel first.** If the organisers' panel has the action, use it: it checks what a hand-written query forgets, and it writes the audit line. A direct change to the database is for what the panel cannot do, by the owner, and it is recorded in `.claude/context/HISTORY.md`.
- **No personal data in issues, pull requests or commit messages.** The repository is public. Write "a participant", not a name, an address or a document number.
- **Secrets** stay in `.env.local` (Rodrigo's), Vercel and GitHub Actions. Never paste one into a page here.

## Who is who

| Role | Who | What only they do |
|---|---|---|
| Owner of the site (`users.is_platform_admin`) | Rodrigo | Changes an e-mail or a document on someone's account, sets a password, gives Administrador, anything directly on the database, releases |
| Administrador | The committee's coordinator | Registrations (manual, status, delete), papers, roles below their own |
| Organizador | Committee members | Reviewers, announcements, closing submissions |

Today only the owner can do what is marked "owner" below. A second person with access to Supabase, Vercel and the secrets is an open need, not a solved one.
