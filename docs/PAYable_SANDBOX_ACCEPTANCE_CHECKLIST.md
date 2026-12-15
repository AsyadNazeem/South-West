# PAYable sandbox acceptance checklist

Complete only after the sandbox configuration, provider account, and temporary callback domain have been approved. Keep `PAYABLE_LIVE_ENABLED` disabled and sandbox email suppression enabled.

1. Run the reviewed local activation procedure with the current temporary HTTPS tunnel origin. Confirm the database identity and review the displayed gateway migration names before typing `APPLY`.
2. Verify the public tunnel reaches only the fixed payment webhook and return paths. Confirm the webhook is acknowledged only after durable evidence storage.
3. Create one specifically approved test checkout. Record its order number and expected payment amount before leaving checkout.
4. Compare the card amount, delivery charge, promotion effects, and LKR total against the server-calculated checkout summary.
5. Verify the pending order, payment and gateway attempt exist and have matching exact amount, currency, invoice reference, sandbox environment and PAYable SDK provenance.
6. Confirm the customer is redirected only to the validated PAYable hosted payment page.
7. Complete an authorized simulated sandbox card payment.
8. Verify the signed server notification was accepted, its duplicate digest is stable, and the acknowledgement matches PAYable's documented format.
9. Verify backend settlement updated payment and invoice accounting only after signature, merchant, amount, currency, order, invoice and provenance checks passed.
10. Verify the browser return remains informational and customer recovery/status views show confirmation only after backend verification.
11. Verify payment status and order payment status agree with the settled payment.
12. Verify invoice payment history and outstanding balance reconcile exactly.
13. Verify the admin payment overview and reconciliation queue expose only sanitized provider data. Confirm recovery is visible only to `payments.update` administrators and only for evidence with no recorded financial conflict.
14. Replay the same signed notification and verify no duplicate invoice entry, payment notification or financial update is created.
15. Verify sandbox email suppression prevented customer, guest and administrator email transports from sending or recording successful delivery.
16. Verify payment settlement did not dispatch or fulfill the order. Delivery processing remains a separate authorized action.
17. Stop sandbox services and unset the temporary `PAYABLE_*` activation flags. Confirm COD checkout still works.

## Test-data side effects

Creating the checkout is expected to create an online order, a pending payment, a gateway attempt, and associated order/invoice records. Existing checkout logic may reserve or decrement inventory and may consume promotion usage. Those business-data effects are not automatically removed when a card payment is cancelled, fails, or is left pending. Do not delete test records, restore stock, or reverse promotion usage without an explicitly reviewed and approved correction procedure. Do not automatically complete refunds or alter financial records.
