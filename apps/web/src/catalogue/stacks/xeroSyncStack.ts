import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/xero_sync_tests.blood";
const api = "https://github.com/XeroAPI/Xero-OpenAPI/blob/154bf85f474d233d4d65d224690774e5e2504b95/xero_accounting.yaml";
const common = {
  industry:"ERP",
  keywords:"Xero bidirectional ERP sync contact email address two way accounting synchronisation",
  identity:"Pin the Xero organisation and ContactID, ERP party ID, mapping generation and webhook subscription. Compare the last common email, both current values and the ERP revision.",
};
function ref(symbol:string, scope:string) {
  return example(symbol,scope+" Synthetic records use local identity tokens and reserved example.invalid email addresses. The adapter authenticates and normalises all observations.",file,file,symbol+" ");
}
function spec(lines:string, section:string, rule:string, boundary:string):Authority {
  return {publisher:"Xero",title:"Xero Accounting API · OpenAPI 21.0.0",url:api+"#"+lines,section,rule,boundary};
}
function part(slug:string, role:string, contract:string) {
  return {id:"xero."+slug,role,contract};
}
const binding=part("contact-binding","Record identity","Verify the organisation and mapped contact on each read. Block archives, merges, restricted records and missing addresses.");
const merge=part("contact-merge","Email ownership","Compare the last common value with the current ERP and Xero values. A differing concurrent edit requires review.");

