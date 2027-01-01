import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/stock_hold_tests.blood";

export const stockHold: Workflow = {
  id: "retail.checkout-stock-hold",
  title: "Checkout stock hold",
  industry: "Retail",
  pattern: "Atomic basket reservation",
  summary: "Reserve two distinct stock lines together. Convert both to a permanent allocation before expiry or return both to saleable stock.",
  keywords: "SKU location inventory reservation basket stock allocation expiry checkout",
  owner: "The inventory ledger owns both held quantities and the decision to commit the basket.",
  identity: "Merchant, frozen order revision and unique hold token bound to two distinct location and SKU pairs, quantities and deadline.",
  invariant: "Reserve every requested unit or none. Only committed stock may unlock payment. Expiry and cancellation cannot reclaim a committed allocation.",
  recovery: "Use ledger time. Commit both row mutations, hold revision, timer changes and any outbox notice atomically. On revision conflict reload all rows. Resolve an uncertain commit by token before forwarding a result. Reverse a committed sale with a separate compensating ledger entry.",
  reference: example("CheckoutHoldMachine", "Pure two-line ledger decision with injected balances and time. The adapter locks distinct rows, checks revisions, schedules expiry and publishes committed outbox notices.", file, file, "CheckoutHoldMachine"),
  ...chart("Open", ["Committed", "Unavailable"], [
    ["Open", "Allocate", "Fresh positive token, future deadline and both positive quantities available", "Held", "Reserve both lines and record expiry"],
    ["Open", "Shortfall", "Valid Allocate but either balance is insufficient", "Unavailable", "Report unavailable without touching either row"],
    ["Held", "Allocate", "Identical token, quantities and deadline", "Held", "Ignore replay without extending expiry"],
    ["Held", "Commit", "Matching token and ledger time strictly before deadline", "Committed", "Convert both lines and publish allocation token"],
    ["Held", "Expire", "Token and deadline match and ledger time has reached deadline", "Unavailable", "Restore both quantities then report unavailable"],
    ["Held", "Cancel", "Matching token on uncommitted hold", "Unavailable", "Restore both quantities then report unavailable"],
  ], [
    ["Exact balance", "Allocate Allocate Commit", "Committed", "Deduct once and publish a single non-expiring allocation."],
    ["Second row short", "Shortfall", "Unavailable", "Leave the first row untouched and withhold payment authority."],
    ["At the deadline", "Allocate Expire", "Unavailable", "Reject a same-time commit and restore both balances once."],
    ["Basket abandoned", "Allocate Cancel", "Unavailable", "Return the reserved units without a capture request."],
  ]),
};
