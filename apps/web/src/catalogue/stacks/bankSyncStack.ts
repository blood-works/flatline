import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Banking";
const file = "apps/demo/tests/domains/bank_sync_tests.blood";
const ref = (symbol:string, scope:string) => example(symbol,scope,file,file,symbol+" ");
const part = (slug:string,role:string,contract:string) => ({id:"banking."+slug,role,contract});
function source(page:"api"|"states", section:string, rule:string, boundary:string):Authority {
  const api=page==="api";
  return {
    publisher:"Plaid", title:api ? "Transactions API" : "Transaction states",
    url:api ? "https://plaid.com/docs/api/products/transactions/#transactionssync" :
      "https://plaid.com/docs/transactions/transactions-data/",
    section,rule,boundary,
  };
}

export const bankSyncMachines:Workflow[] = [
  {
    id:"banking.sync-restart",industry,title:"Plaid pagination mutation recovery",pattern:"Original cursor and attempt fence",
    summary:"Restart a failed transactions sync from the saved cursor. Reject delayed responses from the discarded attempt.",
    keywords:"Plaid Transactions Sync TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION has_more next_cursor account_id retry reset",
    owner:"One pull worker owns the staging area for an Item and its optional account filter.",
    identity:"Bind the tenant, Item, account filter and pull fence to the scope. Treat cursor tokens as opaque. Changing the account filter starts a fresh stream.",
    invariant:"A continuation advances only private staging. Discard every page of an interrupted attempt before accepting replacement data.",
    recovery:"For a recoverable read failure restart once from the original cursor under a fresh attempt. On exhaustion keep the published cursor and investigate.",
    source:source("api","/transactions/sync · pagination, cursor and options.account_id",
      "A failed multi-page retrieval restarts from its original cursor. Filtering by account creates a separate incremental stream.",
      "The 32-page bound, one restart, attempt fence and nonempty advancing update profile are local. An empty unchanged window produces no work."),
    reference:ref("PlaidSweep","Synthetic cursor tokens. The adapter stages page data and binds the final manifest to the complete attempt."),
    ...chart("Scanning",["Sealed","Idle","Abandoned"],[
      ["Scanning","More","Current request, fresh continuation and page budget left","Scanning","Stage the page and follow next_cursor privately."],
      ["Scanning","Interrupted","Recoverable failure on the first attempt","Scanning","Discard staged pages and reset to the original cursor once."],
      ["Scanning","Complete","Final page with a new cursor and complete manifest","Sealed","Propose the cursor and manifest together."],
      ["Scanning","NoChange","No changes and unchanged cursor on the first page","Idle","Preserve the published position."],
      ["Scanning","Stop","Second interruption, invalid progress or page bound reached","Abandoned","Discard staging without publishing."],
    ],[
      ["Rebuild after mutation","More Interrupted More Complete","Sealed","Use only the complete replacement attempt."],
      ["No new activity","NoChange","Idle","No transaction or checkpoint work."],
      ["Bounded failure","Interrupted Stop","Abandoned","Return control to the stream owner."],
      ["Single page","Complete","Sealed","Offer one complete manifest."],
    ]),
  },
  {
    id:"banking.sync-publication",industry,title:"Bank feed checkpoint publication",pattern:"Revision and manifest comparison",
    summary:"Publish one complete Plaid update with its durable cursor only if the staged data and predecessor still match.",
    keywords:"Plaid transactions sync added modified removed atomically commit checkpoint compare and swap CAS",
    owner:"The local projection writer serialises the transaction rows, cursor, revision and publication notice.",
    identity:"Bind Item and filter scope to both cursors, the proposed local revision and an immutable manifest covering all changes.",
    invariant:"A concurrent winner or changed manifest cannot move this checkpoint. A published batch emits exactly one receipt.",
    recovery:"After an uncertain commit read the durable revision, digest and receipt under ownership. Verify the complete state before considering a fresh pull.",
    source:source("api","/transactions/sync · request example and next_cursor",
      "The client collects added, modified and removed rows through the last page and saves the resulting data with the cursor.",
      "Flatline adds a revision fence, staged manifest verification and transactional outbox. The provider does not operate the local database."),
    reference:ref("PlaidPublish","Models the decision inside one local transaction. A positive digest token denotes an immutable staged payload. No storage calls."),
    ...chart("Ready",["Published","Superseded","Quarantined"],[
      ["Ready","PredecessorLost","Stored cursor or previous revision differs","Superseded","Leave the winning revision intact."],
      ["Ready","ContentDrift","Predecessor matches but staged digest changed","Quarantined","Retain the evidence without publication."],
      ["Ready","ExactBatch","Scope, predecessor, next revision and digest match","Published","Commit changes, cursor and outbox together."],
    ],[
      ["Writer lost the race","PredecessorLost","Superseded","Reload the winning snapshot."],
      ["Staging corruption","ContentDrift","Quarantined","No checkpoint advance."],
      ["Consistent batch","ExactBatch","Published","One receipt accompanies the new cursor."],
    ]),
  },
  {
    id:"banking.pending-lineage",industry,title:"Pending to posted transaction lineage",pattern:"Replacement across pages",
    summary:"Correlate a removed authorisation with a new posted transaction even when they appear on different pages.",
    keywords:"Plaid transaction_id pending_transaction_id hold removed added pending posted card authorisation tip",
    owner:"The feed projector owns the pending record and the complete update containing any replacement.",
    identity:"Pin the pending transaction ID under the Item and account. Require its removal, a distinct posted ID and a matching pending_transaction_id.",
    invariant:"A similar date, name or amount never establishes lineage. A vanished hold is insufficient evidence of a debit.",
    recovery:"Review missing links separately. Preserve the removed pending record for audit and compare amounts only on the posted version.",
    source:source("states","Pending and posted transactions · replacement and missing matches",
      "A pending transaction can disappear, or a new posted ID can replace it. The removal and addition may arrive on separate pages and the posted amount can differ.",
      "This conservative profile follows a known pending transaction. Standalone posted rows need a different matching rule."),
    reference:ref("PlaidPair","Checks one pending identity against a complete update. Zero represents absence. Adapters supply authenticated row identities."),
    ...chart("Tracking",["Replaced","Dropped","Investigate"],[
      ["Tracking","UnchangedHold","Neither removal nor posted addition is present","Tracking","Continue monitoring the pending ID."],
      ["Tracking","LinkedReplacement","Removed pending ID matches the link on a distinct new addition","Replaced","Pass the new transaction ID to amount checking."],
      ["Tracking","HoldReleased","Removal has no corresponding posted addition","Dropped","Retire the hold without creating a debit."],
      ["Tracking","UnmatchedAddition","Candidate lacks the required removal, distinct ID or matching link","Investigate","Hold the unmatched candidate."],
    ],[
      ["Cross-page match","UnchangedHold LinkedReplacement","Replaced","Use the replacement ID once."],
      ["Authorisation lapses","HoldReleased","Dropped","No posted debit inferred."],
      ["Null pending link","UnmatchedAddition","Investigate","Require independent evidence."],
    ]),
  },
  {
    id:"banking.debit-sign",industry,title:"Plaid signed GBP debit check",pattern:"Posted amount and direction",
    summary:"Test the final signed amount against a GBP debit mandate. A refund of the same magnitude must fail.",
    keywords:"Plaid positive negative money outflow refund inflow iso_currency_code GBP pence minor units",
    owner:"The transaction reader supplies exact decimal data. Treasury owns the independent expected GBP debit.",
    identity:"Bind a specific posted transaction ID to a positive expected amount in pence. Preserve the product’s original sign convention.",
    invariant:"Only a posted positive GBP amount equal to the mandate can produce an outflow receipt.",
    recovery:"Review discrepancies against the posted record. Never take an absolute value or convert a foreign currency implicitly.",
    source:source("api","/transactions/sync · added.amount, pending and iso_currency_code",
      "Plaid Transactions represents money leaving an account with a positive amount. Negative amounts represent incoming money. An official currency code may be absent.",
      "The adapter maps official GBP to 826 and converts exact decimal amounts to pence without rounding. The example excludes Income and unofficial currencies."),
    reference:ref("PlaidDebit","Uses signed integer pence. Checks positive expected value, posted flag, ID, currency and exact amount before unsigned conversion."),
    ...chart("Checking",["Unposted","Inflow","Variance","Outflow"],[
      ["Checking","PendingRow","The matched row is still pending","Unposted","Wait for a posted replacement."],
      ["Checking","IncomingFunds","Posted signed amount is negative","Inflow","Exclude the receipt from debit matching."],
      ["Checking","AmountMismatch","Posted nonnegative amount or official currency differs","Variance","Escalate the discrepancy without conversion."],
      ["Checking","ExactDebit","Posted positive amount and GBP currency match the mandate","Outflow","Offer the posted ID and pence."],
    ],[
      ["Still pending","PendingRow","Unposted","No debit candidate."],
      ["Refund","IncomingFunds","Inflow","Retain direction."],
      ["Different currency","AmountMismatch","Variance","Do not net unlike currencies."],
      ["Expected debit","ExactDebit","Outflow","Return the exact pence."],
    ]),
  },
  {
    id:"banking.debit-revision",industry,title:"Revoke a changed posted debit",pattern:"Revision-aware candidate withdrawal",
    summary:"Withdraw a linked bank transaction when a later committed feed revision modifies or removes it.",
    keywords:"Plaid modified removed transaction correction invalidation reversal reconciliation late change refund",
    owner:"The projection reader monitors the exact posted ID for as long as the candidate is relied on.",
    identity:"Pin the posted transaction ID and local projection revision. Compare revisions only within the same account stream.",
    invariant:"A later modification or deletion invalidates the previous candidate once. Reopening reconciliation cannot authorise a reversal.",
    recovery:"Retrieve the new committed representation. Start an independent review and preserve any earlier accounting receipt.",
    source:source("states","Pending and posted transactions · updates after posting",
      "Posted data may change. Clients must keep additions, modifications and removals reflected in their account view.",
      "The local policy invalidates every edit, including recategorisation. Local revisions order committed updates independently of opaque Plaid cursors."),
    reference:ref("PlaidWatch","Checks old, conflicting, modified and removed evidence for one posted ID. Withdrawals are local review notices."),
    ...chart("Watching",["Changed","Removed"],[
      ["Watching","OldEdit","Edit predates the candidate revision","Watching","Ignore the earlier observation."],
      ["Watching","ModifyRow","Later committed change for the same ID","Changed","Withdraw the previous candidate for review."],
      ["Watching","DeleteRow","Later committed removal for the same ID","Removed","Withdraw the missing transaction once."],
    ],[
      ["Delayed correction","OldEdit ModifyRow","Changed","Earlier edit cannot reopen a newer match."],
      ["Immediate modification","ModifyRow","Changed","Flag the existing association."],
      ["Tombstone","DeleteRow","Removed","No automatic money movement."],
    ]),
  },
];