export const xeroSyncMachines:Workflow[]=[
  {
    ...common,id:"xero.contact-binding",title:"Xero contact identity and lifecycle",pattern:"Existing contact eligibility",
    summary:"Read one mapped contact by ID. Route archived, merged and privacy-restricted contacts away from ordinary email updates.",
    owner:"The contact registry owns the mapping. A serialised reader assigns local observation numbers.",
    invariant:"Only an active unmerged contact with the approved identity and a usable email may enter comparison.",
    recovery:"Reject old or unrelated reads. Require a new mapping decision after a merge. Do not automatically recreate an archived record.",
    source:spec("L21245-L21291","ContactID, MergedToContactID, ContactStatus and EmailAddress",
      "A contact can be active, archived or marked GDPRREQUEST. An individual lookup can identify the destination of a merge.",
      "Local policy limits the shared field to a nonempty email address. A serial is assigned to each ordered read locally and is not a Xero version."),
    reference:ref("XsBinding","Checks all three statuses, merge, empty field, other tenant and stale observations."),
    ...chart("Inspect",["Eligible","Archive","Remap","Withhold"],[
      ["Inspect","MappedActive","Current unmerged contact and usable email","Eligible","Return a bound snapshot."],
      ["Inspect","ArchivedContact","ContactStatus is ARCHIVED without a merge","Archive","Retain the old mapping and stop."],
      ["Inspect","MergedContact","A merge destination exists on a nonrestricted record","Remap","Review the new identity."],
      ["Inspect","RestrictedField","Privacy restriction or missing required email","Withhold","Withhold the field."],
    ],[
      ["Live contact","MappedActive","Eligible","Compare the field."],
      ["Archived","ArchivedContact","Archive","Keep both IDs."],
      ["Merge destination","MergedContact","Remap","Do not follow a redirect automatically."],
      ["Restricted contact","RestrictedField","Withhold","No propagated email."],
    ]),
  },
  {
    ...common,id:"xero.webhook-window",title:"Xero application webhook sequence check",pattern:"Complete envelope before routing",
    summary:"Stage an authenticated delivery before splitting it across organisations. Require payload evidence to classify a repeated range as a duplicate.",
    owner:"The application inbox verifies the subscription and complete envelope before any per-contact projection.",
    identity:"Use the webhook subscription generation, durable application cursor, first and last sequence and verified payload identity. Never count just one tenant’s events.",
    invariant:"Only the next complete interval can propose a new checkpoint. A repeated number alone cannot establish a replay.",
    recovery:"Hold overlaps or missing ranges for inbox reconciliation and a coordinated source refresh. Keep the last committed cursor intact.",
    source:{publisher:"Xero",title:"Xero API webhooks",url:"https://developer.xero.com/documentation/guides/webhooks/overview/",
      section:"Event categories, payloads and replay",
      rule:"A delivery carries first and last event sequence numbers. Each event names its tenant and resource. Archiving a contact generates an update.",
      boundary:"The example assumes a previously checkpointed application stream and checks for a contiguous full range as a local safety policy. Authenticate, handle empty probes and persist replay evidence outside the reducer."},
    reference:ref("XsWindow","Checks exact replay, unexplained overlap, a gap, zero events, another subscription and maximum sequence."),
    ...chart("Inspect",["Staged","Duplicate","Gap","Overlap"],[
      ["Inspect","ContiguousDelivery","The complete interval immediately follows the committed cursor","Staged","Propose the end sequence."],
      ["Inspect","KnownEnvelope","The entire range is behind the cursor and the inbox recognises the payload","Duplicate","Do not reapply it."],
      ["Inspect","MissingInterval","The range begins too far ahead","Gap","Keep the previous boundary."],
      ["Inspect","UnprovenOverlap","The interval overlaps a checkpoint without exact replay evidence","Overlap","Review the conflicting payload."],
    ],[
      ["Next application delivery","ContiguousDelivery","Staged","Stage 21 through 23 after 20."],
      ["Authenticated replay","KnownEnvelope","Duplicate","No second projection."],
      ["Missing event","MissingInterval","Gap","No cursor advance."],
      ["Overlapping batch","UnprovenOverlap","Overlap","Retain both envelopes."],
    ]),
  },
  {
    ...common,id:"xero.contact-merge",title:"Three-way comparison of the ERP and Xero email",pattern:"Shared field conflict detection",
    summary:"Choose the direction for one field from the common baseline. Suppress an echo even when both sides changed to the same value.",
    owner:"The mapping worker compares the two snapshots under one local revision.",
    invariant:"No direction wins when both sides have diverged from the common value and from each other.",
    recovery:"Obtain reviewed values after a conflict. A fresh read must replace any prior proposal after the local revision changes.",
    source:spec("L21245-L21291","Contact.ContactID and EmailAddress",
      "EmailAddress belongs to the contact identified by ContactID.",
      "The comparison algorithm is a Flatline policy. It assumes canonical validated values and a shared baseline. It makes no inference from timestamps."),
    reference:ref("XsMerge","Enumerates all nine local and remote combinations of an original and two edited addresses."),
    ...chart("Compare",["Equal","Import","Export","Conflict"],[
      ["Compare","SameEmail","Both current values are equal","Equal","Advance the baseline without writing."],
      ["Compare","XeroEdit","Only Xero differs from the baseline","Import","Propose the remote value to the ERP."],
      ["Compare","ErpEdit","Only the ERP differs from the baseline","Export","Propose one Xero update."],
      ["Compare","CompetingEdits","Both differ from the baseline and from each other","Conflict","Preserve both for review."],
    ],[
      ["Echo","SameEmail","Equal","No update loop."],
      ["External edit","XeroEdit","Import","Change only the local email."],
      ["Local edit","ErpEdit","Export","Require a fresh preflight."],
      ["Two editors","CompetingEdits","Conflict","No last writer wins."],
    ]),
  },
  {
    ...common,id:"xero.contact-intent",title:"Reserve one Xero contact update",pattern:"Bound mutation claim",
    summary:"Use an exact contact comparison, application idempotency key and attempt to identify one outbound update.",
    owner:"The local write journal owns a unique reservation per mapping generation and ERP revision.",
    invariant:"A duplicate claim creates no second instruction. Changing the payload or key under a claimed operation blocks the update.",
    recovery:"Check the original request record. A conflict never authorises a new key or a replacement contact.",
    source:spec("L4488-L4535","updateContact · ContactID and idempotencyKey",
      "The contact update operation identifies the contact and accepts an idempotency key.",
      "The local journal requires the key and binds it to a canonical request and attempt. No indefinite provider deduplication window is assumed."),
    reference:ref("XsIntent","Checks duplicate claims, changed key or email, zero attempt and a different contact."),
    ...chart("Empty",["Collision"],[
      ["Empty","ReserveEmail","Exact export proposal with a new key and attempt","Claimed","Persist the intended update."],
      ["Claimed","SameIntent","Same request, key and attempt","Claimed","Return the existing claim without another command."],
      ["Claimed","ChangedIntent","Request under the same mapping differs","Collision","Block the replacement."],
    ],[
      ["Approved field","ReserveEmail","Claimed","Own one update."],
      ["Duplicate request","ReserveEmail SameIntent","Claimed","No second write."],
      ["Replacement key","ReserveEmail ChangedIntent","Collision","Keep the first claim."],
    ]),
  },
  {
    ...common,id:"xero.contact-confirmation",title:"Reconcile an uncertain Xero contact write",pattern:"Attributed result then readback",
    summary:"After an acknowledged or explicitly reconciled update, require a later read of the exact contact and email.",
    owner:"A reconciler owns unknown attempts exclusively. The contact reader independently checks the resulting field.",
    invariant:"A matching email alone cannot establish who executed an uncertain request. An older read or another attempt cannot settle the original intent.",
    recovery:"Preserve UnknownOutcome across inconclusive reads. Reconcile the original attempt explicitly before checking current contact state. Never resubmit from this observer.",
    source:spec("L4488-L4535","updateContact · validation and success response",
      "The update returns a Contacts collection and supports accounting validation errors.",
      "The adapter checks the exact requested contact and validation results. Independent readback and explicit attribution after a lost reply are local requirements."),
    reference:ref("XsConfirmation","Tests lost replies, stale attempts, insufficient evidence, validation errors and later field drift."),
    ...chart("Sent",["Complete","Held"],[
      ["Sent","UpdateAccepted","The exact requested contact passed response validation","Verify","Read the current field."],
      ["Sent","ValidationFailure","The original update was refused","Held","Review the failed change."],
      ["Sent","ReplyLost","Execution is uncertain","Uncertain","Park this attempt."],
      ["Uncertain","NoAttribution","There is no decisive attempt evidence","Uncertain","Do not write again."],
      ["Uncertain","ResolvedApplied","Explicit reconciliation confirms the original attempt","Verify","Read the current field."],
      ["Uncertain","ResolvedFailed","Explicit reconciliation proves failure","Held","Preserve the result."],
      ["Verify","ConfirmedEmail","Fresh active record has the requested email","Complete","Return the bound receipt."],
      ["Verify","RecordDrift","The current record is ineligible or the email differs","Held","Investigate the change."],
    ],[
      ["Successful change","UpdateAccepted ConfirmedEmail","Complete","Confirm the baseline."],
      ["Validation refused","ValidationFailure","Held","Do not publish a change."],
      ["Lost response","ReplyLost NoAttribution ResolvedApplied ConfirmedEmail","Complete","Resolve once without replay."],
      ["Proven failure","ReplyLost ResolvedFailed","Held","No implicit replacement."],
      ["Concurrent edit","UpdateAccepted RecordDrift","Held","Do not overwrite the new address."],
    ]),
  },
];


