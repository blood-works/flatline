import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Public administration";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/tender_stack_tests.blood";
  return example(symbol, "Read-only projection of synthetic public releases. " + scope, file, file, symbol);
}
function ocds(path:string, section:string, rule:string, boundary:string):Authority {
  return {publisher:"Open Contracting Partnership", title:"OCDS 1.1.5 · " + (path === "reference" ? "Release Reference" : "Codelists"),
    url:"https://standard.open-contracting.org/latest/en/schema/" + path + "/", section, rule, boundary};
}

export const tenderMachines: Workflow[] = [
  {
    id:"tender.procedure-status", industry, title:"Classify the published tender outcome",
    pattern:"Procedure status projection", keywords:"OCDS public procurement tenderStatus planned active complete unsuccessful withdrawn cancelled",
    summary:"Separate a completed tender from an unsuccessful or cancelled process and from a withdrawn publication.",
    owner:"The contracting authority reports the status. A transparency portal projects the status of one contracting process.",
    identity:"Bind publisher, open contracting ID (ocid), tender identifier and source release ID. Verify chronology independently of delivery order.",
    invariant:"Tender completion permits an award lookup only. Withdrawal ends tracking under this ocid without asserting that the tender was cancelled.",
    recovery:"Fetch missing releases before accepting a skipped stage. Retain cancelled and unsuccessful histories separately. Rebuild after a correction.",
    source:ocds("codelists","Tender Status · tenderStatus",
      "The tender vocabulary distinguishes planned, active, complete, cancelled, unsuccessful and withdrawn processes.",
      "A local forward history requires an observed active stage before completion. This is not a mandatory OCDS transition sequence."),
    reference:reducer("TenderPhase","Tests the observed active stage and distinct terminal outcomes. The adapter supplies a validated ordered history."),
    ...chart("Planned",["Complete","Cancelled","Unsuccessful","Withdrawn"],[
      ["Planned","Active","Procedure under way","Active","Track this tender."],
      ["Planned","Withdrawn","Publisher ends reporting under this ocid","Withdrawn","Stop following the identifier."],
      ["Active","Complete","Tender stage complete","Complete","Look for award records."],
      ["Active","Cancelled","Authority reports cancellation","Cancelled","Record cancellation."],
      ["Active","Unsuccessful","Authority reports no successful outcome","Unsuccessful","Retain unsuccessful status."],
      ["Active","Withdrawn","No more reporting under this ocid","Withdrawn","Retain the publication history."],
    ],[
      ["Completed tender","Active Complete","Complete","No automatic award."],
      ["Abandoned","Active Cancelled","Cancelled","No award lookup."],
      ["Unsuccessful process","Active Unsuccessful","Unsuccessful","Record the separate outcome."],
      ["Early withdrawal","Withdrawn","Withdrawn","No cancellation inferred."],
      ["Publication withdrawn","Active Withdrawn","Withdrawn","Keep the previous releases."],
    ]),
  },
  {
    id:"tender.award-status", industry, title:"Follow a proposed public award",
    pattern:"Proposal to reported decision", keywords:"OCDS awardStatus pending active cancelled unsuccessful supplier award",
    summary:"Track the selected award separately from the overall tender. Wait for its active status before linking contracts.",
    owner:"The awarding authority publishes the outcome. A reader owns one award timeline within the process.",
    identity:"Key by publisher, ocid, award ID and immutable release. Do not identify an award from supplier name alone.",
    invariant:"Pending is provisional. Only the designated active award enables this lookup. An unsuccessful award does not establish the result of other awards.",
    recovery:"Quarantine mismatched award references. Hold missing active status for review and start a new projection if later publications revise the decision.",
    source:ocds("codelists","Award Status · awardStatus",
      "Pending identifies a proposal. Active indicates an award in force. Cancelled and unsuccessful distinguish other outcomes.",
      "Follows one pending award to its first reported decision. Further changes and multiple awards are separate histories."),
    reference:reducer("AwardRecord","Tests selected identity and proposal outcomes. Verify the award within its contracting process externally."),
    ...chart("Proposed",["InForce","Cancelled","Unsuccessful"],[
      ["Proposed","Pending","Award remains proposed","Proposed","Wait for the next release."],
      ["Proposed","Other","Different award ID","Proposed","Reject the association."],
      ["Proposed","Active","Selected award now active","InForce","Read linked contracts."],
      ["Proposed","Cancelled","Proposal cancelled","Cancelled","Keep award history."],
      ["Proposed","Unsuccessful","Award could not be made","Unsuccessful","Record the unsuccessful result."],
    ],[
      ["Later confirmation","Pending Other Active","InForce","Read contracts for the selected award."],
      ["Cancellation","Cancelled","Cancelled","No active award inferred."],
      ["Failed award","Unsuccessful","Unsuccessful","Do not close unrelated awards."],
    ]),
  },
  {
    id:"tender.contract-status", industry, title:"Separate unsigned cancellation from contract termination",
    pattern:"Contract lifecycle classification", keywords:"OCDS contractStatus awardID contract pending active terminated cancellation",
    summary:"Preserve the distinction between an unsigned proposal ending and an active contract coming to a close.",
    owner:"The publication reader records the contracting authority’s published status for one linked contract.",
    identity:"Use ocid, contract ID, related award ID and release identity. Hold the contract link fixed during one history pass.",
    invariant:"This profile records termination after an observed active contract. Termination alone cannot establish successful completion or early failure.",
    recovery:"Retrieve missing history on premature termination or conflicting award references. Request the authority’s recorded reasons separately from status.",
    source:ocds("codelists","Contract Status · contractStatus",
      "Pending precedes effectiveness. Cancellation describes a pre-signature end. Termination covers the end of a contract previously in force.",
      "One reported contract from proposal to closure. Contract linkage is validated using the Release Reference. No assessment of legal validity."),
    reference:reducer("PublicContract","Tests award equality and incompatible closing reports. The adapter validates release order and contract identity."),
    ...chart("Pending",["Cancelled","Terminated"],[
      ["Pending","Other","Award reference differs","Pending","Reject the link."],
      ["Pending","Activate","Contract reported active","Active","Record the effective stage."],
      ["Pending","Cancel","Cancelled before signature","Cancelled","Keep the unsigned outcome."],
      ["Active","WrongClosure","Cancellation after activation","Active","Investigate the conflict."],
      ["Active","End","Active contract reported terminated","Terminated","Record the end without assuming cause."],
    ],[
      ["Proposal cancelled","Cancel","Cancelled","No signed stage."],
      ["Linked closure","Other Activate End","Terminated","Record only the linked history."],
      ["Contradictory report","Activate WrongClosure","Active","Do not erase the active stage."],
    ]),
  },
  {
    id:"tender.amendment-releases", industry, title:"Resolve the before and after releases of an amendment",
    pattern:"Declared release pair", keywords:"OCDS amendment releaseID amendsReleaseID contract awardID comparison change",
    summary:"Compare the two releases named in a contract amendment without assuming that retrieval order or adjacent publication dates identify them.",
    owner:"The publication archive owns immutable releases. An amendment reader resolves both references within the same contracting process.",
    identity:"Bind publisher, ocid, contract, awardID and amendment ID. Intern release IDs within that ocid. Check conflicting payloads before treating a delivery as a replay.",
    invariant:"Require two distinct references for this comparison. Always present the declared baseline first. A generic update or an unrelated later release cannot replace a missing side.",
    recovery:"Buffer whichever release arrives first. Retrieve the missing reference from the same process archive. Escalate missing optional references as insufficient evidence for this feature.",
    source:ocds("reference","Contract · awardID and Amendment · amendsReleaseID, releaseID",
      "A contract references its award. The amendment can identify releases carrying the values before and after the amendment.",
      "This comparison profile requires both optional links. The adapter resolves cumulative values under OCDS merge rules and validates contract membership."),
    reference:reducer("AmendmentPair","Tests exact identity, duplicate delivery and both retrieval orders. The actual comparison and release compilation are separate."),
    ...chart("Awaiting",["Linked"],[
      ["Awaiting","Before","Referenced original arrived","Before","Keep the baseline."],
      ["Awaiting","After","Referenced amending release arrived","After","Keep the successor."],
      ["Awaiting","Other","Unrelated publication","Awaiting","Reject the release."],
      ["Before","After","Referenced successor arrived","Linked","Compare baseline to successor."],
      ["After","Replay","Successor delivered twice","After","Ignore the replay."],
      ["After","Before","Referenced original arrived","Linked","Restore declared order."],
    ],[
      ["Forward read","Before After","Linked","One ordered comparison."],
      ["Reverse delivery","After Replay Before","Linked","Compare the same pair once."],
      ["Missing successor","Other Before","Before","No guessed successor."],
    ]),
  },
];

