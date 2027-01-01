import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const revision = "7720361cd78c7ac4116983211236cc9b3cc62724";
const origin = "https://github.com/apache/fineract-loan-origination/blob/" + revision + "/src/main/java/org/apache/fineract/los/";
const approval = "service/ApprovalWorkflowService";
const bridge = "bridge/DisbursementBridgeService";
const industry = "Banking";

function source(path: string, lines: string, section: string, rule: string, boundary: string): Authority {
  return {
    publisher: "Apache Software Foundation", title: "Apache Fineract Loan Origination · " + path.split("/").pop() + ".java",
    url: origin + path + ".java#" + lines, section, rule, boundary,
  };
}
const reviewSymbols = new Set([
  "LosLifecycle", "LosScoreCache", "LosOfficer", "LosDecision",
  "LosIntake", "LosPanel", "LosReviewDesk",
]);
function ref(symbol: string, scope: string) {
  const file = reviewSymbols.has(symbol)
    ? "apps/demo/tests/stacks/lending_review_stack_tests.blood"
    : "apps/demo/tests/stacks/lending_recovery_stack_tests.blood";
  return example(symbol, scope, file, file, symbol);
}
function part(slug: string, role: string, contract: string) {
  return { id: "lending." + slug, role, contract };
}

export const lendingMachines: Workflow[] = [
  {
    id: "lending.application", industry, title: "Fineract loan application lifecycle", pattern: "Explicit transition map",
    summary: "Follow the seven statuses in the LOS validator, including both ways out of referral and the final disbursement boundary.",
    keywords: "Apache Fineract microfinance origination LoanStateTransitionValidator DRAFT SUBMITTED UNDER_REVIEW REFERRED APPROVED REJECTED DISBURSED",
    source: source("statemachine/LoanStateTransitionValidator", "L97-L120", "buildTransitionMap · all eight directed edges",
      "Draft enters submission. Submitted enters review. Review can lead to approval, rejection or referral. Referral permits submission or direct review. Approved can become disbursed.",
      "The Java map governs status pairs only. The version check is an adapter guard. A permitted pair supplies no role, product or transaction evidence."),
    owner: "The LOS application aggregate owns the current status. The service layer must validate each business action separately.",
    identity: "Serialise by tenant and application reference. Check the persisted version against the expected one before accepting a requested status.",
    invariant: "Only eight of the 49 ordered pairs are legal. Both Rejected and Disbursed have no successors. Approval alone never proves a disbursement.",
    recovery: "After a version conflict, reload status and decision history. Do not replay a transition against the new version without fresh authorisation.",
    ...chart("Draft", ["Rejected", "Disbursed"], [
      ["Draft","Submit","Customer submission recorded","Submitted","Queue for staff review."],
      ["Submitted","Review","Staff starts review","UnderReview","Open the review cycle."],
      ["UnderReview","Refer","Recorded request for more information","Referred","Retain completed stages."],
      ["Referred","Resubmit","Customer submits again","Submitted","Return to the staff queue."],
      ["Referred","Resume","Staff returns directly to review","UnderReview","Resume the preserved stage."],
      ["UnderReview","Approve","Final approval recorded","Approved","Await independent disbursement evidence."],
      ["UnderReview","Reject","Rejection recorded","Rejected","End the application."],
      ["Approved","Disburse","Verified completion recorded by the bridge","Disbursed","Seal application status."],
    ], [
      ["Straight through","Submit Review Approve Disburse","Disbursed","One final change after verified completion."],
      ["Customer resubmission","Submit Review Refer Resubmit Review Reject","Rejected","No further status changes."],
      ["Staff resumes","Submit Review Refer Resume Approve","Approved","Wait for verified completion."],
    ]),
    reference: ref("LosLifecycle","Checks every ordered pair with an independent predecessor table and rejects stale versions for all 49 pairs."),
  },
  {
    id: "lending.score-record", industry, title: "Reuse an application’s saved score record", pattern: "Read before computation",
    summary: "On review entry, reuse an existing record. If it is missing, distinguish a newly persisted result from an absent applicant profile.",
    keywords: "Apache Fineract microfinance LOS credit scoring idempotent lookup referral resubmission profile",
    source: source("service/CreditScoringService", "L71-L125", "computeAndPersist and computeAndSave",
      "An existing score is returned unchanged. A miss invokes computation using the application profile and persists the result. Missing profiles raise an error.",
      "Record identity only. Incomplete represents a caught profile error. No scoring algorithm, applicant fields or automatic lending decisions are modelled."),
    owner: "The score repository owns application-level record identity. Review staff consume an opaque reference.",
    identity: "Look up by tenant and application. Bind each read to its current review generation even when the stored record predates a referral.",
    invariant: "A cache hit bypasses computation. Only a persisted record with a nonzero identifier can satisfy this check.",
    recovery: "On an interrupted write, reload the application record before any recomputation. Repair missing profile data through the authorised intake process.",
    ...chart("Lookup", ["Attached","Incomplete"], [
      ["Lookup","Existing","Persisted record found","Attached","Return the original identifier."],
      ["Lookup","Absent","No saved score","Missing","Await the profile-backed result."],
      ["Missing","Saved","New score durably recorded","Attached","Return its identifier."],
      ["Missing","NoProfile","Application profile unavailable","Incomplete","Surface the profile error."],
    ], [
      ["Referral resumes","Existing","Attached","Reuse the saved record."],
      ["First review","Absent Saved","Attached","Wait for persistence."],
      ["Profile missing","Absent NoProfile","Incomplete","No score reference."],
    ]),
    reference: ref("LosScoreCache","Tests hit, miss, missing profile, out-of-order save, stale lookup and duplicate delivery."),
  },
  {
    id: "lending.stage-officer", industry, title: "Resolve the officer for an approval stage", pattern: "Audit-derived role guard",
    summary: "Resolve the current stage from prior approvals. Check review status, comments, officer role and the same-stage decision history.",
    keywords: "Apache Fineract LOS loan officer credit committee branch manager duplicate approval referral",
    source: source(approval, "L96-L277", "record decision guards · resolveCurrentStage, validateStageMatchesRole, validateNoDuplicateOfficerDecision",
      "The number of approvals selects the current stage. Require review status, nonblank comments and the matching role. A prior non-REFER vote by this officer at this stage blocks another decision.",
      "Uses the default three-stage order and zero-based role indices. The Java duplicate check allows the referring officer to act again after re-entry. Authentication is external."),
    owner: "The approval service derives the active stage from the committed audit rows and authenticated staff identity.",
    identity: "Bind the application version, officer, stage configuration and decision request. Count approvals across the application and inspect duplicates within this stage.",
    invariant: "A refusal prevents this vote only. It cannot reject the loan. Referrals do not advance the approval count.",
    recovery: "Refresh the stage history on conflict. Route an exhausted stage list to configuration review. Never reuse an admission for a different ballot.",
    ...chart("Checking", ["Admitted","Refused"], [
      ["Checking","Eligible","Under review, comments supplied, matching stage and no blocking decision","Admitted","Return the current index."],
      ["Checking","WrongStage","Role differs from the resolved stage or the index is exhausted","Refused","Do not record a vote."],
      ["Checking","Duplicate","Same officer already decided here beyond referral","Refused","Retain the existing audit record."],
      ["Checking","InvalidContext","Review is closed or comments are blank","Refused","Reject the request."],
    ], [
      ["Same officer after referral","Eligible","Admitted","Keep the original stage."],
      ["Manager too early","WrongStage","Refused","Prevent a skipped stage."],
      ["Prior decision","Duplicate","Refused","No new decision."],
      ["Missing comments","InvalidContext","Refused","No application status change."],
    ]),
    reference: ref("LosOfficer","Checks the default three-stage profile, stage exhaustion, replay and a mismatched decision key."),
  },
  {
    id: "lending.stage-decision", industry, title: "Apply a recorded loan committee decision", pattern: "Final stage barrier",
    summary: "Translate one admitted vote into the next stage, a referral, rejection or dated final approval.",
    keywords: "Apache Fineract LOS approval workflow branch manager decision decidedAt UNDER_REVIEW",
    source: source(approval, "L121-L245", "applyTransition and final approvedOnDate assignment",
      "An intermediate approval leaves the application under review. Only the configured final approval changes status to approved and requires its recorded decision time. Referral and rejection change status immediately.",
      "One vote under the default three stages. The adapter supplies a validated timestamp presence flag. Service persistence and date conversion stay outside the reducer."),
    owner: "The approval service records the stage decision and application outcome within one transaction.",
    identity: "Pin tenant, application, expected stage index, ballot and workflow configuration. Carry the saved decision timestamp into the final write.",
    invariant: "Neither an intermediate approval nor an undated final decision can publish an approved application.",
    recovery: "Roll back an incomplete final write. Reconcile the ballot with the stage audit and application version before processing a new decision.",
    ...chart("Pending", ["Advance","Final","Referral","Rejection"], [
      ["Pending","Intermediate","Approval before the final stage","Advance","Return the next stage index."],
      ["Pending","Undated","Final approval lacks decision time","Pending","Reject the incomplete result."],
      ["Pending","Approve","Dated final approval","Final","Record final approval."],
      ["Pending","Refer","Officer requests additional information","Referral","Preserve the current stage."],
      ["Pending","Reject","Officer rejects the application","Rejection","Close the review."],
    ], [
      ["Officer passes","Intermediate","Advance","Remain under review."],
      ["Restored timestamp","Undated Approve","Final","Only the corrected evidence passes."],
      ["More information","Refer","Referral","No stage increment."],
      ["Decline","Reject","Rejection","No next stage."],
    ]),
    reference: ref("LosDecision","Tests all four dispositions, timestamp absence, stage correlation and repeat approval."),
  },
  {
    id: "lending.loan-match", industry, title: "Recover a loan creation by external reference", pattern: "Unique candidate verification",
    summary: "After an uncertain create, reconcile the external reference against the client and immutable product snapshot.",
    keywords: "Apache Fineract LOS bridge reconcileCreate externalId loan terms principal currency amortization recovery",
    source: source(bridge, "L436-L461", "reconcileCreate and verifyCreatedLoan (lines 617–652)",
      "Lookup by the stable external reference must locate a loan with a matching client, reference, product and validated terms. Absence or mismatch requires operator action.",
      "The bridge receives an optional candidate. This adapter additionally fails closed on multiple rows. The terms flag covers every field in verifyCreatedLoan, including precision, schedule, rates and strategy."),
    owner: "The LOS recovery worker compares Fineract loan evidence with the original validated snapshot.",
    identity: "Scope the read to tenant, operation UUID, external reference, request hash, step and fence. Carry the exact returned loan ID into the comparison.",
    invariant: "Only a unique matching loan can supply the remote ID. An empty lookup is never permission to send another create.",
    recovery: "Park ambiguous or missing candidates with the original correlation ID. Retry incomplete reads only under a current reconciliation lease.",
    ...chart("Searching", ["Linked","Escalated"], [
      ["Searching","Unique","Exactly one candidate with a valid ID","Comparing","Retain its loan ID."],
      ["Searching","Unresolved","Zero or multiple candidates, or missing ID","Escalated","Request operator review."],
      ["Comparing","Match","External ID, client and all terms agree","Linked","Return the verified loan ID."],
      ["Comparing","Conflict","Reference, client or terms differ","Escalated","Preserve the discrepancy."],
    ], [
      ["Lost create response","Unique Match","Linked","Recover one ID without a create."],
      ["No unique loan","Unresolved","Escalated","No command replay."],
      ["Wrong terms","Unique Conflict","Escalated","Do not advance approval."],
    ]),
    reference: ref("LosCreate","Tests candidate cardinality, identity substitution, each comparison category and stale read fencing."),
  },
  {
    id: "lending.approval-read", industry, title: "Reconcile a remote loan approval", pattern: "Alternative status indicators",
    summary: "Verify an uncertain remote approval using Fineract’s approved code or waiting-for-disbursal flag on the identified loan.",
    keywords: "Apache Fineract LOS isApproved waitingForDisbursal loanStatusType.approved readback",
    source: source(bridge, "L868-L873", "isApproved called by reconcileApproval (lines 464–474)",
      "A returned loan needs a status object. Either the approved code or the waiting-for-disbursal flag confirms approval. Other observations require investigation.",
      "This is remote approval at the approval step only. No inference from an active loan, LOS committee decision or command response."),
    owner: "Fineract owns remote status. The bridge only records the result of the correlated read.",
    identity: "Use tenant, operation, approval attempt, validated remote loan ID and current read generation.",
    invariant: "An absent status cannot confirm approval. Stale or unrelated loan responses cannot complete this step.",
    recovery: "Leave an unavailable read pending. Escalate a returned resource without approval evidence. Do not issue a second approval.",
    ...chart("Reading", ["Confirmed","Investigate"], [
      ["Reading","ApprovedCode","Status code equals loanStatusType.approved","Confirmed","Return the checked ID."],
      ["Reading","WaitingFlag","Status present, waiting for disbursal set and code differs","Confirmed","Accept the alternate indicator."],
      ["Reading","MissingApproval","Status absent or neither indicator true","Investigate","Hold the operation."],
    ], [
      ["Code confirms","ApprovedCode","Confirmed","Record the remote approval only."],
      ["Flag confirms","WaitingFlag","Confirmed","The alternate flag suffices."],
      ["Unknown status","MissingApproval","Investigate","No approval command."],
    ]),
    reference: ref("LosApproval","Tests missing status, each independent indicator, duplicate evidence and wrong IDs."),
  },
  {
    id: "lending.transfer-receipt", industry, title: "Inspect a disbursement transaction by external ID", pattern: "Reversal-sensitive receipt",
    summary: "Check the active loan and its externally identified transaction before accepting a candidate for comparison with loan history.",
    keywords: "Apache Fineract LOS disbursement transaction reversal externalId netDisbursalAmount amount date",
    source: source(bridge, "L527-L573", "verifyRemoteDisbursement · loan and transaction checks",
      "Require matching loan terms, active status and a transaction external ID. Verify amount, date, disbursement type, external ID, no reversal evidence and absent net disbursal amount.",
      "Boolean comparisons come from exact decimal, date and identifier checks in the adapter. A zero transaction ID represents missing evidence. Association history is checked separately."),
    owner: "The recovery reader compares the loan and external transaction resources against the approved application snapshot.",
    identity: "Scope both reads to the operation fence, loan ID, stored transaction external ID, approved amount and expected business date.",
    invariant: "Active status alone is insufficient. Manual reversal, reversal ID, reversal date or a supplied net amount invalidates the candidate.",
    recovery: "Preserve conflicting evidence for an operator. Reload incomplete reads with the same references. Never dispatch from an absent receipt.",
    ...chart("Loan", ["Candidate","Conflict"], [
      ["Loan","Active","Loan snapshot matches, active status verified and external ID recorded","Transaction","Read the correlated transaction."],
      ["Loan","BadLoan","Loan mismatch, inactive status or missing reference","Conflict","Stop receipt verification."],
      ["Transaction","Clean","Identifier, amount, date and type agree without reversal or net amount","Candidate","Retain transaction ID for the history check."],
      ["Transaction","BadReceipt","Receipt absent, ambiguous, mismatched or reversed","Conflict","Do not signal completion."],
    ], [
      ["Clean transaction","Active Clean","Candidate","History still required."],
      ["Missing reference","BadLoan","Conflict","No receipt lookup."],
      ["Reversal found","Active BadReceipt","Conflict","No completion."],
    ]),
    reference: ref("LosReceipt","Tests each reversal marker, amount, date, net amount presence, active loan guard and stale observations."),
  },
  {
    id: "lending.transaction-history", industry, title: "Cross-check the loan’s disbursement history", pattern: "Association cardinality",
    summary: "Compare the complete loan transaction association with the separately retrieved disbursement candidate.",
    keywords: "Apache Fineract LOS disbursement loan transaction history external ID duplicate reversal",
    source: source(bridge, "L574-L592", "verifyRemoteDisbursement · associated transaction list",
      "Count all rows marked as disbursements. Exactly one must exist and match the candidate’s transaction ID and the operation’s external ID.",
      "The association filter uses transaction type alone, including reversed disbursement rows. The reader must provide a complete list for the same loan."),
    owner: "The reconciliation worker joins the external-ID receipt to the loan transaction list.",
    identity: "Pin the same tenant, loan, operation, candidate ID and external reference across a complete read generation.",
    invariant: "Never select a preferred row from several disbursements. A unique row still needs both identifiers.",
    recovery: "Discard incomplete pages and stale scans. Escalate contradictions between complete sources without repeating a payment.",
    ...chart("Reading", ["Verified","Ambiguous","Mismatch"], [
      ["Reading","SoleMatch","One disbursement with both expected IDs","Verified","Return its transaction ID."],
      ["Reading","WrongCount","No disbursement or multiple disbursements","Ambiguous","Hold the complete list."],
      ["Reading","WrongIdentity","Sole row lacks either expected identifier","Mismatch","Preserve the discrepancy."],
    ], [
      ["Unique association","SoleMatch","Verified","One verified record."],
      ["Second reversed row","WrongCount","Ambiguous","Do not filter away the duplicate."],
      ["Reference conflict","WrongIdentity","Mismatch","No verified transaction."],
    ]),
    reference: ref("LosHistory","Tests empty and duplicate associations, each identifier, stale generation and replay."),
  },
];

