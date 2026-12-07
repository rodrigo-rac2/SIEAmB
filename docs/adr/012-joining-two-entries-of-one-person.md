# ADR-012: Possible duplicates are joined in the panel, and it cannot be undone

**Date:** 2026-12-06 · **Status:** Accepted · **Issues:** #370 (built on #377, needed by #371)

## Context

The same person ends up twice in the system: an account made with a mistyped address and a registration paid under the right one, or two accounts, one per address. ADR-007 and ADR-010 join a registration to an account when the documents agree and the person follows a link; nothing joined two accounts, and nothing caught a pair whose documents do not agree (a typo, or a registration from before the document was asked). ADR-011 gave a person a list of addresses, which is what lets one account take over the other's address instead of losing it.

Rodrigo decided on 2026-11-27 that nothing about duplicates is shown to the people themselves: an offer to "join your other account" made by name tells a stranger that an account exists. Other systems agree (OJS: "merge users" is for administrators, moves everything, cannot be undone).

## Decisions

1. **A tab in the panel, "Possíveis duplicados", for Administrador and the owner.** Not for Organizador or Avaliador, who do not see documents: the tab is not offered and the server refuses. No screen or answer outside the panel says a possible duplicate exists.
2. **What is listed.** Pairs with an account on at least one side: two accounts, or an account and a live registration of the edition that no account has. Two registrations without an account are not paired, since there is no account to join them to. A pair is listed when one of these holds, and the line says which:
   - the same CPF, or the same passport (and country, or a country that was never asked);
   - the same name without case, accents, punctuation and extra spaces, when it has more than one word;
   - addresses at most two characters apart, both at least eight characters long, among every address of each side.
   A registration under an address that the account already has is not listed: it is joined by itself at the next log-in (ADR-011).
3. **"Não é a mesma pessoa" dismisses the pair** for the edition (`duplicate_dismissals`, with who and when), so namesakes stop being listed.
4. **"Consolidar" joins the two, in one database step, all or nothing.**
   - Two accounts (`consolidate_accounts`): the administrator chooses which one stays. Papers, registrations, roles, review assignments, notices and news move to it. Roles and assignments both already had are kept once. The addresses of the account that goes become addresses of the one that stays, marked `CONSOLIDATED`, confirmed as they were: an address that was never confirmed is kept for the record and claims nothing (ADR-011, decision 3). The account that stays keeps its own name and document and takes what it lacked (document, institution, phone, Lattes, ORCID). Author lines written with the other account's document get the document that stays, so the person's places still agree with the account (ADR-010, decision 9).
   - An account and a registration (`consolidate_registration`): the registration becomes the account's, and its address joins the account's list as confirmed, unless someone already holds it.
5. **It cannot be undone** (Rodrigo, 2026-12-06). There is no "undo" in the panel and no waiting period. The screen says so, shows what will move, and asks twice. The line in `audit_logs` records which account went away, its addresses and the count of what moved, with the document masked (ADR-010, decision 10).
6. **The account that goes away is removed, with its login.** #370 asked for a soft delete (ADR-006); `users` has no such mark, and a login left behind would keep an address taken and a password working for an account with nothing in it. The record of what it was is the audit line. Its sign-up data waiting for a confirmation is discarded.
7. **Refused, with nothing written:**
   - both sides have a live registration in the same edition (stricter than #370's "with a payment": two live registrations of one account are not allowed by the database either way, so one is cancelled or removed by hand first);
   - the two sides are in the same paper, or one reviews a paper the other is in: joined, the person would be twice in a paper or would review their own;
   - the account that would go away is the owner's, or the account of whoever is asking;
   - the registration already has an account.
   The card never offers what would be refused for this reason (#413). When the account already has a registration and the other side is a second registration without an account, that is one person registered twice, and the card offers instead:
   - **nothing paid for the second one** (no payment approved or on its way, no decision of the organisers on it): "Guardar o e-mail e remover a inscrição não paga". The registration is removed as a duplicate (soft delete, ADR-006: it can be restored, and its pay link and reminders stop) and its address joins the account's list. This one can be undone, so the screen does not say otherwise;
   - **anything else**: no button, and a line sending the administrator to the registrations tab, where money already received is dealt with by hand.
8. **Who over whom follows ADR-008, decision 9a**, on both accounts: the owner for anyone, an Administrador for themselves and for people who are neither administrators nor the owner. A pair the viewer may not join is still listed, saying only the owner can.
9. **Both addresses are told** by e-mail that the entries were joined and which address logs in from now on.

## Consequences

- The repair of #371 and of any later case is a click for an administrator, with the address kept, instead of a change made by hand in the database.
- A wrong join is repaired by hand: the audit line says what moved. This is the price of decision 5, accepted because a join is rare and looked at twice.
- The list is computed on each visit over every account and the edition's registrations, pair by pair. With a few hundred people it is immediate; with several thousand it would need an index by name and document.
- Name matches list real namesakes. They are dismissed once and stay dismissed.

## Built

- Migration `20261206020000_consolidate_accounts` (table of dismissed pairs, the two functions), with its assertions in `packages/db/prisma/checks/`.
- Server: `duplicates`, `duplicate-dismiss`, `duplicate-consolidate` and `duplicate-keep-email` in the admin function; the matching rules in `packages/server/src/admin/duplicates.ts`.
- Panel: the tab at `/painel/duplicados`, with the count on it.
