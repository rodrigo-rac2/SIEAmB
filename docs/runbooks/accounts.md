# Accounts and registrations

**Who:** name and institution, any Administrador in the panel. E-mail, CPF, passport and password of someone else's account: the owner only (ADR-010). Anything directly on the database: the owner.

## What is what

- A **registration** (`pre_registrations`) is the form a participant fills in. It has its own e-mail and document and needs no account.
- An **account** (`users`, with its login in Supabase Auth under the same id) is needed to send a paper. One account per CPF or passport.
- A registration is joined to an account by `pre_registrations.user_id`. The person asks for it in Minha área; the request goes to the registration's address or to the organisers (`registration_link_requests`, panel tab "Pedidos").
- A sign-up that was started and not confirmed leaves a login without a confirmed e-mail, a `users` row without a document, and a row in `signup_documents`. It reserves nothing: the same document can still be used by another sign-up.

## First, read

For the address or the document the person gave, look at: the login in Supabase Auth (confirmed? last sign-in?), `users`, `signup_documents`, `pre_registrations`, `submission_authors`, and `registration_link_requests`. Write down what each shows before changing anything. People often solve half of it themselves between writing and being answered.

## Changing the e-mail of an account

In the panel, "Pessoas e papéis", as the owner: edit the person and save the new address. This is the action `account-update`, and it:

1. refuses an address another account has (`email_in_use`), or one that is already another author of one of the person's papers (`email_in_paper`);
2. changes the login, already confirmed, so the person is not sent a link, and keeps the password;
3. changes `users.email`;
4. moves the person's author lines in papers to the new address;
5. writes the audit line and tells the **old** address that the account's e-mail changed.

Done by hand it is the same five steps in the same order, undoing step 2 if step 3 fails. It does **not** change the e-mail of a registration: that is `pre_registrations.email`, which the panel has no action for today. The owner changes it by hand, and registration and payment e-mails then go to the new address.

## An account that was never confirmed

- The panel marks the account "E-mail não confirmado" in Pessoas. An Administrador or the owner sends the link again with "Reenviar link de confirmação" (`account-confirm-link`, #398); the previous link stops working.
- The person can also simply sign up again with the same address: a new link is sent.
- A link lasts 24 hours since 2026-12-06 (it was one hour). That is `mailer_otp_exp` in the Auth settings of each Supabase project, read and changed in the dashboard (Authentication, e-mail provider, "Email OTP Expiration") or through the Management API (`/v1/projects/<ref>/config/auth`). 24 hours is the most Supabase allows, and the same setting covers the new-password link.
- A role given to the address before the account existed stays under "Papéis guardados para quem ainda não tem conta" until the first log-in after the e-mail is confirmed. That is expected, not a fault.
- If they have since created a confirmed account with another address, the unconfirmed one is a leftover. It blocks nothing. To remove it (owner, by hand): confirm it has no confirmed e-mail, no sign-in, no document, no papers and no roles; delete its `signup_documents` row, the login in Supabase Auth, and the `users` row.
- If the address they want is held by such a leftover, remove the leftover first, then change the e-mail.

## A registration under another address than the account

The person asks to join them in Minha área; a confirmation link goes to the registration's address and expires. If they no longer read that address, the request appears in the panel under "Pedidos" for an Administrador to decide. The open work on this is in #369, #370, #371 and #377.

## A wrong CPF or passport

The owner clears or corrects it in the panel (`account-update`). Clearing it lets the person give the right one in Minha área. The author lines of the person's papers follow.

## A forgotten password

Any Administrador can send a new-password link from the panel (`account-password-link`). The owner can set one (`account-password-set`); the person is told it changed, never what it is.