export const lendingStack: Workflow[] = [
  {
    id: "lending.review-intake", industry, title: "Assemble a review file after submission or referral", pattern: "Application record join",
    summary: "Open a staff review only after observing the application under review and locating its saved score reference.",
    keywords: "Apache Fineract microfinance LOS underwriting staff referral review profile credit score intake",
    owner: "The intake coordinator projects evidence from the LOS application and score repository. It never computes creditworthiness.",
    identity: "Use a fresh review key for each entry into review. Bind tenant, application and source version to that key while allowing reuse of a stored score ID.",
    invariant: "A score ID alone cannot open review. Missing profile evidence holds intake without recording a rejection.",
    recovery: "Rebuild from a consistent application and score snapshot. Start a new intake generation after a profile correction, preserving the original audit record.",
    composition: {
      level: "Workflow",
      components: [
        part("application","Review entry","Accept UnderReview for the current application after submission or direct referral return."),
        part("score-record","Record resolver","Attach the persisted score identifier on a hit or completed save. Hold on a profile error."),
      ],
      storage: "Commit the review generation, source versions, score reference and ready signal atomically. A source transaction rollback invalidates the whole read.",
      failure: "Reject out-of-order records. Missing profile is a local intake exception. Only the LOS owns the application lifecycle.",
    },
    ...chart("Application", ["Ready","Held"], [
      ["Application","Premature","Score arrives before entry or for another generation","Application","Discard the unbound observation."],
      ["Application","Reviewing","Current application entered review","Record","Resolve the score record."],
      ["Record","Score","Record ID belongs to this review","Ready","Pass the review key to staff."],
      ["Record","MissingProfile","Score lookup cannot resolve an applicant profile","Held","Route to intake support."],
    ], [
      ["Direct return","Reviewing Score","Ready","Reuse the persisted record."],
      ["Out of order","Premature Reviewing Score","Ready","Only the correlated result counts."],
      ["Profile repair","Reviewing MissingProfile","Held","No ballot opened."],
    ]),
    reference: ref("LosIntake","Checks application-first ordering, current generation, missing profile and replay closure."),
  },
  {
    id: "lending.panel", industry, title: "Coordinate one staff approval ballot", pattern: "Role-bound decision routing",
    summary: "Join admission for the selected officer to the result of one decision and separate staff access failures from application outcomes.",
    keywords: "Apache Fineract LOS microfinance approval stages decision role admission audit referral",
    owner: "The panel coordinator reads the current audit position and routes a single staff decision.",
    identity: "Scope a ballot to tenant, application, ordered stage list, decision generation, officer and prior approval count. Use a fresh generation for every later ballot.",
    invariant: "Only the admitted stage may advance exactly one position. A blocked officer leaves the application undecided.",
    recovery: "Reconcile a missing outcome from the saved stage and application status. Do not reuse the ballot to solicit a second decision.",
    composition: {
      level: "Workflow",
      components: [
        part("stage-officer","Admission check","The admitted zero-based role index must equal the ballot’s stage. A refusal blocks this ballot only."),
        part("stage-decision","Decision reader","A recorded decision either advances one stage, approves at the final stage, refers or rejects."),
      ],
      storage: "Capture admission facts, stage configuration version, decision reference and outcome in one versioned ballot journal.",
      failure: "Quarantine inconsistent stage results. If admission fails, leave the loan unchanged and refresh staff assignment.",
    },
    ...chart("Officer", ["Next","Passed","Returned","Declined","Blocked"], [
      ["Officer","Denied","Officer cannot act on this stage","Blocked","Close this ballot without a decision."],
      ["Officer","Eligible","Admitted at the expected index","Voting","Resolve the audit decision."],
      ["Voting","Advance","Exactly one index forward before the final stage","Next","Open a new ballot generation."],
      ["Voting","Final","Dated approval at the final index","Passed","Return the final decision."],
      ["Voting","Refer","Referral recorded","Returned","Keep the current stage."],
      ["Voting","Reject","Rejection recorded","Declined","Return a terminal rejection."],
    ], [
      ["Officer mismatch","Denied","Blocked","No application rejection."],
      ["Committee advances","Eligible Advance","Next","Carry one new index."],
      ["Branch decision","Eligible Final","Passed","No disbursement."],
      ["Needs information","Eligible Refer","Returned","Retain stage."],
      ["Rejected application","Eligible Reject","Declined","Record the distinction from officer refusal."],
    ]),
    reference: ref("LosPanel","Tests denial, stage skipping, finality, referral, rejection, stale keys and duplicate decisions."),
  },
  {
    id: "lending.review-desk", industry, title: "Microfinance application review and referral desk", pattern: "Resumable approval sequence",
    summary: "Track a three-stage review across requests for more information, resubmission and a final staff disposition.",
    keywords: "Apache Fineract microfinance LOS loan origination banking application referral officer committee manager",
    owner: "The local review desk maintains a read model. The LOS owns the application, applicant records and authoritative stage decisions.",
    identity: "Partition by tenant and application. Bind each strictly increasing key to an immutable review or ballot generation. Restore the original stage from the approval count.",
    invariant: "A referral reopens intake at the same stage. Only the final stage can close as approved. Stale outcomes cannot skip stages or authorise funds.",
    recovery: "Restore the current stage and generation from the committed audit. Reconcile missing review evidence before accepting a resume. Escalate stale stage configurations for manual correction.",
    composition: {
      level: "System",
      components: [
        part("review-intake","Review file","Require a current review key and a saved score ID on initial entry and each return. Intake errors hold this desk."),
        part("panel","Stage coordinator","Use the current index and ballot key. Progress rotates the key. Referral holds the index until fresh intake."),
      ],
      storage: "Store current stage, application version, ballot key and referral history. Commit the next inbox cursor and one disposition signal in the same local transaction.",
      failure: "Park unresolved admission or profile errors for staff. Approval ends this projection. Any disbursement requires an independent bridge operation.",
    },
    ...chart("Intake", ["Approved","Rejected","Held"], [
      ["Intake","Ready","Intake proves the current review generation","Panel","Check the retained stage."],
      ["Intake","Hold","Profile or document issue","Held","Stop for intake support."],
      ["Panel","Progress","Intermediate approval with successor key and next index","Panel","Rotate the ballot key."],
      ["Panel","Refer","More information requested","AwaitingReturn","Retain this index."],
      ["AwaitingReturn","Resume","Application returns under a newer key","Intake","Refresh the review file."],
      ["Panel","Approve","Final stage passes","Approved","Publish the approval disposition only."],
      ["Panel","Reject","Panel records rejection","Rejected","Close the review."],
      ["Panel","Hold","No matching admission","Held","Escalate the ballot without rejection."],
    ], [
      ["Committee referral","Ready Progress Refer Resume Ready Progress Approve","Approved","Manager receives the file only after the committee passes."],
      ["Officer rejects","Ready Reject","Rejected","Close without opening another stage."],
      ["Incomplete intake","Hold","Held","Do not convene the panel."],
      ["Access conflict","Ready Hold","Held","Do not classify as rejection."],
    ]),
    reference: ref("LosReviewDesk","Integration drives referral re-entry at stage one, record reuse, role admission, committee progression and an old-generation replay. No loan processing occurs."),
  },
  {
    id: "lending.loan-link", industry, title: "Reconstruct the loan and approval checkpoint", pattern: "Correlated readback chain",
    summary: "Recover the remote loan identity and establish that the same loan reached approval at the approval checkpoint.",
    keywords: "Apache Fineract LOS microfinance bridge reconcile loan creation approval readback",
    owner: "The audit reader verifies two source records for an existing operation. It has no permission to originate or approve a loan.",
    identity: "Bind the reconciliation generation to the operation reference, validated terms and the historical approval checkpoint for a single tenant.",
    invariant: "A matched external reference cannot replace approval evidence. A different loan’s approval is never usable.",
    recovery: "Recover historical evidence from saved step results when later loan activity has changed current status. If the checkpoint cannot be established, stop for review.",
    composition: {
      level: "Workflow",
      components: [
        part("loan-match","Loan locator","Resolve one loan against the original external reference, client and validated terms."),
        part("approval-read","Approval checkpoint","Require the approval indicator on the same loan at the approval step. Preserve an inconclusive result."),
      ],
      storage: "Record the candidate identity, matched snapshot version, original approval observation and resulting checkpoint under one recovery generation.",
      failure: "Separate missing loan identity from missing approval. Neither outcome permits retrying a financial command.",
    },
    ...chart("Locate", ["Unlinked","Identified","Unconfirmed"], [
      ["Locate","NoMatch","No unique verified loan","Unlinked","Request identity investigation."],
      ["Locate","Found","Unique candidate matches the snapshot","Approval","Check approval at its recorded step."],
      ["Approval","Confirmed","Same loan approved","Identified","Release the checkpoint."],
      ["Approval","NotApproved","Same loan lacks confirmation","Unconfirmed","Request approval investigation."],
    ], [
      ["Verified handoff","Found Confirmed","Identified","Pass one loan ID."],
      ["Missing loan","NoMatch","Unlinked","No remote mutation."],
      ["Unproven approval","Found NotApproved","Unconfirmed","Preserve the step boundary."],
    ]),
    reference: ref("LosLink","Checks loan substitution, stale approval, out-of-order reads and closed checkpoint replay."),
  },
  {
    id: "lending.payout-audit", industry, title: "Join disbursement receipt and loan history", pattern: "Dual-source transaction proof",
    summary: "Confirm an externally identified transaction against the full association list for the same active loan.",
    keywords: "Apache Fineract LOS banking microfinance disbursement investigation reversal history reconciliation",
    owner: "The disbursement audit reader compares two views of the same Fineract transaction.",
    identity: "Pin the post-intent evidence generation, remote loan, external transaction reference and candidate ID. Require a complete history observation.",
    invariant: "The candidate ID and sole associated transaction must coincide. A late history result cannot complete another candidate.",
    recovery: "If one read fails, retain the intent and refresh consistent evidence. Send positive conflicts to an operator. Do not infer non-execution.",
    composition: {
      level: "Workflow",
      components: [
        part("transfer-receipt","Transaction lookup","Return a candidate only after the active loan and external transaction pass the receipt checks."),
        part("transaction-history","Association reader","Verify the candidate against the sole disbursement row for this loan. Escalate a mismatch or ambiguous count."),
      ],
      storage: "Journal the generation, loan ID, transaction ID, source read versions and comparison outcome without storing raw account payloads.",
      failure: "Ignore replies for other generations and loan IDs. Escalate conflicting complete evidence even when one source reports success.",
    },
    ...chart("Read", ["Matched","Investigate"], [
      ["Read","Candidate","Active loan and receipt agree","Compare","Retain the candidate ID."],
      ["Read","Conflict","Loan or receipt fails verification","Investigate","Leave disbursement unresolved."],
      ["Compare","Other","History reply has a different correlation key","Compare","Discard the unrelated reply."],
      ["Compare","History","Same candidate verified on the full loan history","Matched","Return both IDs."],
      ["Compare","Conflict","History comparison failed","Investigate","Preserve the disagreement."],
    ], [
      ["Joined proof","Candidate History","Matched","Return the pair once."],
      ["Receipt failure","Conflict","Investigate","Stop before history."],
      ["Unrelated reply","Candidate Other History","Matched","Ignore the stale comparison."],
      ["Contradictory association","Candidate Conflict","Investigate","No proof issued."],
    ]),
    reference: ref("LosPayout","Tests two read phases, unrelated transaction, generation and loan signals, and replay after matching."),
  },
  {
    id: "lending.recovery-desk", industry, title: "Loan bridge disbursement recovery desk", pattern: "Fenced evidence reconstruction",
    summary: "Join historical approval evidence to a later durable disbursement intent and verified transaction without replaying the original commands.",
    keywords: "Apache Fineract LOS microfinance banking reconciliation recovery unknown outcome lease crash disbursement external reference",
    owner: "A local read-only recovery desk assembles an evidence packet. The authorised LOS bridge exclusively owns operation completion and any financial commands.",
    identity: "Fence by tenant, application, operation UUID, step and live lease. Tie the original loan to its stored external reference and a later intent with a strictly newer evidence key.",
    invariant: "Only a matching loan and transaction after a recorded intent can produce evidence. Approval and active status are separate observations at different times.",
    recovery: "On lease loss discard late observations and rehydrate the journal under a fresh fence. Reconcile uncertain operations by reads only. Require operator investigation for contradictory evidence.",
    composition: {
      level: "System",
      components: [
        part("loan-link","Historical checkpoint","Supply the verified loan ID and its original approval checkpoint before considering any later payout."),
        part("payout-audit","Current transaction proof","After a durable intent, require a matched pair under the newer generation and the original loan ID."),
      ],
      storage: "Commit a single versioned evidence packet and inbox cursor after rechecking tenant, operation, lease owner, step and unexpired database-time fence.",
      failure: "This local projection requires archived approval evidence. Missing checkpoints or conflicts go to an operator. It never posts, completes the operation or sets the application to disbursed.",
    },
    ...chart("Link", ["Evidence","Operator"], [
      ["Link","Approval","Historical approval checkpoint identifies the loan","AwaitIntent","Retain the loan and generation."],
      ["Link","Conflict","Original loan or approval cannot be established","Operator","Escalate the checkpoint gap."],
      ["AwaitIntent","Intent","Stored disbursement intent for this loan under a newer key","Payout","Read transaction evidence only."],
      ["AwaitIntent","Conflict","Intent conflicts with approved loan","Operator","Preserve the operation journal."],
      ["Payout","Stale","Expired fence or previous generation","Payout","Reject stale evidence."],
      ["Payout","Proof","Matching verified loan and transaction with live fence","Evidence","Record the evidence packet once."],
      ["Payout","Conflict","Receipt or history conflicts","Operator","Suppress automatic action."],
    ], [
      ["Recover after interruption","Approval Intent Stale Proof","Evidence","Only the current reader contributes evidence."],
      ["Missing checkpoint","Conflict","Operator","No approval replay."],
      ["Different operation","Approval Conflict","Operator","No disbursement request."],
      ["Reversed payment","Approval Intent Conflict","Operator","No completion inferred."],
    ]),
    reference: ref("LosRecoveryDesk","Integration feeds both workflow results and four machine projections through historical approval, intent and receipt checks with stale fence and replay assertions."),
  },
];
