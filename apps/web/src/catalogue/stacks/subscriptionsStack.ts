import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Software subscriptions";
const file = "apps/demo/tests/stacks/subscriptions_stack_tests.blood";
function ref(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function stripe(path: string, title: string, section: string, rule: string, boundary: string): Authority {
  return { publisher: "Stripe", title, url: "https://docs.stripe.com/" + path, section, rule, boundary };
}

export const subscriptionsMachines: Workflow[] = [
  {
    id: "subscriptions.paid-start", industry, title: "First subscription payment activation", pattern: "Initial subscription status",
    summary: "Observe the first automatic billing cycle until the subscription activates or the initial payment opportunity expires.",
    keywords: "Stripe Billing e-commerce charge_automatically incomplete incomplete_expired active subscription",
    source: stripe("billing/subscriptions/overview","Subscriptions overview","Subscription lifecycle · Handle the invoice and Confirm payment",
      "For immediate automatic collection, first payment can leave a subscription incomplete. Successful payment activates it. After an unpaid initial window of 23 hours Stripe moves it to incomplete_expired.",
      "One subscription with immediate payment and no trial. Excludes send_invoice, deferred methods and renewals. The provider status, not a local timer, determines expiry."),
    owner: "The billing observer reads current subscription state. Stripe owns activation and expiry.",
    identity: "Pin connected account, live or test mode, customer, subscription and original invoice. Confirm the intended product and collection method.",
    invariant: "Incomplete and expired starts never activate this cycle. An active observation still needs the matching paid invoice.",
    recovery: "Retrieve the original subscription after delayed events. Never reuse expired evidence for another subscription. Refer unsupported states to billing review.",
    ...chart("Awaiting", ["Active","Expired","Held"], [
      ["Awaiting","Incomplete","First payment pending","Awaiting","Wait without granting access."],
      ["Awaiting","Active","Provider confirms active","Active","Return the subscription ID."],
      ["Awaiting","Expired","Provider reports incomplete_expired","Expired","Close the start attempt."],
      ["Awaiting","Other","Outside the selected billing profile","Held","Refer for review."],
    ], [
      ["Authentication completes","Incomplete Active","Active","Only report activation."],
      ["Missed first payment","Incomplete Expired","Expired","No entitlement."],
      ["Unsupported status","Other","Held","Do not assume payment."],
    ]),
    reference: ref("PaidStart","Tests a preselected automatic subscription and rejects another subscription’s status."),
  },
  {
    id: "subscriptions.billing-receipt", industry, title: "Invoice payment status observation", pattern: "Recoverable invoice classification",
    summary: "Follow the same invoice through open, uncollectible, paid or void observations, including a later payment after write-off.",
    keywords: "Stripe invoice draft open uncollectible paid void invoice.paid payment_succeeded",
    source: stripe("invoicing/overview","Invoicing overview","Invoice statuses and Paid invoices",
      "An uncollectible invoice can later become paid or void. A paid invoice need not correspond to a successful PaymentIntent.",
      "A local forward projection of authenticated snapshots. Paid is an invoice status only. Reversals, credits and disputes require separate handling."),
    owner: "Stripe owns invoice state. The merchant records the verified invoice reference.",
    identity: "Pin the invoice ID, customer, account, mode, currency and exact subscription period. Reject another invoice even when the amount agrees.",
    invariant: "Only paid supplies the invoice ID. Never equate open or uncollectible with paid. An older draft cannot undo a later observation.",
    recovery: "Use events as refresh triggers. Read the current invoice and retain prior evidence. If the parent case closed, evaluate a late payment under a fresh decision.",
    ...chart("Watching", ["Paid","Void"], [
      ["Watching","Draft","Draft only","Watching","Keep waiting."],
      ["Watching","Open","Finalised invoice awaiting payment","Outstanding","Track the unpaid invoice."],
      ...["Watching","Outstanding","WrittenOff"].flatMap((from): Workflow["edges"] => [
        [from,"Paid","Matching invoice paid","Paid","Emit the invoice reference once."],
        [from,"Void","Invoice void","Void","Close without positive evidence."],
      ]),
      ...["Watching","Outstanding"].map((from): Workflow["edges"][number] =>
        [from,"Uncollectible","Invoice marked uncollectible","WrittenOff","Retain the record for later status changes."]),
    ], [
      ["Open then paid","Draft Open Paid","Paid","One paid receipt."],
      ["Already paid","Paid","Paid","No intermediate state required."],
      ["Already void","Void","Void","No activation."],
      ["Void after opening","Open Void","Void","Keep the original reference."],
      ["Recovered payment","Open Uncollectible Paid","Paid","Retain the same invoice."],
      ["Written off then void","Uncollectible Void","Void","No automatic collection attempt."],
    ]),
    reference: ref("BillingReceipt","Tests forward invoice classification, a later paid observation and wrong invoice rejection."),
  },
  {
    id: "subscriptions.cancellation-window", industry, title: "Scheduled subscription cancellation", pattern: "Fixed paid-through horizon",
    summary: "Keep the current paid period separate from a pending cancellation and from confirmed immediate cancellation.",
    keywords: "Stripe cancel_at_period_end customer.subscription.deleted updated cancellation resume period end",
    source: stripe("billing/subscriptions/cancel","Cancel subscriptions","Cancel at the end of the current billing period, Identify cancellation events and Stop a pending cancellation",
      "A cancellation scheduled for period end can be reversed before the boundary. An update can schedule cancellation. A deleted event indicates actual cancellation.",
      "One fixed paid period. Expired closes only the local access window. A later renewal needs independent evidence. Custom dates and multi-period schedules are excluded."),
    owner: "Stripe supplies cancellation evidence. The product service bounds access to the current paid period.",
    identity: "Pin account, subscription, one item and period boundary. Validate the current resource before applying a scheduled or reversed cancellation.",
    invariant: "Scheduling alone does not terminate the current period. Removing a pending cancellation cannot extend the original deadline.",
    recovery: "Restore the absolute boundary and refresh current subscription status. A late resumption cannot reopen a closed period. Reconcile the next cycle independently.",
    ...chart("Current", ["Expired","Cancelled"], [
      ["Current","AtEnd","Cancellation scheduled for period end","Scheduled","Keep the original boundary."],
      ["Scheduled","Resumed","Schedule removed before the boundary","Current","Keep the same paid period."],
      ...["Current","Scheduled"].flatMap((from): Workflow["edges"] => [
        [from,"Deleted","Actual cancellation confirmed","Cancelled","Withdraw this contribution."],
        [from,"Boundary","Paid period reached","Expired","End this period locally."],
      ]),
    ], [
      ["Reversed schedule","AtEnd Resumed Boundary","Expired","Require fresh renewal evidence."],
      ["Schedule runs out","AtEnd Boundary","Expired","Do not extend access."],
      ["Immediate cancellation","Deleted","Cancelled","Withdraw without waiting."],
      ["Earlier cancellation","AtEnd Deleted","Cancelled","Use actual cancellation."],
    ]),
    reference: ref("CancellationWindow","Tests the exact deadline, pre-boundary reversal and confirmed deletion with a trusted clock."),
  },
  {
    id: "subscriptions.entitlement-list", industry, title: "Customer feature entitlement scan", pattern: "Complete feature membership scan",
    summary: "Search the customer’s active entitlements for an exact feature while validating pagination and customer identity.",
    keywords: "Stripe Entitlements customer feature lookup_key starting_after pagination has_more",
    source: stripe("api/entitlements/active-entitlement/list","List all active entitlements","Parameters · customer and starting_after, Response and Returns",
      "The list is customer-scoped. Each entitlement identifies a feature. The last object ID can be passed as starting_after to continue the traversal.",
      "Local policy completes the scan before deciding. Customer entitlements alone cannot attribute a feature to a particular subscription. Require a verified product mapping and an unambiguous source."),
    owner: "The product access service owns the scan generation. Stripe supplies customer-level active entitlements.",
    identity: "Pin account, customer, mode, feature ID and generation. Bind each read to its requested cursor. The adapter tracks all previously used object IDs.",
    invariant: "A partial page cannot establish absence or grant access. Retain a feature match across later pages and reject mismatched cursors.",
    recovery: "Persist the match flag and next cursor atomically. Hold on missing or repeated continuations. Restart on a changed entitlement generation or exhausted read budget.",
    ...chart("Reading", ["Present","Missing","Held"], [
      ["Reading","Next","More results and a fresh last ID","Reading","Checkpoint the match and continue."],
      ["Reading","Stale","Foreign customer or prior cursor","Reading","Reject the page."],
      ["Reading","Cycle","Missing or previously used continuation","Held","Stop the traversal."],
      ["Reading","Found","Final page with feature observed anywhere","Present","Return positive feature evidence."],
      ["Reading","Absent","Final page and no match","Missing","Return missing evidence."],
    ], [
      ["Earlier match","Next Stale Found","Present","Retain the first-page match."],
      ["Not listed","Absent","Missing","No permission."],
      ["Cursor repeats","Next Cycle","Held","No partial result."],
    ]),
    reference: ref("EntitlementList","Tests customer and cursor fencing. The adapter provides a complete history freshness check and verified feature matches."),
  },
];

export const subscriptionsStack: Workflow[] = [
  {
    id: "subscriptions.paid-cycle", industry, title: "Match subscription and first paid invoice", pattern: "Initial billing evidence join",
    summary: "Accept subscription activation and invoice payment in either order while preventing a renewal from satisfying the initial charge.",
    keywords: "Stripe initial cycle webhook activation invoice correlation",
    owner: "The merchant billing observer owns one initial cycle and both evidence pointers.",
    identity: "Use the exact initial invoice associated with the subscription, customer, product and period. Validate the account and mode on both inputs.",
    invariant: "Both observations must belong to the same initial cycle. Neither one alone qualifies the customer.",
    recovery: "Read any missing document after a lost notification. Verify the original relationship and never infer a paid invoice from an active status.",
    composition: {
      level: "Workflow",
      components: [
        { id: "subscriptions.paid-start", role: "Activation reader", contract: "Supply active status for this exact subscription or stop on expiry." },
        { id: "subscriptions.billing-receipt", role: "Invoice reader", contract: "Supply only a paid observation from the bound initial invoice." },
      ],
      storage: "Store independent source references and one matched-cycle signal. Serialize competing observations under the subscription and period key.",
      failure: "Void, expired or unresolved evidence stops the current evaluation without a new charge or subscription.",
    },
    ...chart("Both", ["Matched","Held"], [
      ["Both","Active","Matching active status first","NeedInvoice","Retain subscription evidence."],
      ["Both","Paid","Matching invoice first","NeedActive","Retain invoice evidence."],
      ["NeedInvoice","Paid","Bound invoice paid","Matched","Send the verified pair."],
      ["NeedActive","Active","Bound subscription active","Matched","Send the verified pair."],
      ...["Both","NeedInvoice","NeedActive"].map((from): Workflow["edges"][number] =>
        [from,"Stop","Invalid evidence or review deadline","Held","Withhold eligibility."]),
    ], [
      ["Invoice first","Paid Active","Matched","One verified pair."],
      ["Activation first","Active Paid","Matched","Wait for invoice."],
      ["Initial expiry","Stop","Held","No activation."],
      ["Void invoice","Active Stop","Held","Do not infer payment."],
      ["Missing subscription","Paid Stop","Held","Do not infer active status."],
    ]),
    reference: ref("PaidCycle","Tests reversed arrival, duplicate activation and unrelated invoice or subscription IDs."),
  },
  {
    id: "subscriptions.feature-right", industry, title: "Check feature rights inside a paid period", pattern: "Time-bounded feature evidence",
    summary: "Confirm active feature membership without extending access beyond the current subscription window.",
    keywords: "Stripe entitlement subscription expiry scheduled cancellation feature rights",
    owner: "The product access service checks one customer and one configured feature against current billing evidence.",
    identity: "Pin the customer, subscription item, original period end and verified product-to-feature mapping. Exclude ambiguous overlapping grants from this profile.",
    invariant: "A confirmed feature qualifies only while the original window remains open. The scan itself cannot extend the period.",
    recovery: "Revalidate the window and scan generation after interruption. Reject stale customer results. A changed grant requires a fresh evaluation.",
    composition: {
      level: "Workflow",
      components: [
        { id: "subscriptions.cancellation-window", role: "Window observer", contract: "Use the original end for Current or Scheduled. Close on actual cancellation or expiry." },
        { id: "subscriptions.entitlement-list", role: "Feature reader", contract: "Use Present for the same customer after the complete scan. No partial approvals." },
      ],
      storage: "Persist the original horizon and scan generation. Store a single feature decision with its account and product evidence.",
      failure: "Suppress a late result after cancellation or expiry. Reject inconclusive membership and do not infer an independent subscription grant.",
    },
    ...chart("Selecting", ["Ready","Blocked"], [
      ["Selecting","Window","Usable paid period","Reading","Inspect customer entitlements."],
      ["Selecting","Stop","No valid period","Blocked","Suppress the read."],
      ["Reading","Present","Complete matching scan before expiry","Ready","Return the bounded permit."],
      ["Reading","Block","Feature missing, scope changed or deadline reached","Blocked","Withhold access."],
    ], [
      ["Current entitlement","Window Present","Ready","Keep the original period end."],
      ["Already cancelled","Stop","Blocked","Skip the scan."],
      ["Expiry during scan","Window Block","Blocked","No late access."],
    ]),
    reference: ref("FeatureRight","Tests strict period boundaries and customer correlation on simulated observations."),
  },
  {
    id: "subscriptions.access-service", industry, title: "Subscription storefront feature access", pattern: "Period-scoped access contribution",
    summary: "Enable a purchased software feature for the initial paid period and withdraw only that subscription’s contribution when eligibility ends.",
    keywords: "e-commerce SaaS Stripe Billing subscription feature provisioning invoice paid access cancellation",
    owner: "The storefront owns a local access record for one purchase. Stripe owns billing and entitlement observations. No payment or subscription mutation occurs.",
    identity: "Bind account, mode, customer, subscription, first invoice, product, feature and period. Require one unambiguous feature source and recheck the current generation before committing.",
    invariant: "Enable once after both billing and feature checks. Enforce the absolute deadline on every access read. Closing one period must never remove independently granted rights.",
    recovery: "Restore the expiry alarm and refresh current evidence. Close stale generations before issuing new grants. Reconcile uncertain provisioning against the exact local contribution before any further write.",
    composition: {
      level: "System",
      components: [
        { id: "subscriptions.paid-cycle", role: "Billing coordinator", contract: "Return the matched subscription and initial invoice IDs. Stop on unresolved billing." },
        { id: "subscriptions.feature-right", role: "Feature coordinator", contract: "Require a current entitlement and unchanged paid horizon. Continue monitoring withdrawal while enabled." },
      ],
      storage: "Commit the entitlement contribution, expiry deadline and versioned outbox signal together. Key any external projection by purchase, feature and generation.",
      failure: "Suppress late or mismatched evidence and close on verified cancellation or expiry. No implicit renewal. Trials, overlaps, refunds and disputes require independent policies.",
    },
    ...chart("Billing", ["Closed"], [
      ["Billing","Eligible","Exact subscription and invoice pair","Rights","Check the feature and period."],
      ["Rights","Permit","Current customer and exact unexpired horizon","Enabled","Create one bounded contribution."],
      ["Enabled","Duplicate","Same permit before expiry","Enabled","Do not create another grant."],
      ["Billing","Stop","Billing blocked","Closed","No contribution."],
      ["Rights","Stop","Missing feature or changed period","Closed","Suppress the pending grant."],
      ["Enabled","Stop","Actual cancellation, expiry or invalidation","Closed","Remove this contribution only."],
    ], [
      ["Period ends","Eligible Permit Duplicate Stop","Closed","One grant and one removal."],
      ["Payment expired","Stop","Closed","No feature check."],
      ["Wrong horizon","Eligible Stop","Closed","No grant."],
      ["Scheduled cancellation","Eligible Permit","Enabled","Keep access through the paid window unless cancelled earlier."],
    ]),
    reference: ref("SubscriptionDesk","Integration drives both workflows and four machines through a scheduled cancellation followed by an immediate end. Synthetic events only."),
  },
];
