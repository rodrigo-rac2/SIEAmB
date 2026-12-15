# Payments

**Who:** reading and manual status, any Administrador in the panel. The Mercado Pago account and anything on the database: the owner, with the account holder (the Empresa Júnior de Engenharia Florestal - UFCG) for what only they see.

## How a payment moves

Mercado Pago Checkout Pro with the Orders API: Pix, card and boleto (ADR-004). A registration can have several rows in `payments`, one per attempt. The row keeps the site's `status`, Mercado Pago's own `mp_status` and `mp_status_detail` (the site's `status` is one of `CREATED`, `PENDING`, `APPROVED`, `REJECTED`, `CANCELLED`, `REFUNDED`), the order id `mp_order_id`, and `paid_at`.

The site learns about a payment in two ways: the notification Mercado Pago sends (`/api/v1/payments/webhook/mercadopago`, logged as `mp_webhook_*`), and the background job, which every 10 minutes asks Mercado Pago again about every open payment. A notification that never arrived is therefore repaired by itself within minutes.

## "I paid and the site says I did not"

1. Find the registration in the panel (search by name, e-mail or document) and read its payment state.
2. In `payments`, read the rows of that registration: `status`, `mp_status`, `mp_order_id`, `updated_at`.
3. In the Mercado Pago account, look up the order by `mp_order_id` (or by the payer's e-mail and the amount).
   - Approved there, not here: start the background job ("Payment background job", "Run workflow") and read the row again. If it still does not move, read the function log for `mp_webhook_failed` and the job's answer.
   - Not approved there: the person did not finish, the card was refused, or the boleto has not cleared (it takes up to three working days). The pay link in the registration e-mail still works.
   - Not there at all: they paid somewhere else. Ask for the receipt.
4. A boleto paid after the order expired is the open case #167. Until it is settled, confirm it by hand (below) once the money shows in the account.

## Confirming, exempting or cancelling by hand

In the panel, on the registration: "Alterar situação", with a reason. The values are confirmed, exempt and cancelled (`manual_status`, with `manual_by`, `manual_at`, `manual_reason`). A registration with a manual status is left alone by reminders. Use it for a payment made outside the site, an exemption decided by the committee, or a duplicate.

## The site says paid and the money is not there

Read `mp_order_id` and look the order up at Mercado Pago. A refund made there comes back to the site as `REFUNDED` (a partial refund still counts as paid), by the notification or by the background job. If the two still disagree after a run of the job, write down both states and set the registration's situation by hand, with the reason.

## Reminders

They go 1 and 3 days after registering, then 7 days and 1 day before the end of each fee lot, between 08:00 and 20:00, only where `REMINDERS_ENABLED=true`. From the panel they can be sent one by one or to everyone who owes. Someone who should not be reminded gets a manual status.
