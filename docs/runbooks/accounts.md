# Accounts and registrations

**Who:** name and institution, any Administrador in the panel. E-mail, CPF, passport and password of someone else's account: the owner only (ADR-010). Anything directly on the database: the owner.

## What is what

- A **registration** (`pre_registrations`) is the form a participant fills in. It has its own e-mail and document and needs no account.
- An **account** (`users`, with its login in Supabase Auth under the same id) is needed to send a paper. One account per CPF or passport.
- A person has a **list of e-mails** (`user_emails`, ADR-011): the one they log in with (primary, the same as `users.email`) and any others that are theirs. A paper, a registration or a saved role under any address of the list is the person's. Any address of the list logs in and recovers the password, always with the account's one password (#416); the site's own e-mails go to the primary.
- A registration is joined to an account by `pre_registrations.user_id`. The person asks for it in Minha área; the request goes to the registration's address or to the organisers (`registration_link_requests`, panel tab "Pedidos").
- The person sees all of this in **Meus dados** (`/<edition>/meus-dados`, #369): the account (name and institution to change, e-mail and a saved document locked, other e-mails, roles in the edition) and, next to it, what was typed in the registration of the edition. A line of the registration that is not what the account says is marked: a name spelled differently can be taken into the account with one press; another e-mail or another document sends the person to the organisers, who fix it in the panel. Minha área keeps the registration, the payment and the question "is it yours?".
- A sign-up that was started and not confirmed leaves a login without a confirmed e-mail, a `users` row without a document, and a row in `signup_documents`. It reserves nothing: the same document can still be used by another sign-up.

## First, read

For the address or the document the person gave, look at: the login in Supabase Auth (confirmed? last sign-in?), `users`, `user_emails`, `signup_documents`, `pre_registrations`, `submission_authors`, and `registration_link_requests`. Write down what each shows before changing anything. People often solve half of it themselves between writing and being answered.

## Changing the e-mail of an account

In the panel, "Pessoas e papéis", as the owner: edit the person and save the new address. This is the action `account-update`, and it:

1. refuses an address another account has, as its login or in its list (`email_in_use`), or one that is already another author of one of the person's papers (`email_in_paper`);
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

## The same person under more than one e-mail

The papers tab shows administrators "Mesma pessoa com mais de um e-mail": one document listed under more than one address. The limits already count them as one, but a paper that lists an address the account does not have stays hidden from the person.

- **The address has no account of its own:** "Guardar na conta" on the notice (`account-email-add`, Administrador or owner). The server accepts it only when a standing paper or a live registration of the edition lists the address with the account's document. The address joins the person's list as confirmed, the audit line is written and the person is told at the address they log in with. The paper shows up for them at once; a registration or a saved role under that address is joined at their next log-in.
- **The owner adds any address:** Pessoas, "Editar" on the person, "Adicionar outro e-mail" (#447, the same `account-email-add`). No match with the document is asked and no link is sent: it counts at once, and the person is told at the address they log in with. Still refused: an address with an account of its own or in someone else's list (`email_in_use`), and one that is another author of a paper the person is in (`email_in_paper`).
- **Taking an address off the list:** the owner only, "Remover" next to the address in Pessoas, in the line or in the edit form (`account-email-remove`). Nothing else is undone: a registration already joined stays joined.
- **Making an address of the list the login:** the owner changes the e-mail of the account to it, as above; "Tornar principal" in the edit form fills the field, and "Salvar" does it. The address left behind is dropped from the list.
- **The address has an account of its own:** nothing is offered here. That is two accounts of one person: join them in "Possíveis duplicados" (below).

## Two entries of one person (Possíveis duplicados)

The panel's "Possíveis duplicados" tab, for Administrador and the owner, lists accounts and registrations without an account that may be one person: same document, same name, or addresses a few characters apart (ADR-012). Nothing about it is shown to the people themselves.

- **Before joining, be sure it is one person.** A name match alone is often a namesake. Compare the documents; when in doubt, ask the person by e-mail or phone. **A join cannot be undone.**
- **An account and a registration:** "Reunir a inscrição à conta". The registration and its payment become the account's, and the registration's address joins the person's list.
- **Two accounts:** choose which one stays ("Manter ..."), normally the one the person logs in with and has confirmed. Everything of the other moves to it, its addresses join the list, and the other account and its login are removed.
- **The person registered twice** (the account has a registration, and there is another one without an account): when nothing was paid for the other one, "Guardar o e-mail e remover a inscrição não paga" removes it as a duplicate and keeps its address in the account. The removed registration stays among the removed ones in Inscrições and can be restored. If a boleto issued for it is paid later, the payment is recorded on the removed registration and no confirmation is sent: look for it there and refund it or move it by hand (see the payments runbook). When the other one is paid, processing or has a decision on it, nothing is offered: deal with it in Inscrições.
- **Refused until fixed by hand:** two accounts both registered in the edition (cancel or remove one registration first); both in the same paper (correct the paper); one reviews a paper of the other (take the assignment off).
- **Namesakes:** "Não é a mesma pessoa" takes the pair off the list for the edition.
- **A wrong join** is repaired by hand from the line in `audit_logs` (`account.consolidate` or `registration.consolidate`), which says what went away and what moved.
- Both addresses get an e-mail saying the entries were joined and which address logs in.
- **When the account that goes away never confirmed its e-mail**, that address is kept on the remaining account as not confirmed: it does not log in and brings nothing with it. It gets a confirmation link by itself at the join (valid 24 hours). To send it again: in Pessoas, "Enviar link de confirmação" next to the address marked "E-mail não confirmado" (`account-email-confirm-link`, #422), or the person presses "Reenviar link" in Meus dados. A new link cancels the one before. If the link answers that the e-mail already has an account, someone created one with it in the meantime: look under Possíveis duplicados.
- **The person adds an e-mail by themselves** in Meus dados ("Adicionar outro e-mail", #437): it waits for its link like the one above, and they can remove it while it waits. "Este e-mail já tem uma conta" means the address is the login or a confirmed e-mail of another account: if it is the same person, join the two under Possíveis duplicados.

## A registration under another address than the account

The person asks to join them in Minha área; a confirmation link goes to the registration's address and expires. If they no longer read that address, the request appears in the panel under "Pedidos" for an Administrador to decide. If the registration's address is one the person really has, keeping it in the account's list (above) joins the registration at the next log-in, with no request. When the person cannot follow the link and the documents do not agree, an Administrador joins the two in "Possíveis duplicados" (above). The open work on this is in #369.

## A wrong CPF or passport

The owner clears or corrects it in the panel (`account-update`). Clearing it lets the person give the right one in Minha área. The author lines of the person's papers follow.

## A forgotten password

Any Administrador can send a new-password link from the panel (`account-password-link`). The owner can set one (`account-password-set`); the person is told it changed, never what it is.
