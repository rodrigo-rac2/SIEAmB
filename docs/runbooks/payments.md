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

Read `mp_order_id` and look the order up at Mercado Pago. A refund made there comes back to the site as `REFUNDED` (a partial refund still counts as paid), by the notification or by the background job, which re-reads each paid order of the last 180 days at most every 6 hours. Where refunds are switched on, it also appears in the "Reembolsos" tab as made outside the panel, and the person and the administrators are told. If the two still disagree after a day, write down both states and set the registration's situation by hand, with the reason.

## Giving the money back (refunds)

**Who:** an Administrador, in the panel. Only where `REFUNDS_ENABLED=true` with `VITE_REFUNDS_ENABLED=true` (ADR-013).

1. In "Inscrições", find the paid registration and click "Reembolsar". Write the reason. For a boleto, choose how: through Mercado Pago (the money lands in the person's Mercado Pago account) or by Pix transfer.
2. The panel opens the "Reembolsos" tab. Each refund shows its steps and a box, "O que fazer agora". Follow the box.

| The tab says | What it means | What to do |
|---|---|---|
| Aguardando o Mercado Pago | Asked, not confirmed yet | Nothing. The job checks every 10 minutes. "Verificar no Mercado Pago" asks now |
| Aguardando o Mercado Pago, "não respondeu" | The request may or may not have arrived | "Verificar no Mercado Pago", then "Enviar o pedido de novo". The same request is repeated, never a second refund |
| Recusado pelo Mercado Pago | No money moved; the reason is shown | "Tentar de novo" after fixing the cause (usually balance in the Mercado Pago account), or "Devolver por Pix", or "Cancelar o pedido" |
| Aguardando a chave Pix | The person got an e-mail with a link to give the key | Wait. "Reenviar o pedido da chave" after a few days; "Informar a chave" if they answered by another channel |
| Chave recebida: fazer o Pix | The key is shown | Transfer the amount from the organisers' account, **checking the receiver's name at the bank**, then "Marcar como pago" with when and how |
| Concluído | The registration reads "Reembolsada"; the person was told | Nothing |
| Cancelado | The request was dropped; the registration is as it was | Nothing. A new refund can be started |

Things to know:

- A refund through Mercado Pago comes out of the balance of the Mercado Pago account. With no balance it is refused (`cannot_refund_order`): add balance and try again, or pay back by Pix.
- Mercado Pago refunds up to 180 days after the payment.
- "Marcar como pago" cannot be undone, and the site cannot see the bank account: mark only after the transfer.
- The Pix key is erased when the refund is paid or cancelled. It is never in an e-mail or a log.
- A refunded registration cannot be paid again. Someone who comes back registers again or gets a manual status.
- In the logs the steps are `refund_started`, `refund_refused`, `refund_no_answer`, `refund_switched_to_pix`, `refund_key_received`, `refund_done`, `refund_cancelled`; a line ending in `_failed` (`refund_payment_update_failed`, `refund_staff_notice_failed`, `refund_person_notice_failed`, `refund_recheck_failed`) is something to read. In `audit_logs` every action of an administrator is a line with the refund's id.

## Reminders

They go 1 and 3 days after registering, then 7 days and 1 day before the end of each fee lot, between 08:00 and 20:00, only where `REMINDERS_ENABLED=true`. From the panel they can be sent one by one or to everyone who owes. Someone who should not be reminded gets a manual status.