export const xeroSyncStack:Workflow[]=[
  {
    ...common,id:"xero.contact-pull",title:"Refresh a Xero contact after a webhook or local edit",pattern:"Ordered refresh and comparison",
    summary:"Read the current record after a staged application delivery or an ERP edit. Route one comparison to the appropriate side.",
    owner:"The webhook inbox stages all events. Each contact worker reads the current mapped contact in order.",
    invariant:"Neither a webhook nor a local edit directly writes a field. The observed mapping and baseline must still agree.",
    recovery:"Ignore recognised replays. Pause the subscription on a gap. Rebuild the affected mappings before accepting a new checkpoint.",
    composition:{level:"Workflow",components:[
      part("webhook-window","Envelope order","Stage the entire authenticated sequence interval and route its resource events by tenant before processing this contact."),
      binding,merge,
    ],storage:"Journal the whole envelope and route all resource events atomically before advancing the application cursor. Deliver every application window to each projection in order, with an explicit no-match marker for windows containing only other contacts. Commit the local cursor with the field decision.",
    failure:"A stale read leaves the refresh pending. Keep conflicting values or archive evidence in the source journals for explicit review."},
    reference:ref("XsPull","Tests local and webhook refreshes, concurrent edits, replay and archive. The example follows one contact in a complete application delivery."),
    ...chart("Listening",["Routed","Paused"],[
      ["Listening","StagedEnvelope","Complete delivery routed to this mapped contact","Refresh","Read the current record."],
      ["Listening","OtherContacts","The router verifies no event in this contiguous delivery applies to the mapped contact","Routed","Pass only the next checkpoint."],
      ["Listening","LocalChange","An ERP edit needs comparison","Refresh","Read Xero without advancing the cursor."],
      ["Listening","ReplayEnvelope","Known committed delivery","Listening","Ignore the replay."],
      ["Listening","InvalidWindow","Missing or overlapping events","Paused","Investigate the stream."],
      ["Refresh","RouteField","Eligible comparison produces import, export or alignment","Routed","Pass the exact plan."],
      ["Refresh","ContactBlocked","Lifecycle or competing edits prevent alignment","Paused","Request a mapping review."],
    ],[
      ["Unrelated window","OtherContacts","Routed","Advance without reading or writing the field."],
      ["Remote change","ReplayEnvelope StagedEnvelope RouteField","Routed","Import only a verified change."],
      ["Local change","LocalChange RouteField","Routed","Offer a verified export."],
      ["Missing interval","InvalidWindow","Paused","No local change."],
      ["Archive detected","StagedEnvelope ContactBlocked","Paused","Do not create a replacement."],
    ]),
  },
  {
    ...common,id:"xero.contact-push",title:"Send one authorised ERP contact edit to Xero",pattern:"Exclusive preflight and confirmation",
    summary:"Recheck the remote field and local revision immediately before dispatch. Keep ambiguous writes parked until reconciliation and later readback.",
    owner:"An exclusive worker serialises edits. A separate reconciler owns uncertain attempts.",
    invariant:"A changed source revision or unavailable exclusive control prevents dispatch. An issued attempt cannot issue a second command.",
    recovery:"Retain the intent and queue later changes. If a competing writer cannot be excluded, hold for assisted reconciliation.",
    composition:{level:"Workflow",components:[
      binding,merge,
      part("contact-intent","Reserve attempt","Bind one approved ERP email update to the contact, current revision, canonical request, key and attempt."),
      part("contact-confirmation","Confirm effect","Require an attributed result and a fresh matching contact read before notifying the mirror."),
    ],storage:"Persist one intent before dispatch. Use a fenced attempt and retain the preflight read serial, outcome, readback and notification under that key.",
    failure:"A fresh GET does not supply a compare-and-swap guarantee. Require external write control. Never retry an uncertain contact update automatically."},
    reference:ref("XsPush","Tests a changed ERP revision, conflicting remote edit, unavailable exclusivity, duplicate claim and explicit reconciliation."),
    ...chart("Pending",["Finished","Review"],[
      ["Pending","ClaimReady","Fresh base, unchanged ERP revision and exclusive authority","Watching","Issue the one claimed request."],
      ["Pending","PreflightChanged","The remote field, ERP revision or authority changed","Review","Withhold dispatch."],
      ["Watching","AwaitProof","The observer still needs attribution or readback","Watching","Retain the same attempt."],
      ["Watching","VerifiedUpdate","Observer returns the verified receipt","Finished","Notify the ERP mirror."],
      ["Watching","UpdateBlocked","The update failed or the field drifted","Review","Preserve the discrepancy."],
    ],[
      ["Direct update","ClaimReady AwaitProof VerifiedUpdate","Finished","Confirm by readback."],
      ["Lost update reply","ClaimReady AwaitProof AwaitProof AwaitProof VerifiedUpdate","Finished","One dispatch through recovery."],
      ["No authority","PreflightChanged","Review","No remote request."],
      ["Failure","ClaimReady UpdateBlocked","Review","No baseline change."],
    ]),
  },
  {
    ...common,id:"xero.contact-sync",title:"Bidirectional Xero and ERP contact sync",pattern:"Two-way email projection",
    summary:"Import an external email change, export an ERP edit once and absorb the resulting webhook. Pause for divergent edits, missing events, archives or merges.",
    keywords:common.keywords+" integration customer supplier outbound inbound conflict webhook replay archive two-way master data loop echo suppression",
    owner:"The ERP holds the mirrored field and common baseline. The Xero adapter owns reads and authorised updates of the existing mapped contact.",
    invariant:"A stale plan cannot overwrite a new local revision. An echoed address updates only the checkpoint. Any changed outcome must match the original reservation.",
    recovery:"Block automatic writes during review. Preserve both records and rebuild the mapping or approve a new baseline after comparing authoritative data.",
    composition:{level:"System",components:[
      part("contact-pull","Read and compare","Handle every routed envelope or a local edit. Return a revision-bound import, export, alignment, checkpoint-only or stop decision."),
      part("contact-push","Verify outbound effect","Recheck exclusive control, reserve once and supply the exact write result after readback. Do not treat the echo as proof of execution."),
    ],storage:"Commit the local ERP email, revision, projection checkpoint, last common value and outbox atomically. Buffer changes durably while an outbound request is unresolved.",
    failure:"Use a local revision check for each commit. Reject late comparisons and stale outcomes. Reconcile the in-flight attempt before draining buffered changes."},
    reference:ref("XsSync","Exercises both directions on one mapped contact, revision exhaustion, stale comparisons, lost replies, echoes, archive and conflict. No other contact fields or creation are modelled."),
    ...chart("Ready",["Paused"],[
      ["Ready","OtherWindow","A complete intervening range contains only other contacts","Ready","Advance just this projection cursor."],
      ["Ready","ErpEdited","Current ERP revision and a different email","Ready","Advance the local revision only."],
      ["Ready","AdoptXero","Only Xero changed and the local comparison remains valid","Ready","Apply the ERP field and common value together."],
      ["Ready","SameValue","Observed email already equals the ERP value","Ready","Update the baseline and cursor without another write."],
      ["Ready","ExportApproved","Only the ERP changed and the reservation is valid","Writing","Pin the outbound request."],
      ["Ready","StopSync","The mapping, sequence or shared field is in dispute","Paused","Send one review notice."],
      ["Writing","WriteConfirmed","Bound readback confirms the requested field","Ready","Record the new common value."],
      ["Writing","WriteHeld","Bound attempt failed or drifted","Paused","Keep the old common value."],
    ],[
      ["Interleaved contacts","AdoptXero OtherWindow SameValue","Ready","Process events through 23, skip unrelated 24 and 25, then verify 26."],
      ["Imported change","AdoptXero","Ready","Update the ERP email without exporting it."],
      ["Outbound echo","ErpEdited ExportApproved WriteConfirmed SameValue","Ready","One Xero update and no echo loop."],
      ["Concurrent edits","ErpEdited StopSync","Paused","Keep both versions."],
      ["Contact archived","StopSync","Paused","Do not recreate the contact."],
      ["Update not confirmed","ErpEdited ExportApproved WriteHeld","Paused","Require a reviewed resolution."],
    ]),
  },
];
