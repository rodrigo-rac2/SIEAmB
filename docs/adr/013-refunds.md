# ADR-013: Refunds go back through Mercado Pago, or by a Pix transfer when that is not possible

**Date:** 2026-12-15 · **Status:** Accepted, on dev only (`VITE_REFUNDS_ENABLED` / `REFUNDS_ENABLED`) · **Issues:** #463 (#464 to #469)

## Context

Since the release of 2026-11-16 people pay their registration by card, boleto and, since 2026-12-14, Pix (ADR-004). Nothing in the site gave the money back. A refund was made by hand in the Mercado Pago account, the site only learned of it by the notification, and neither the person nor the organisers were told anything.

Mercado Pago's Orders API refunds a whole order with one call (`POST /v1/orders/{id}/refund`, empty body, an idempotency key, up to 180 days after the payment). Where the money lands depends on how it was paid:

| Paid with | Where a refund through Mercado Pago lands |
|---|---|
| Card | The card statement, in the time the issuer takes |
| Pix | The account the Pix came from |
| Boleto | The payer's Mercado Pago account. Someone who has none has to open one to take the money out |

Other event platforms deal with the boleto case by asking the person for the details of a bank account and transferring the money: Even3 takes them when the refund is asked, Sympla sends a form for them after the cancellation (as their help pages describe it). Rodrigo decided on 2026-12-15 to do the same with a Pix key, and that the panel must guide the organisers through every step, with a notice at each one.

## Decisions

1. **Only an Administrador (or the owner) refunds.** An Organizador sees the refunds and their steps, without buttons and without the Pix key. The server refuses the actions for anyone else.
2. **Always the whole payment.** Partial refunds are not offered. One refund stands per payment at a time (a unique index in the database); a second one is possible only after the first was cancelled.
3. **Two routes.**
   - **Mercado Pago**, for every payment. For a card or a Pix it is the only route offered when the refund starts.
   - **Pix transfer**, made by the organisers from their own account to a key the person gives. Offered at the start for a boleto, and for any payment after Mercado Pago refused the refund.
4. **A refund is a row in `refunds`**, with its route, who asked and why, and one of six states:

   | State | Meaning | What the panel offers |
   |---|---|---|
   | `PROCESSING` | Asked of Mercado Pago, not confirmed yet | Check; send the same request again when there was no answer |
   | `FAILED` | Mercado Pago refused; no money moved | Try again, pay back by Pix, cancel |
   | `AWAITING_KEY` | The person was asked for a Pix key | Send the request again, type the key, cancel |
   | `KEY_RECEIVED` | The key is there; the organisers owe the transfer | Correct the key, mark as paid, cancel |
   | `DONE` | The money went back | Nothing |
   | `CANCELLED` | The request was dropped; the registration stays as it was | Nothing |

   Every change of state is a compare-and-swap on the state it came from, so two administrators, or an administrator and a notification, cannot both move the same refund.
5. **The request to Mercado Pago can be repeated safely.** The idempotency key is the refund's id with the number of the attempt. A network failure, a timeout or a 5xx leaves the refund in `PROCESSING` ("no answer"): the next check reads the order, and sending again repeats the same key. Only a refusal (a 4xx that is not a timeout or a rate limit) moves it to `FAILED`, with Mercado Pago's code, and counts a new attempt. "Already refunded" and "refund in process" are read as "look at the order".
6. **The Pix key is given by the person, on a form reached by a link.** The link carries a random token (a UUID) and needs no login, as the pay link does. The person says which kind of key it is (CPF, e-mail, mobile phone, random key); the kind is never guessed. An administrator can type the key instead, for someone who answers by another channel. The key can be corrected until the refund is paid.
7. **The key is kept only while it is needed.** It lives in the refund's row, is shown only to administrators, and is erased, with the token, when the refund is paid or cancelled. The background job erases any that was left behind. It never goes into an e-mail, a notice, a log line or the audit trail.
8. **"Marcar como pago" is a statement by the administrator** that the transfer was made, with a note saying when and how. The site cannot see the organisers' bank account. It cannot be undone.
9. **A refunded registration reads "Reembolsada"** in the panel and in Minha área. It has no pay link, gets no reminders, and a new payment is refused (`registration_refunded`). Someone refunded by mistake, or who wants to come back, is dealt with by the organisers (a manual status, or a new registration). A payment that became `REFUNDED` never goes back to another state, whatever Mercado Pago says later.
10. **A refund made directly at Mercado Pago is recorded too.** When a notification or a re-read shows a payment refunded that the panel did not ask for, a refund row is written as done, marked as made outside the panel, and the same notices go out. The background job re-reads paid orders of the last 180 days, a few every run, each at most every 6 hours, so a refund whose notification never arrived is still noticed. A partial refund made there leaves the registration paid (as before).
11. **Everyone is told at every step.** Administrators of the edition and the owner get an e-mail and a notice under the bell, one per outcome: when a refund was asked and Mercado Pago has not confirmed it yet, when it gets no answer, is refused, is done, when the key is asked and when it arrives, when the Pix is marked as paid and when the request is cancelled. Each e-mail says what the next step is. The person is told when the key is asked, when it arrives, when the money goes back (with where it lands), and when a request they knew of is cancelled. They hear nothing of a refund that was refused before it reached them. What is about a test registration stays among test accounts (ADR-005).
12. **The panel has a tab, "Reembolsos"**, with one card per refund: the steps done, the current one, the ones to come, a box saying what to do now, and only the buttons of that step. The tab's number counts the refunds that wait for an administrator.
13. **Switched on by `VITE_REFUNDS_ENABLED` with `REFUNDS_ENABLED`** (ADR-009, decision 12). Off, the tab, the button and the key form do not exist, and the refund actions answer 404, as any action the panel does not have. The "Reembolsada" state and the refusal of a new payment do not depend on the switch: they follow the payment's state.
14. **Without Mercado Pago's token** (an environment that has none), the Mercado Pago route is refused and only the Pix transfer works. The tab says so.

## Left out

- Partial refunds, and refunds asked by the person in the site. A request arrives by e-mail and an administrator starts it.
- A public refund policy. The committee has not written one; the site only carries out what they decide.
- A limit of attempts on the key form. The token is 122 random bits and the form answers nothing about the person beyond a first name, the amount and the edition.
- Checking that the key belongs to the person. The screen tells the administrator to check the receiver's name at the bank before confirming.

## Consequences

- The organisers no longer need access to the Mercado Pago account to give money back, and the site, the person and the organisers agree on what happened.
- A refund through Mercado Pago needs balance in the Mercado Pago account. When there is none, Mercado Pago refuses and the panel offers the Pix transfer.
- The Pix transfer depends on a person doing it and saying so. Between the transfer and "Marcar como pago" the site still shows the registration as paid.
- A payment or a registration with a refund cannot be erased from the database (the refund holds it), which is what ADR-006 already asks for.
- Who asked, paid or cancelled is kept by account id. If that administrator's account is later joined into another (ADR-012), the tab shows a dash for the name; the audit trail still has it.
- The owner's account at Mercado Pago and the organisers' bank account are outside the site: a wrong amount transferred, or a transfer to a wrong key, is repaired there.
