import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Education";
const file = "apps/demo/tests/stacks/education_stack_tests.blood";
function ref(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function ags(section: string, rule: string, boundary: string): Authority {
  return { publisher: "1EdTech", title: "LTI Assignment and Grade Services 2.0",
    url: "https://www.imsglobal.org/spec/lti-ags/v2p0", section, rule, boundary };
}

export const educationMachines: Workflow[] = [
  {
    id: "education.learner-role", industry, title: "Course learner membership changes", pattern: "Roster eligibility projection",
    summary: "Track an observed course member across role changes, missing status and deletion in a differences report.",
    keywords: "1EdTech LTI NRPS enrolment enrollment roster learner role Active Inactive Deleted",
    source: {
      publisher: "1EdTech", title: "LTI Names and Role Provisioning Services 2.0",
      url: "https://www.imsglobal.org/spec/lti-nrps/v2p0",
      section: "2.3 Membership status, 2.4.1 Role query parameter and 2.4.3 Membership differences",
      rule: "An observed membership without a status defaults to Active. A differences report can include Deleted memberships. Changed entries represent current state.",
      boundary: "Local grade export requires an active Learner role. An omitted member is different from an observed member without a status. A roster record cannot grant API authority.",
    },
    owner: "The learning platform owns membership. The tool tracks eligibility for one observed course user.",
    identity: "Pin issuer, deployment, context and platform user ID. Resolve role URIs and authenticate the exact full roster or opaque differences link.",
    invariant: "Only observed active learners qualify. Losing the role or receiving an inactive or deleted record removes eligibility.",
    recovery: "Commit roster changes and the next differences link together. Rebuild from a complete authorised roster if coverage is uncertain. Never infer removal from a partial page.",
    ...chart("Unknown", ["Superseded"], [
      ...["Unknown","Eligible","Blocked"].flatMap((from): Workflow["edges"] => [
        [from,"Learner","Observed Learner with active or omitted status","Eligible","Enable once on eligibility change."],
        [from,"Removed","Inactive, deleted in differences or no Learner role","Blocked","Revoke eligibility for this user."],
        [from,"Replace","New complete roster generation installed","Superseded","Retire the previous projection."],
      ]),
    ], [
      ["Role restored","Learner Learner Removed Removed Learner Replace","Superseded","One restoration after removal."],
      ["Inactive first","Removed Replace","Superseded","Do not enable the learner."],
      ["Baseline replaced","Replace","Superseded","Never combine different generations."],
    ]),
    reference: ref("LearnerRole","Tests changes for one observed member. The adapter retires this projection when the full roster generation changes."),
  },
  {
    id: "education.course-column", industry, title: "Assignment gradebook column selection", pattern: "Unique line item binding",
    summary: "Find one existing gradebook item for the current course, tool, resource link and assignment tag.",
    keywords: "LTI AGS resourceLinkId tag resourceId gradebook column line item",
    source: ags("3.2.4 Container Request Filters, 3.2.9 resourceLinkId and 4.8 Managing Multiple Line Items",
      "A resource link used when creating a linked item must exist in the same context and belong to the tool. A link can have more than one item.",
      "Local policy accepts one matching existing item after all pages. Missing or ambiguous mappings require review. No creation or deletion is attempted."),
    owner: "The assignment tool resolves a platform-owned gradebook column.",
    identity: "Bind issuer, course, deployment, resource link and assignment tag. Use the complete validated line item endpoint as its identity.",
    invariant: "Neither the first search result nor a label match authorises a score submission. Require a complete unique binding.",
    recovery: "Discard an incomplete search on context changes. Revalidate ownership and the current target before dispatch. Do not create a column after a lost lookup.",
    ...chart("Searching", ["Bound","Review"], [
      ["Searching","Match","First matching owned item","Candidate","Keep the endpoint."],
      ["Searching","Missing","No match after complete scan or invalid ownership","Review","Request mapping review."],
      ["Candidate","Repeat","Same item observed again","Candidate","Keep one candidate."],
      ["Candidate","Partial","More pages remain","Candidate","Reject early closure."],
      ["Candidate","Conflict","Another item or wrong owner","Review","Block export."],
      ["Candidate","Seal","Complete unique match","Bound","Return one endpoint."],
    ], [
      ["Repeated result","Match Partial Repeat Seal","Bound","Return the verified endpoint once."],
      ["Two matching columns","Match Conflict","Review","Do not guess the destination."],
      ["Missing target","Missing","Review","Do not create a substitute."],
    ]),
    reference: ref("CourseColumn","Tests tokenised endpoints after resource link and tag filtering. The adapter verifies tool ownership and completeness."),
  },
  {
    id: "education.grading-gate", industry, title: "Separate submission and grading progress", pattern: "Final assessment gate",
    summary: "Route a completed assignment awaiting manual grading without releasing a partial mark.",
    keywords: "LTI AGS activityProgress gradingProgress Completed FullyGraded PendingManual assignment",
    source: ags("3.4.7 activityProgress, 3.4.8 gradingProgress and 4.7 Scores and gradingProgress",
      "Activity completion and grading status are separate. PendingManual requires human input. FullyGraded communicates the final grade, if present.",
      "This local export path requires both Completed and FullyGraded. Progress-only messages and additional attempts are outside this path."),
    owner: "The assessment tool tracks one attempt and the assigned grader’s decision.",
    identity: "Bind learner, assignment, attempt and rubric revision. Consume ordered snapshots of both progress fields together.",
    invariant: "A submitted or completed activity cannot by itself release a final grade. One open manual task per attempt is sufficient.",
    recovery: "Restore the last joint snapshot. Deduplicate review tasks by attempt. Refer failed grading separately and use a new revision for later corrections.",
    ...chart("Waiting", ["Final","Failed"], [
      ...["Waiting","Manual"].flatMap((from): Workflow["edges"] => [
        [from,"Pending","Incomplete activity or unfinished grading","Waiting","Keep the grade private."],
        [from,"Human","PendingManual","Manual","Ensure one manual task."],
        [from,"Ready","Completed and FullyGraded","Final","Permit numeric validation."],
        [from,"Failure","Grading failed","Failed","Withhold the result."],
      ]),
    ], [
      ["Manual completion","Pending Human Human Ready","Final","One grading task and one release."],
      ["Back to automated grading","Human Pending Ready","Final","Wait for both fields."],
      ["Automatic failure","Failure","Failed","No release."],
      ["Manual failure","Human Failure","Failed","Refer the attempt."],
    ]),
    reference: ref("GradingGate","Tests the completion flag and grading enum. True signals finality and false requests a manual task."),
  },
  {
    id: "education.points-check", industry, title: "Grade points and clearing intent", pattern: "Absent versus zero score",
    summary: "Preserve earned zero and extra credit while isolating absent scores that could erase a prior grade.",
    keywords: "1EdTech LTI AGS scoreGiven scoreMaximum denominator extra credit null clear",
    source: ags("3.4.4 scoreGiven and scoreMaximum",
      "A present score requires a maximum. Zero is valid and scores may exceed the maximum. An absent or null score indicates clearing the prior score.",
      "This numeric-only path uses nonnegative fixed-point units and requires a positive denominator. Clearing needs a separately authorised process."),
    owner: "The grading tool owns the exact points and denominator before platform scaling.",
    identity: "Bind learner, grade revision and column. Decode exact decimals in a common scale and distinguish null from numeric zero.",
    invariant: "Never coerce missing points to zero or clamp extra credit. No clear operation can be emitted by this path.",
    recovery: "Reject malformed values before submission. Obtain a corrected revision or an explicit clearing decision from the grade owner.",
    ...chart("Open", ["Numeric","ClearReview"], [
      ["Open","Invalid","Present score with absent or zero denominator","Open","Reject the pair."],
      ["Open","Value","Valid score and positive maximum","Numeric","Keep both exact values."],
      ["Open","Missing","Null or absent score","ClearReview","Withhold potentially destructive update."],
    ], [
      ["Extra credit","Value","Numeric","Preserve eleven points out of ten."],
      ["Earned zero","Invalid Value","Numeric","Require the denominator and preserve zero."],
      ["Untouched submission","Missing","ClearReview","Do not clear a grade automatically."],
    ]),
    reference: ref("PointsCheck","Tests optional unsigned values. Decimal parsing and range validation precede the reducer."),
  },
  {
    id: "education.score-clock", industry, title: "Order grade revisions by change time", pattern: "Strict score sequence",
    summary: "Suppress identical retries, reject older grades and isolate conflicting updates with the same timestamp.",
    keywords: "LTI AGS timestamp revision replay ordering stale grade correction",
    source: ags("3.4.9 timestamp",
      "Score change timestamps increase strictly for each line item and user. Even a reversion to an earlier value requires a new timestamp. Older updates cannot replace newer results.",
      "A local queue serialises reservations. Timestamp collisions with different content require review. Clock admission does not confirm delivery."),
    owner: "The grading tool serialises one score stream for each learner and line item.",
    identity: "Use the platform line item and user IDs with the original change instant and a canonical content token. Preserve source precision.",
    invariant: "Reserve a timestamp once. Reverting to a prior score still requires a later change time.",
    recovery: "Persist the latest reservation and work intent together. Block later sends behind unresolved attempts. Never refresh a timestamp merely to replay a lost request.",
    ...chart("Empty", ["Conflict"], [
      ["Empty","First","Verified initial update","Latest","Reserve its timestamp."],
      ["Latest","Later","Strictly later instant","Latest","Reserve the new revision."],
      ["Latest","Old","Earlier instant","Latest","Reject stale data."],
      ["Latest","Same","Same instant and content","Latest","Emit nothing."],
      ["Latest","Collision","Same instant with changed content","Conflict","Stop the sequence for review."],
    ], [
      ["Reversion","First Later Later","Latest","Use a later instant even for the original value."],
      ["Duplicate queue message","First Old Same","Latest","Suppress both stale and duplicate work."],
      ["Conflicting edits","First Collision","Conflict","Never post two updates at one instant."],
    ]),
    reference: ref("ScoreClock","Tests ordered timestamps and canonical content handles. A transaction adapter serialises the actual queue."),
  },
];

export const educationStack: Workflow[] = [
  {
    id: "education.assignment-access", industry, title: "Resolve learner and assignment target", pattern: "Course-bound grade target",
    summary: "Resolve an existing gradebook column only after confirming current learner eligibility.",
    keywords: "roster assignment enrolment LTI mapping learner",
    owner: "The course integration owns a proposed learner-to-column binding.",
    identity: "Pin one deployment, course, learner, assignment link and roster generation. Keep API permission checks separate.",
    invariant: "No target can leave this workflow without both an eligible learner and a unique line item.",
    recovery: "Reload the current roster revision and verified endpoint. On withdrawal or mapping change invalidate the old target.",
    composition: {
      level: "Workflow",
      components: [
        { id: "education.learner-role", role: "Roster observer", contract: "Require Eligible for the selected learner in this context." },
        { id: "education.course-column", role: "Column resolver", contract: "Return only a verified Bound endpoint after complete discovery." },
      ],
      storage: "Journal the two evidence references and publish one binding with its source generations.",
      failure: "Block missing membership or ambiguous columns. Never write to a similarly named assignment.",
    },
    ...chart("Roster", ["Ready","Held"], [
      ["Roster","Eligible","Current active learner","Looking","Resolve the assignment."],
      ["Roster","Block","Ineligible or unknown learner","Held","Stop lookup."],
      ["Looking","Bound","Verified unique endpoint","Ready","Return the target."],
      ["Looking","Block","Invalid or ambiguous mapping","Held","Refer the assignment."],
    ], [
      ["Matched","Eligible Bound","Ready","Only one target."],
      ["Inactive member","Block","Held","No gradebook lookup."],
      ["Ambiguous item","Eligible Block","Held","No export."],
    ]),
    reference: ref("AssignmentAccess","Tests ordering and missing target IDs for a pre-correlated learner."),
  },
  {
    id: "education.grade-draft", industry, title: "Prepare an ordered final grade", pattern: "Validated grade revision",
    summary: "Check the grading decision, exact points and timestamp before preparing an export.",
    keywords: "grading teacher manual review extra credit LTI AGS points sequence",
    owner: "The assessment service owns one sealed score proposal.",
    identity: "Bind attempt, learner, line item, rubric revision, exact points, scale and original change time.",
    invariant: "Only an ordered final numeric proposal may leave preparation. A clear request cannot take this route.",
    recovery: "Restore prepared content and its reserved timestamp together. Invalidate superseded work without freeing a used timestamp.",
    composition: {
      level: "Workflow",
      components: [
        { id: "education.grading-gate", role: "Grading observer", contract: "Require completed activity with final grading." },
        { id: "education.points-check", role: "Numeric validator", contract: "Return exact numeric points and maximum or refer a clear." },
        { id: "education.score-clock", role: "Sequence owner", contract: "Reserve the change time under the learner and column lock." },
      ],
      storage: "Persist points and grading evidence. Commit sequence reservation and the prepared proposal in one transaction.",
      failure: "Transfer grading failures, requested clears and timestamp conflicts to the grade owner. Never publish partial results here.",
    },
    ...chart("Grading", ["Prepared","Held"], [
      ["Grading","Final","Finality confirmed","Points","Validate the score."],
      ["Points","Numeric","Exact valid pair","Ordering","Request a sequence reservation."],
      ["Ordering","Ordered","Reservation confirmed","Prepared","Send the sealed proposal."],
      ...["Grading","Points","Ordering"].map((from): Workflow["edges"][number] =>
        [from,"Block","Stage needs manual resolution","Held","Preserve the rejected proposal."]),
    ], [
      ["Final mark","Final Numeric Ordered","Prepared","Preserve score and timestamp."],
      ["Grading failed","Block","Held","No export."],
      ["Clear request","Final Block","Held","Keep prior score."],
      ["Collision","Final Numeric Block","Held","No automatic retiming."],
    ]),
    reference: ref("GradeDraft","Tests exact numeric input and ordered release. The adapter persists the reservation."),
  },
  {
    id: "education.grade-exchange", industry, title: "Course enrolment and gradebook integration", pattern: "Fenced final score submission",
    summary: "Send a final assignment score to the correct learner and column, preserving extra credit and fencing lost responses.",
    keywords: "LMS 1EdTech LTI NRPS AGS grade passback enrolment enrollment teaching gradebook assignment",
    owner: "The tool owns one export revision. The learning platform owns membership, gradebook state and score endpoint acceptance.",
    identity: "Pin issuer, deployment, context, learner, assignment, line item and change time. Verify current scopes, eligibility, mapping and exclusive sequence ownership before dispatch.",
    invariant: "One submission intent per revision. Acceptance is evidence of submission only. It cannot prove display to the learner or rule out a later instructor override.",
    recovery: "Fence an uncertain POST and reconcile explicitly against the exact submission and provider audit evidence. Matching visible points alone cannot prove which update arrived. Hold when the provider cannot identify the attempt.",
    composition: {
      level: "System",
      components: [
        { id: "education.assignment-access", role: "Target resolver", contract: "Supply the verified column and roster generation for the learner." },
        { id: "education.grade-draft", role: "Score preparer", contract: "Produce final points and a reserved change instant for this target only." },
      ],
      storage: "Persist one export key and immutable payload before dispatch. Retain the attempt fence, response and any operator resolution with restricted access.",
      failure: "A changed roster or stale mapping prevents submission. A lost response parks the original attempt and blocks later score work until resolved.",
    },
    ...chart("Selecting", ["Accepted","Held"], [
      ["Selecting","Target","Verified assignment binding","Assessing","Request score preparation."],
      ["Assessing","Stale","Eligibility, endpoint or sequence changed","Assessing","Reject dispatch."],
      ["Assessing","Prepare","Current authorised proposal","Posting","Record one POST intent."],
      ["Posting","Receipt","Matching accepted submission","Accepted","Keep the receipt."],
      ["Posting","Lost","Outcome uncertain","Checking","Inspect the original submission."],
      ["Checking","Verified","Explicitly reconciled acceptance","Accepted","Close without another POST."],
      ...["Selecting","Assessing","Posting","Checking"].map((from): Workflow["edges"][number] =>
        [from,"Block","Cannot proceed safely","Held","Refer without automatic replay."]),
    ], [
      ["Accepted","Target Prepare Receipt","Accepted","Record one acknowledgement."],
      ["Recovered submission","Target Prepare Lost Verified","Accepted","No repeated score."],
      ["Inactive learner","Block","Held","No assignment export."],
      ["Roster changed","Target Stale Block","Held","Reject outdated authority."],
      ["Refused submission","Target Prepare Block","Held","Retain the platform refusal."],
      ["Unresolved reply","Target Prepare Lost Block","Held","Keep the original attempt fenced."],
    ]),
    reference: ref("GradeExchange","Integration drives both workflows and all five machines with synthetic extra credit and a lost reply. Transport, authorisation and audit lookup stay external."),
  },
];