export const tenderStack: Workflow[] = [
  {
    id:"tender.selection-history", industry, title:"Trace a tender to the nominated award",
    pattern:"Independent procedure and award stages", keywords:"OCDS ocid award procurement transparency public contracting nomination",
    summary:"Follow one nominated award after a completed tender without attributing its result to every lot.",
    owner:"The reporting office selects the award to inspect. The archive supplies independent procedure and award histories.",
    identity:"Pin publisher, ocid, process history cut and target award. Maintain the original tender outcome and exact award release references.",
    invariant:"Tender completion enables a lookup. Only an active matching award can continue to contract tracking.",
    recovery:"Buffer early award releases until the procedure history is available. Recheck the selected award at the same history cut before tracking contracts.",
    reference:reducer("SelectionHistory","Checks nominated award identity and outcome routing. The adapter validates the process boundary and release sequence."),
    composition:{
      level:"Workflow",components:[
        {id:"tender.procedure-status",role:"Check the tender",contract:"ReviewAwards opens the nominated award lookup. Other outcomes end this projection while preserving their distinct reasons."},
        {id:"tender.award-status",role:"Follow the selected award",contract:"ReadAward takes the nominated ID. Active returns BindAward for that ID only. KeepHistory closes the branch."},
      ],
      storage:"Keep both status histories with their originating releases. Commit the selected award and downstream lookup intent together.",
      failure:"Other lots remain independent. A missing or invalid status cannot create a positive selection.",
    },
    ...chart("Tender",["Selected","Ended"],[
      ["Tender","Complete","Completed tender and nominated award","Award","Read the award."],
      ["Tender","Stopped","Procedure outside the active reporting path","Ended","Retain the reason."],
      ["Award","Other","Outcome for another award","Award","Reject the match."],
      ["Award","Active","Selected award in force","Selected","Bind the award."],
      ["Award","Failed","Selected award cancelled or unsuccessful","Ended","Close this lookup."],
    ],[
      ["Active award","Complete Other Active","Selected","Bind only the nominated award."],
      ["No award","Stopped","Ended","No lookup launched."],
      ["Award failed","Complete Failed","Ended","No contract inferred."],
    ]),
  },
  {
    id:"tender.contract-history", industry, title:"Link an active contract to its published amendment",
    pattern:"Signed stage and version comparison", keywords:"OCDS signed contract amendment comparison release pair history",
    summary:"Inspect one amendment of a reported active contract and file the comparison under its original award.",
    owner:"A contract reader owns a fixed contract and amendment within the selected process. A separate archive reader compares the declared releases.",
    identity:"Pin the selected award, contract ID, amendment and immutable comparison handle. Require the contract awardID to match in both compiled versions.",
    invariant:"Only a verified active stage opens amendment inspection. A comparison from another amendment cannot fill the pending request.",
    recovery:"Re-resolve missing releases before comparing. Quarantine an invalid link. A corrected contract starts a separate review of the newly compiled versions.",
    reference:reducer("ContractHistory","Tests stage ordering, award correlation and comparison identity. The reader compiles and compares the two publication states."),
    composition:{
      level:"Workflow",components:[
        {id:"tender.contract-status",role:"Follow contract state",contract:"RecordSigned supplies Signed for the linked award. Unsigned cancellation and later termination without a selected amendment close this branch."},
        {id:"tender.amendment-releases",role:"Compare declared histories",contract:"Inspect pins a pair. Compare requests a deterministic comparison of both states. Compared requires the exact stored result."},
      ],
      storage:"Persist the signed-stage reference, amendment identity, release pair and comparison receipt before emitting File.",
      failure:"Missing references leave comparison unavailable. Never infer an amendment from an arbitrary update.",
    },
    ...chart("Proposed",["Documented","Closed"],[
      ["Proposed","Signed","Linked contract reported active","Active","Save the stage."],
      ["Proposed","Cancelled","Contract cancelled before signature","Closed","End the lookup."],
      ["Active","Terminated","Contract ended before selected amendment","Closed","Preserve the termination."],
      ["Active","Amendment","Target amendment identified","Reading","Resolve both references."],
      ["Reading","Stale","Comparison names another amendment","Reading","Reject the receipt."],
      ["Reading","Compared","Linked comparison complete","Documented","File the result."],
    ],[
      ["Amendment resolved","Signed Amendment Stale Compared","Documented","One matching comparison."],
      ["Proposal ended","Cancelled","Closed","No active contract."],
      ["No selected change","Signed Terminated","Closed","No invented amendment."],
    ]),
  },
  {
    id:"tender.publication-archive", industry, title:"Open contracting amendment archive",
    pattern:"Process-scoped publication history", keywords:"OCDS open contracting public sector procurement tender contract transparency amendment",
    summary:"Trace one public contracting process from a tender to an award, a linked contract and a documented amendment comparison.",
    owner:"The transparency office owns the read-only index. Publishers remain authoritative for status and amendment meaning. No procurement actions are performed.",
    identity:"Scope one review to publisher, ocid, nominated award, contract, amendment and release-set generation. Bind each component message to that same review.",
    invariant:"Only a matching award and verified comparison may enter the index. A closed branch preserves its original evidence without implying a successful procedure.",
    recovery:"Pin the release set during reconstruction. A correction invalidates the candidate. Rebuild under a fresh generation and retain the superseded evidence for audit.",
    reference:reducer("TenderArchive","Integration drives both workflows and a reverse-order release pair. Source retrieval, merge semantics and comparison storage are adapter responsibilities."),
    composition:{
      level:"System",components:[
        {id:"tender.selection-history",role:"Bind the selected award",contract:"BindAward supplies Selected. A stopped branch retains its procedure or award outcome without starting a contract search."},
        {id:"tender.contract-history",role:"Produce amendment evidence",contract:"Follow opens the linked contract timeline. File supplies award and comparison handle. Close records an ended branch."},
      ],
      storage:"Use separate immutable release storage and derived indexes. Atomically compare the active generation and write the evidence pointer with the inbox receipt.",
      failure:"Quarantine mixed publication cuts and conflicting release IDs. Keep the previous validated index until the new review completes.",
    },
    ...chart("Selecting",["Closed","Published","Review"],[
      ["Selecting","Stopped","Procedure or award path ended","Closed","Keep the history."],
      ["Selecting","Selected","Target award active","Following","Read the contract."],
      ["Following","Wrong","Evidence for another award","Following","Reject the receipt."],
      ["Following","Filed","Verified comparison for this award","Published","Index the comparison."],
      ["Following","Ended","Contract path ended","Closed","Retain the closing outcome."],
      ["Following","Superseded","Release set corrected","Review","Rebuild the history."],
    ],[
      ["Published amendment","Selected Wrong Filed","Published","Only the current award is indexed."],
      ["Procedure stopped","Stopped","Closed","No contract lookup."],
      ["Contract ended","Selected Ended","Closed","No comparison fabricated."],
      ["Publisher correction","Selected Superseded","Review","Rebuild from immutable records."],
    ]),
  },
];
