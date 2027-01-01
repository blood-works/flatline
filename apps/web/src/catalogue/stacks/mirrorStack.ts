import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const industry = "API synchronisation";
function reducer(symbol: string, scope: string) {
  const file = "apps/demo/tests/stacks/mirror_stack_tests.blood";
  return example(symbol, "Pure orchestration over synthetic run and receipt handles. " + scope, file, file, symbol);
}

export const mirrorStack: Workflow[] = [
  {
    id: "mirror.table-collection", industry, title: "Join DynamoDB and BigQuery table inventories",
    pattern: "Independent traversal checkpoints",
    summary: "Collect one AWS region and one BigQuery dataset concurrently. Release the pair of observation manifests only after both traversals seal.",
    keywords: "AWS DynamoDB ListTables Google BigQuery tables list API pagination fan-in partial inventory analytics metadata",
    owner: "Each provider reader owns its page budget, continuation registry and current attempt. The collector owns the pair of expected run keys and the decision to merge.",
    identity: "Pin tenant, catalogue generation, API versions, authorisation scope, region and AWS account or Google project and dataset. Use provider-specific run and receipt namespaces. Never compare raw continuation values across providers.",
    invariant: "Each branch contributes one immutable receipt for a fully staged traversal. A valid empty listing needs its own receipt. No listing proves deletion or simultaneous observation across services.",
    recovery: "Resume only a saved token with its original scope. An expired cursor, exhausted budget, partial scope, conflicting receipt or repeated token blocks the pair. Start a new generation after resolving the cause. Do not reuse a seal from the failed generation.",
    reference: reducer("InventoryPair", "Tests both arrival orders, run fences, empty handles and conflicting receipts. Component adapters validate page contents, timers and complete traversal evidence."),
    composition: {
      level: "Workflow",
      components: [
        { id: "pages.aws-dynamodb-list-tables", role: "Read one DynamoDB account and region", contract: "Stage TableNames and save LastEvaluatedTableName before using it as ExclusiveStartTableName. Seal the AWS run only after the final page is durable." },
        { id: "pages.google-bigquery-v2-tables-list", role: "Read one BigQuery dataset", contract: "Bind projectId and datasetId. Stage tables and persist nextPageToken before following it as pageToken. Return the Google run and manifest handle on completion." },
        { id: "resilience.backoff", role: "Pace confirmed pre-send failures", contract: "Each branch retains its own retry budget and due time. Reclaim the same page only on an eligible wake after proven non-dispatch. Exhaustion yields Blocked. Reconcile uncertain staging separately." },
      ],
      storage: "Store independent page journals and protected tokens. Serialise seal acceptance by catalogue generation. Commit the pair and one MergeObservations outbox entry together.",
      failure: "A partial branch keeps both manifests private. A duplicate seal from one provider cannot replace the other. Quarantine conflicting payloads even when their run keys match.",
    },
    ...chart("Gathering", ["Paired","Incomplete"], [
      ["Gathering","Wrong","Ticket differs from the selected provider run","Gathering","Reject the obsolete receipt."],
      ["Gathering","First","First current provider supplies a positive seal","Gathering","Store that provider receipt only."],
      ["Gathering","Replay","Identical provider and seal repeated","Gathering","Keep waiting for the other provider."],
      ["Gathering","Conflict","Another seal for the same provider run","Incomplete","Hold the pair and keep the current inventory."],
      ["Gathering","Blocked","Current traversal cannot complete safely","Incomplete","Keep both sources unpublished."],
      ["Gathering","Pair","Other provider supplies a current durable seal","Paired","Emit AWS and Google handles in fixed order."],
    ], [
      ["Google first","First Replay Wrong Pair","Paired","Deliver one ordered pair after the AWS seal arrives."],
      ["AWS first","First Pair","Paired","Keep the same pair order regardless of timing."],
      ["One traversal incomplete","First Blocked","Incomplete","Never publish the other provider alone."],
      ["Manifest changed","First Conflict","Incomplete","Do not overwrite the original receipt."],
    ]),
  },
  {
    id: "mirror.inventory-build", industry, title: "Prepare a table inventory at a local revision",
    pattern: "Contiguous replay under a writer fence",
    summary: "Overlay both observation manifests on a consistent copy of the local inventory. Catch up with local catalogue edits before proposing a reader switch.",
    keywords: "inventory shadow projection replay offsets local journal watermark catalogue build schema cutover checkpoint",
    owner: "One builder owns the private generation. A local catalogue writer owns a dense ordered journal of metadata edits and the final freeze. Remote services continue changing independently.",
    identity: "Bind tenant, generation, previous reader pointer, pair of manifests, schema, local baseline offset and builder epoch. Deduplicate replay writes by generation and local offset with payload verification.",
    invariant: "Apply observations as provider-qualified upserts. Keep unobserved entries with their last-seen metadata. Replay local changes in order. The final watermark covers local commits only. Preparation cannot change the reader pointer.",
    recovery: "Reload candidate rows and their durable checkpoint together. Reconcile uncertain writes by the original sink receipt. Recover gaps before continuing. Abandon a lost fence before proposal and restart from a fresh local baseline.",
    reference: reducer("InventoryBuild", "Checks positive progress without overflow, gaps, epoch equality and exact watermark validation. Adapters own baseline consistency, merge policy, receipt authentication and the local write freeze."),
    composition: {
      level: "Workflow",
      components: [
        { id: "data.incremental-sync", role: "Commit each replayed local edit", contract: "For one ordered partition emit Saved(offset) only after a matching durable write receipt. Reconcile unknown effects explicitly. Advance acknowledges the already persisted checkpoint." },
        { id: "data.projection-rebuild", role: "Fence local cutover", contract: "Start after baseline validation. Freeze local writers and drain pending commits before recording the final mark. Delegate Switch to the parent with the still-live epoch only after validation at that mark." },
      ],
      storage: "Persist baseline, manifests and local checkpoint with candidate rows. Commit the final mark and freeze ownership durably. The parent owns the proposal outbox and pointer transaction.",
      failure: "A missing offset stalls the candidate without affecting current reads. On validation failure revoke the builder fence and retire the candidate before proposal. After proposal the parent must establish the pointer outcome first.",
    },
    ...chart("Replaying", ["Prepared","Abandoned"], [
      ["Replaying","Replay","Previously committed local edit","Replaying","Ignore the duplicate receipt."],
      ["Replaying","Gap","Receipt skips a local offset","Replaying","Seek the missing edit."],
      ["Replaying","Saved","Next contiguous durable receipt for this epoch","Replaying","Advance the checkpoint."],
      ["Replaying","Freeze","Local writes drained and mark at or above progress","Frozen","Pin the final local offset."],
      ["Replaying","LostFence","Epoch invalidated before freeze","Abandoned","Retire the candidate."],
      ["Frozen","Premature","Checkpoint below the mark","Frozen","Reject early validation."],
      ["Frozen","Gap","Receipt skips an edit or exceeds the mark","Frozen","Keep the prior checkpoint."],
      ["Frozen","Saved","Next durable receipt up to the mark","Frozen","Advance one offset."],
      ["Frozen","Validate","Exact mark, contents validated and epoch intact","Prepared","Send a cutover proposal."],
      ["Frozen","LostFence","Local ownership lost before proposal","Abandoned","Retire without switching."],
    ], [
      ["Live catch-up","Replay Gap Saved Freeze Premature Gap Saved Saved Validate","Prepared","Start at 20, apply 21, freeze at 23 and require both tail edits."],
      ["Quiet journal","Freeze Validate","Prepared","An unchanged local mark requires no extra write."],
      ["Lost lease","LostFence","Abandoned","Discard only the private candidate."],
      ["Broken freeze","Freeze LostFence","Abandoned","Do not issue a cutover proposal."],
    ]),
  },
  {
    id: "mirror.analytics-inventory", industry, title: "Cross-provider analytics table inventory",
    pattern: "Paired observations and recoverable reader cutover",
    summary: "Publish a searchable catalogue of observed DynamoDB and BigQuery tables without inferring deletion from absence. Resolve an uncertain reader switch before releasing the local write fence.",
    keywords: "cloud analytics metadata discovery AWS DynamoDB Google BigQuery mirror ingestion integration inventory projection pointer reconciliation",
    owner: "The inventory coordinator owns the active generation, cutover intent and local writer handoff. Collection and projection run independently of production readers. Each provider remains authoritative for its own resources.",
    identity: "Pin tenant, old pointer revision, fresh target generation, source scopes, manifest pair and final local offset. Qualify resource identities by provider and full scope. Never join unrelated tables by display name.",
    invariant: "The pointer can switch only with both manifests, validated contents, an unchanged old pointer, exact checkpoint and a live writer fence. Never remove data based on list absence. Readers see a local generation with observation times, without a cross-cloud snapshot guarantee.",
    recovery: "After lost acknowledgement inspect the pointer and durable cutover receipt under exclusive ownership. Explicitly reconcile the original intent. A verified old pointer requires proof that no delayed commit remains possible. Keep writes fenced on inconclusive evidence.",
    reference: reducer("InventoryMirror", "The system test joins both workflows and reconciles a lost switch reply. A separate SQLite close and reopen test parks an uncertain staging intent, reconciles it and issues the next DynamoDB read once. Provider observations and storage receipts are synthetic."),
    composition: {
      level: "System",
      components: [
        { id: "mirror.table-collection", role: "Collect independent observations", contract: "MergeObservations supplies Pair with two sealed manifests. KeepCurrent maps to Blocked. No candidate may start from an incomplete traversal." },
        { id: "mirror.inventory-build", role: "Prepare the replacement generation", contract: "Build takes the target generation and both manifests. Propose carries that generation and the frozen local mark. Retire maps to Abort before switch dispatch." },
      ],
      storage: "Persist per-source journals, immutable generation rows and one cutover record. Atomically compare the old pointer and live fence, publish the new pointer and save its consumer resume offset. Deduplicate resume commands by generation and mark.",
      failure: "Before cutover, retain current reads and clean up only private rows. During an ambiguous switch suspend cleanup and writer release. Resume on the verified active generation after the saved offset. Require independent authoritative evidence for removal.",
    },
    ...chart("Collecting", ["Published","Retained"], [
      ["Collecting","Blocked","Partial or conflicting provider run","Retained","Keep the current inventory."],
      ["Collecting","Pair","Two positive seals for this generation","Building","Build a private candidate."],
      ["Building","Stale","Proposal names another epoch","Building","Reject the obsolete proposal."],
      ["Building","Abort","Builder retired before proposal","Retained","Preserve current reads."],
      ["Building","Prepared","Current generation validated at the local mark","Switching","Request one conditional pointer change."],
      ["Switching","Switched","Matching committed generation and offset","Published","Resume after the saved offset."],
      ["Switching","Lost","Pointer outcome uncertain","Reconciling","Inspect authoritative cutover evidence."],
      ["Reconciling","Mismatch","Wrong mark or ordinary late reply","Reconciling","Keep writes fenced."],
      ["Reconciling","VerifiedNew","Explicit reconciliation confirms target and mark","Published","Resume the committed generation."],
      ["Reconciling","VerifiedOld","Old pointer confirmed and late commit excluded","Retained","Keep the old generation and restore its writer."],
    ], [
      ["Cutover","Pair Stale Prepared Switched","Published","Only the current builder may request the switch."],
      ["Incomplete scope","Blocked","Retained","No candidate or removal."],
      ["Builder lost ownership","Pair Abort","Retained","Never dispatch the switch."],
      ["Commit acknowledgement lost","Pair Prepared Lost Mismatch VerifiedNew","Published","Recover the exact pointer without repeating the change."],
      ["Switch definitively absent","Pair Prepared Lost VerifiedOld","Retained","Restore only the confirmed old writer."],
    ]),
  },
];