export const bankSyncStack:Workflow[] = [
  {
    id:"banking.sync-window",industry,title:"Publish a complete Plaid sync window",pattern:"Private staging and atomic release",
    summary:"Stage transaction changes across pages and release one immutable batch only after a local checkpoint comparison.",
    keywords:"bank account integration Plaid sync cursor pagination full rescan mutation added removed modified CAS",
    owner:"A fenced worker owns the staging generation. The projector owns the current account revision and its outbox.",
    identity:"Pin tenant, Item, account filter, pull generation, original cursor and target revision. Bind each page to its requested cursor and attempt.",
    invariant:"Partial data, abandoned attempts and conflicting checkpoint proposals cannot reach debit matching.",
    recovery:"After failure discard the affected staging generation and consult the committed projection. Reconcile any uncertain local commit before rebuilding.",
    composition:{
      level:"Workflow",
      components:[
        part("sync-restart","Sweep the entire update","Continue reads privately. On reset drop the first attempt. Seal only the complete manifest with its new cursor."),
        part("sync-publication","Publish a predecessor-checked manifest","Compare the staged digest, original cursor and previous revision inside the projection transaction."),
      ],
      storage:"Isolate staged rows by pull and attempt. Atomically persist all transaction changes, the cursor, new revision and outbox receipt.",
      failure:"A worker losing the publication race must re-read the winning state. No-change windows have no debit handoff.",
    },
    reference:ref("SyncWindow","Composes PlaidSweep and PlaidPublish over synthetic manifests. Local phases model an atomic transaction without executing storage calls."),
    ...chart("Reading",["Quiet","Held","Live"],[
      ["Reading","ContinueSweep","A partial page or one recoverable interruption","Reading","Follow the current attempt or restart from its origin."],
      ["Reading","UnchangedWindow","First response has no changes and the same cursor","Quiet","Leave the projection untouched."],
      ["Reading","StopSweep","Sweep reaches its bound or loses progress","Held","Abandon the staged generation."],
      ["Reading","SealWindow","Sweep produces the final cursor and manifest","Staged","Freeze scope, revision and digest for publication."],
      ["Staged","ApplyWindow","Exact local comparison and publication","Live","Release one complete account batch."],
      ["Staged","RejectWindow","Predecessor or manifest mismatch","Held","Keep the last committed state."],
    ],[
      ["Recovered publication","ContinueSweep SealWindow ApplyWindow","Live","Only the replacement attempt reaches consumers."],
      ["No change","UnchangedWindow","Quiet","No downstream task."],
      ["No progress","StopSweep","Held","Retain the previous cursor."],
      ["Concurrent update","SealWindow RejectWindow","Held","Do not overwrite the winning revision."],
    ]),
  },
  {
    id:"banking.posted-entry",industry,title:"Match a posted GBP debit and monitor corrections",pattern:"Pending lineage and exact value",
    summary:"Bind a pending replacement to its signed posted value. Send a debit candidate and withdraw it if a later bank update supersedes it.",
    keywords:"Plaid accounting integration bank reconciliation pending posted GBP FX statement transaction payment debit correction modified removed",
    owner:"A matcher owns one case and the immutable published evidence. A change consumer monitors subsequent committed revisions.",
    identity:"Pin case, Item and account scope, original pending ID, committed revision, payload digest and expected pence. Route later edits to the original candidate.",
    invariant:"Only a linked posted GBP outflow at the required value becomes a candidate. A candidate is evidence for matching and grants no payment authority.",
    recovery:"Roll a still-pending case into a fresh assessment on the next committed window. Review changed or missing evidence before any accounting correction.",
    composition:{
      level:"Workflow",
      components:[
        part("pending-lineage","Resolve the pending replacement","Require the removed prior ID and a distinct posted addition linked by pending_transaction_id in the complete update."),
        part("debit-sign","Check signed posted value","Use the new transaction ID and exact GBP pence. Stop on pending rows, inflows, unknown currencies or amount variance."),
        part("debit-revision","Monitor later changes","Withdraw the candidate once if the same ID is modified or removed by a later committed revision."),
      ],
      storage:"Persist the source revision, evidence digest, pending and posted IDs, signed amount, candidate and withdrawal outbox under one unique case key.",
      failure:"Hold unlinked additions for manual matching. After publication a later change reopens the case without reversing an accounting entry.",
    },
    reference:ref("PostedEntry","Drives three typed child checks. The fixture returns a synthetic GBP 80.00 debit candidate and tests conflicting snapshots and later withdrawal."),
    ...chart("Following",["Held","Revoked"],[
      ["Following","PendingOnly","No removal or posted addition yet","Following","Keep the pending reference."],
      ["Following","LineageGap","Missing match or expired hold","Held","Withhold the candidate."],
      ["Following","Replacement","A linked replacement ID is available","Pricing","Check the posted amount for that ID."],
      ["Pricing","Mismatch","Final row fails the signed GBP check","Held","Stop without emitting debit evidence."],
      ["Pricing","DebitMatched","Positive posted pence match the mandate","Candidate","Emit one candidate with scope and revision."],
      ["Candidate","OlderRevision","Outdated edit arrived late","Candidate","Ignore the old edit."],
      ["Candidate","RevisedPosting","Later committed modification or removal","Revoked","Withdraw the candidate for investigation."],
    ],[
      ["Linked debit","PendingOnly Replacement DebitMatched","Candidate","One candidate and an active correction watch."],
      ["Missing pairing","LineageGap","Held","No inferred match."],
      ["Unexpected amount","Replacement Mismatch","Held","Do not adjust the mandate."],
      ["Subsequent correction","Replacement DebitMatched OlderRevision RevisedPosting","Revoked","Withdraw once, leaving previous audit evidence intact."],
    ]),
  },
  {
    id:"banking.feed-reconciliation",industry,title:"Plaid bank feed reconciliation service",pattern:"Checkpointed debit evidence",
    summary:"Carry a complete bank feed update into debit matching. Reopen a stale reconciliation when a posted transaction changes.",
    keywords:"Plaid Transactions sync banking accounting integration bank feed financial statement FX settlement correction reconciliation",
    owner:"The bank feed service owns the committed projection. Treasury owns matching and the review queue for superseded evidence.",
    identity:"Bind the case to one account, transaction lineage, feed generation and exact GBP mandate. Store the committed revision, cursor and immutable batch digest.",
    invariant:"A complete update and correlated posted debit must agree before offering one candidate. Earlier withdrawal blocks a delayed candidate and later withdrawal reopens review.",
    recovery:"Replay the durable notices under the same case fence. Check for an existing withdrawal before use and reconcile any downstream journal separately.",
    composition:{
      level:"System",
      components:[
        part("sync-window","Publish an authoritative local snapshot","Supply a committed batch receipt. Never match an intermediate page or a cursor still held by a failed worker."),
        part("posted-entry","Observe and invalidate debit matches","Return the same scope, revision and digest with the exact amount. Deliver withdrawals to this case even after publication."),
      ],
      storage:"Commit feed rows and cursor together. Place the match task in the same outbox. At intake persist a unique candidate or withdrawal with the case revision.",
      failure:"Park premature events durably until their parent exists. If a withdrawal overtakes a candidate, prevent publication. Reopen any downstream match already using the candidate.",
    },
    reference:ref("FeedReconciliation","The integration test passes a completed sync window through posted debit matching and checks both delivery orders for a correction. No bank or ledger API calls."),
    ...chart("Syncing",["Review"],[
      ["Syncing","PublishedBatch","A new committed batch matches the account scope","Checking","Inspect the exact revision and digest."],
      ["Syncing","SyncFailure","The update cannot be published","Review","Retain the previous projection."],
      ["Checking","NoMatch","The matcher cannot establish a valid candidate","Review","Route the exception without publication."],
      ["Checking","EarlyWithdrawal","A newer withdrawal precedes its candidate","Review","Close the path to a delayed offer."],
      ["Checking","ExactOffer","Mandate, receipt, posted ID and amount agree","Observed","Offer the debit reference for reconciliation."],
      ["Observed","LaterWithdrawal","A later revision withdraws the same posted ID","Review","Reopen the linked reconciliation once."],
    ],[
      ["Observed debit","PublishedBatch ExactOffer","Observed","Publish a debit candidate, without settlement authority."],
      ["Source interruption","SyncFailure","Review","No candidate escaped."],
      ["Match exception","PublishedBatch NoMatch","Review","No automatic ledger effect."],
      ["Out-of-order correction","PublishedBatch EarlyWithdrawal","Review","A delayed candidate cannot reopen the path."],
      ["Later removal","PublishedBatch ExactOffer LaterWithdrawal","Review","Reopen the previously offered debit."],
    ]),
  },
];
