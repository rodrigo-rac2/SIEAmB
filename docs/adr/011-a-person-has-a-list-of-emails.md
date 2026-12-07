# ADR-011: A person has a list of e-mails

**Date:** 2026-12-06 · **Status:** Accepted · **Issues:** #377 (needed by #370, #371)

## Context

ADR-010 made the document say who a person is, but a person was still found by one address: the one of the account. Real people have two (the university's and a personal one), and whoever sends a paper types whichever they know. On production a co-author had an account under the personal address and was listed in a paper under the university one, with the same CPF. The limits counted them as one (ADR-010, decision 8), the panel showed "the same person under more than one e-mail", and the paper stayed hidden from the person, since a co-author's place waits for the e-mail and the document together (ADR-010, decision 9). The only fix was to change the address in the paper, and lose the other one.

The same loss stood in the way of joining two accounts of one person (#370) and of repairing an account made with a mistyped address (#371): Rodrigo decided on 2026-11-27 that a person can have more than one e-mail, and on 2026-12-02 that nothing is repaired by hand until the addresses can be kept.

## Decisions

1. **A table of addresses per person.** `user_emails`: the account, the address in lower case, whether it is the primary one, when it was confirmed, where it came from (`SIGNUP`, `CONSOLIDATED`, `ADDED_BY_ADMIN`, `ADDED_BY_USER`) and who added it. Server only, row-level security on with no policy.
2. **Exactly one primary address: the login.** It is the same as `users.email`, kept in step by a trigger on `users` (a new account gets its line; a change of address moves it). The login service has one address per login, so the password is the account's and every e-mail the site sends on its own goes to the primary. **Any address that counts logs in and recovers the password** (#416, Rodrigo, 2026-12-06): the screen asks the login service first, and for an address that is not a login the server checks the password against the account that holds it (`account/login`) and answers with the session, or with the same refusal an unknown address gets. A recovery link asked with a second address is made for the account and sent to the address typed.
3. **An address counts when it is the primary or was confirmed.** An unconfirmed second address is kept for the record and claims nothing: no paper, no registration, no role. Otherwise a mistyped address that is really someone else's would hand that person's places to the wrong account. **It can be confirmed later with a link of the site's own** (#422, Rodrigo, 2026-12-07): the login service's link needs a login, and the join that leaves such an address removes that login. The link goes to the address itself, holds a token of which only the hash is kept (`confirm_token_hash`, `confirm_sent_at`), is valid for 24 hours and is replaced by the next one. Opening it, with or without a session, makes the address count, and the account is told at its login address. It is sent by itself at the join, by an Administrador from the list of accounts (same who over whom, written to `audit_logs`), and by the person from Meus dados (three an hour per address). When someone else holds the address by then, the link is refused and the pair shows among the possible duplicates. **The person also adds an address by themselves in Meus dados** (#437, Rodrigo, 2026-12-07): it is kept unconfirmed (`ADDED_BY_USER`), gets the same link, and counts only once the link is used. It is refused when the address already counts for someone else, since that is two accounts of one person and those are joined in the panel. At most three addresses of an account wait at once and five are added per hour, so the form cannot be used to mail strangers. The person takes off an address that still waits; one that counts is still only taken off by the owner (decision 7).
4. **No two people share an address that counts**, by a unique index over those lines only. This departs from "unique across the table" in #377 on purpose: an unconfirmed line does not keep the real holder of that address from creating an account with it.
5. **Everything that finds a person by e-mail looks in the list:**
   - a co-author's place: a line under any address of the account is a line of the account, still together with the document (ADR-010, decision 9 otherwise unchanged);
   - the edital's limits: each author is counted by the line and by every address of the account behind it;
   - a registration made with any of the addresses is joined at the next log-in, and a saved role given to any of them is applied;
   - "is this author registered" in the panel, the name suggestions (one row per person, shown under the login address), announcements under the bell, and giving a role to an address;
   - sign-up with an address that is in someone's list creates nothing: the mailbox gets the same "you already have an account" message as for an address already in use.
6. **An Administrador keeps an address in an account from the panel's notice.** The action is offered on "the same person under more than one e-mail" for an address that has no account of its own, and the server accepts it only when a standing paper or a live registration of the edition lists that address with the account's document. That match plus the administrator's decision is what confirms it (Rodrigo, 2026-12-06): no link is sent to the address. Who over whom follows ADR-008, decision 9a. It is written to `audit_logs` and the person is told at the address they log in with. **The owner keeps any address** (Rodrigo, 2026-12-07, #447): from the edit form in Pessoas, with no match asked and no link sent; it counts at once, the audit line carries `byOwner`, and the person is told the same way. Decision 8 and the refusal of an address that shares a paper with one the person already has apply to the owner too.
7. **Only the owner takes an address off the list or changes which one is the login**, the same power as changing someone's e-mail. Both are offered in the edit form in Pessoas (#447): "Remover" beside each address, confirmed or waiting, and "Tornar principal" beside each confirmed one, which fills the e-mail field for the owner to save. Changing the login to an address already in the person's list makes that one the primary; the address left behind is dropped, as before.
8. **An address with an account of its own is not kept this way.** That is two accounts of one person, joined in the panel (#370), which moves everything and keeps the address as `CONSOLIDATED`.

## Consequences

- A person never has to choose which address to give, and nothing typed for them is thrown away to make the data agree.
- Two reads instead of one where an account is found by address (the list, then the account). The lists are small.
- A second address logs in with the account's password. Nothing says which address is the login before the right password is given; after it, the session is the account's and shows its primary address.
- The notice in the panel only goes away for a pair once the address is kept, the paper is corrected or the accounts are joined: it stays the place where an administrator sees that someone is listed in two ways.
- `users.email` stays for now. Code that only needs the login address keeps reading it.

## Built

- Migration `20261206010000_user_emails` (table, indexes, trigger, one primary line per existing account, `search_people` per person), with its assertions in `packages/db/prisma/checks/`.
- Server: `findAccountsByEmail` and the panel's account reads go through the list; `account-email-add` and `account-email-remove` in the admin function.
- Panel: "Guardar na conta" on the notice of the papers tab; the other addresses under each person in the people tab, with "Remover" for the owner.
