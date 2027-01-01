import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Software delivery";
const file = "apps/demo/tests/stacks/release_stack_tests.blood";
function ref(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}
function github(path: string, title: string, section: string, rule: string, boundary: string): Authority {
  return { publisher: "GitHub", title: "REST API · " + title, url: "https://docs.github.com/en/rest/" + path,
    section, rule, boundary };
}

export const releaseMachines: Workflow[] = [
  {
    id: "release.check-verdict", industry, title: "Select a successful check run", pattern: "Completion and conclusion",
    summary: "Require an explicit successful conclusion from the expected check provider on one commit.",
    keywords: "GitHub Checks API check run completed neutral skipped stale head_sha CI continuous integration",
    source: github("checks/runs","Check runs","Get a check run and Create a check run · head_sha, status and conclusion",
      "Check status and conclusion are distinct. A completed check requires a conclusion, which can include skipped, neutral or success.",
      "Read-only local audit requiring explicit success on a pinned check. This does not reproduce branch protection or merge eligibility."),
    owner: "A reporting worker reads the run. The expected GitHub App supplies the conclusion.",
    identity: "Pin repository, exact commit SHA, check name, expected App ID and selected run ID. Resolve reruns as a new evidence generation.",
    invariant: "Neither completion alone nor another run on the same commit proves this check passed.",
    recovery: "Read the pinned run again after partial feedback. Invalidate the report when a new required attempt supersedes the selected run.",
    ...chart("Watching", ["Passed","Blocked"], [
      ["Watching","Running","Selected check not complete","Watching","Wait for the conclusion."],
      ["Watching","Invalid","Wrong identity or completed with missing conclusion","Watching","Reject the observation."],
      ["Watching","Success","Completed with success","Passed","Emit the commit reference once."],
      ["Watching","Other","Another completed conclusion","Blocked","Record the unmet local requirement."],
    ], [
      ["Run finishes","Running Success","Passed","Return only the expected commit."],
      ["Foreign attempt","Invalid Running","Watching","Do not borrow another run’s verdict."],
      ["Skipped","Other","Blocked","No success under this audit policy."],
    ]),
    reference: ref("CheckVerdict","Tests commit and run identity. The adapter checks App identity and maps all completed non-success conclusions to Other."),
  },
  {
    id: "release.commit-contexts", industry, title: "Verify named commit status contexts", pattern: "Required context coverage",
    summary: "Detect missing build or test contexts even when every reported commit status is successful.",
    keywords: "GitHub commit statuses combined pending failure build tests context legacy CI",
    source: github("commits/statuses","Commit statuses","Get the combined status for a specific reference",
      "GitHub combines the latest status per reported context. An error or failure yields failure. Pending includes a missing set of statuses. Success covers all reported contexts.",
      "This local policy also requires two named contexts, build and tests. A context absent from the returned set cannot fulfil the requirement."),
    owner: "The reporting worker selects trusted status producers. GitHub supplies the current combined state.",
    identity: "Resolve an immutable repository SHA. Validate context names and expected creators, including every response page in the same observation.",
    invariant: "Pass only when build, tests and the combined state all succeed. Never mix contexts from different snapshots.",
    recovery: "Refresh incomplete or changed pages. Missing contexts stay unresolved until a local deadline triggers review. Create a fresh comparison on a later status change.",
    ...chart("Inspecting", ["Passed","Blocked"], [
      ["Inspecting","Incomplete","Missing required context or pending evidence","Inspecting","Wait without recording success."],
      ["Inspecting","Failure","Any required or combined failure","Blocked","Retain the failing observation."],
      ["Inspecting","Success","Both named contexts and combined status successful","Passed","Report the verified SHA."],
    ], [
      ["Late test status","Incomplete Success","Passed","Require a complete later snapshot."],
      ["Another context fails","Failure","Blocked","Do not override combined failure."],
      ["Silent producer","Incomplete Incomplete","Inspecting","Do not infer coverage from the reported subset."],
    ]),
    reference: ref("CommitContexts","Checks two named statuses and the combined result. The adapter verifies full coverage and maps error and failure to Failed."),
  },
  {
    id: "release.deployment-binding", industry, title: "Bind deployment evidence to a release target", pattern: "Immutable deployment identity",
    summary: "Check the recorded deployment commit, task and environment against the expected release before reviewing statuses.",
    keywords: "GitHub deployment ID ref SHA environment task branch tag evidence",
    source: github("deployments/deployments","Deployments","List deployments, Get a deployment and Create a deployment · ref, task and environment",
      "The deployment ref may identify a branch, tag or SHA. Task distinguishes deployment activities and environment identifies the intended destination.",
      "The adapter reads one selected deployment and compares its actual SHA, task and environment. No deployment creation or environment approval occurs."),
    owner: "The release reporting service defines the expected target. GitHub supplies the existing deployment record.",
    identity: "Use repository and deployment ID. Match the deployment’s resolved SHA, exact environment and task independently of mutable branch names.",
    invariant: "One matching field cannot excuse a different task, destination or commit. Only a complete match authorises status inspection.",
    recovery: "Read the same deployment after an incomplete response. Reject an ambiguous selection. Start a new audit for a different deployment.",
    ...chart("Looking", ["Matched","Mismatch"], [
      ["Looking","Incomplete","Missing deployment or target field","Looking","Reject the incomplete record."],
      ["Looking","Match","All three fields agree","Matched","Emit the verified deployment ID."],
      ["Looking","Different","SHA, task or environment differs","Mismatch","Stop the association."],
    ], [
      ["Resolved commit","Match","Matched","Inspect exactly this deployment."],
      ["Incomplete response","Incomplete Match","Matched","Wait for all fields."],
      ["Branch moved","Different","Mismatch","Do not match by branch name."],
    ]),
    reference: ref("DeploymentBinding","Uses opaque handles for a resolved SHA, task and environment. The adapter verifies repository and record selection."),
  },
  {
    id: "release.deployment-history", industry, title: "Track a superseded deployment status", pattern: "Replaceable success evidence",
    summary: "Retire earlier deployment success when a newer authoritative observation shows inactive, failed or unfinished work.",
    keywords: "GitHub deployment_status inactive queued pending in_progress success failure error deployment history",
    source: github("deployments/statuses","Deployment statuses","About deployment statuses and List deployment statuses",
      "A deployment can accumulate multiple status records. GitHub uses its most recent status for the current state. Inactive is a distinct status.",
      "A local serialised observer assigns versions to verified current snapshots. Delivery order, numeric status IDs and webhook arrival time are insufficient to establish recency."),
    owner: "The deployment observer tracks one deployment. The hosting service owns its status history.",
    identity: "Pin repository, deployment ID and current status reference. Assign a strictly ordered local version after reading and validating the latest provider record.",
    invariant: "Only current success supports a positive observation. Neither prior success nor a late event can override a newer inactive record.",
    recovery: "Use notifications to trigger fresh reads. Serialise refreshes. Hold ambiguous ordering and conflicting evidence for reconstruction from the full history.",
    ...chart("Empty", ["Conflict"], [
      ["Empty","Observe","First ordered status","Current","Publish whether the current state is successful."],
      ["Current","Refresh","Newer provider snapshot","Current","Replace prior evidence, including prior success."],
      ["Current","Same","Same version and status","Current","Ignore the duplicate."],
      ["Current","Old","Earlier version","Current","Reject the stale record."],
      ["Current","Conflict","Different state at the same version","Conflict","Block the comparison."],
    ], [
      ["Retired","Observe Refresh Refresh Old","Current","Preserve inactive after an old success reappears."],
      ["Duplicate notification","Observe Same","Current","No duplicate signal."],
      ["Inconsistent snapshot","Observe Conflict","Conflict","Require reconstruction."],
    ]),
    reference: ref("DeploymentHistory","The boolean output describes current success only. The reducer distinguishes inactive, failed and progressing states in its snapshot."),
  },
];

export const releaseStack: Workflow[] = [
  {
    id: "release.revision-audit", industry, title: "Join check runs and commit statuses", pattern: "Independent revision evidence",
    summary: "Require a selected check run and the complete named commit status set on the same revision.",
    keywords: "GitHub CI commit verification check run legacy status contexts audit",
    owner: "The reporting service owns a versioned comparison policy for one repository.",
    identity: "Bind policy revision, repository, SHA, check run and expected status contexts. Isolate each audit from subsequent reruns.",
    invariant: "Passing either API alone cannot complete the audit. Require both affirmative signals for the pinned commit.",
    recovery: "Resume from the outstanding evidence source and revalidate both at filing. Refer failures or missing evidence after the reporting deadline.",
    composition: {
      level: "Workflow",
      components: [
        { id: "release.check-verdict", role: "Check run reader", contract: "Provide the commit only after the selected run explicitly succeeds." },
        { id: "release.commit-contexts", role: "Status reader", contract: "Provide the same SHA only after both named statuses and the combined result pass." },
      ],
      storage: "Persist independent run and context snapshot references and a single completion signal per policy revision and SHA.",
      failure: "Reject mixed commits and preserve the failed observation. Replacing a required check invalidates the candidate.",
    },
    ...chart("Both", ["Verified","Held"], [
      ["Both","Run","Verified check arrives first","NeedStatuses","Retain the run."],
      ["Both","Statuses","Verified status set arrives first","NeedRun","Retain the contexts."],
      ["NeedStatuses","Statuses","Same commit and complete contexts","Verified","Emit the commit once."],
      ["NeedRun","Run","Same commit and selected check","Verified","Emit the commit once."],
      ...["Both","NeedRun","NeedStatuses"].map((from): Workflow["edges"][number] =>
        [from,"Problem","Requirement failed or deadline reached","Held","Keep the evidence for review."]),
    ], [
      ["Check first","Run Statuses","Verified","Join one revision."],
      ["Statuses first","Statuses Run","Verified","Handle reversed arrival order."],
      ["Blocked early","Problem","Held","No positive report."],
      ["Missing check","Statuses Problem","Held","Status success cannot replace a run."],
      ["Failing context","Run Problem","Held","Do not use the run alone."],
    ]),
    reference: ref("RevisionAudit","Tests duplicate observations, ordering and conflicting SHA handles."),
  },
  {
    id: "release.environment-audit", industry, title: "Inspect an existing environment deployment", pattern: "Deployment status correlation",
    summary: "Report a successful deployment observation for an exact commit and environment without changing the repository.",
    keywords: "GitHub deployment environment read only status evidence software release",
    owner: "The release observer owns an evidence request. Deployment systems retain exclusive control over deployment and status changes.",
    identity: "Pin the selected repository, deployment, resolved commit, task, environment and local observation version.",
    invariant: "Only the current observation for the matched deployment may become a candidate. Pending work never establishes success.",
    recovery: "Re-read current status after lost observations. Preserve the original deployment ID. Record failures or inactive status without triggering another deployment.",
    composition: {
      level: "Workflow",
      components: [
        { id: "release.deployment-binding", role: "Target resolver", contract: "Supply the ID of a deployment matching the verified release target." },
        { id: "release.deployment-history", role: "History observer", contract: "Report success with its current version. Wait on progress and refer failed, inactive or conflicting evidence." },
      ],
      storage: "Persist the verified deployment identity and snapshot version together. Emit one versioned candidate for the parent report.",
      failure: "A different deployment cannot replace this candidate even on the same branch. Refer mismatches and unavailable evidence.",
    },
    ...chart("Selecting", ["Reported","Held"], [
      ["Selecting","Bound","Verified deployment ID","Observing","Read the current status."],
      ["Selecting","Problem","No valid deployment mapping","Held","Refer the mismatch."],
      ["Observing","Progress","Deployment still progressing","Observing","Withhold a candidate."],
      ["Observing","Successful","Matching successful version","Reported","Send the commit, deployment and version."],
      ["Observing","Problem","Failed, inactive or inconclusive status","Held","Stop positive reporting."],
    ], [
      ["Current success","Bound Progress Successful","Reported","Retain the observation version."],
      ["Wrong destination","Problem","Held","No status association."],
      ["Retired deployment","Bound Problem","Held","No success report."],
    ]),
    reference: ref("EnvironmentAudit","Tests selected deployment identity and positive observation version before reporting."),
  },
  {
    id: "release.evidence-service", industry, title: "Software release evidence service", pattern: "Read-only release comparison",
    summary: "File a point-in-time comparison of commit checks and an existing deployment after revalidating both evidence sets.",
    keywords: "GitHub release audit software delivery CI check run statuses deployment environment read-only evidence",
    owner: "The reporting service owns the comparison and archive. It cannot deploy software, approve changes or certify runtime health.",
    identity: "Pin repository, target SHA, expected task and environment, verification policy and evidence generation. Preserve the source record IDs and observation times.",
    invariant: "File only a matching current candidate. A rerun, superseding status or changed deployment mapping invalidates the comparison. Never infer continuous availability.",
    recovery: "Recheck the original evidence at the reporting cutoff. A later change creates a new comparison. Reconcile uncertain archive writes by the unique report key before any repeat.",
    composition: {
      level: "System",
      components: [
        { id: "release.revision-audit", role: "Commit evidence", contract: "Verify independent check runs and commit statuses under the same policy and SHA." },
        { id: "release.environment-audit", role: "Deployment evidence", contract: "Read the exact deployment and return its successful observation version for final revalidation." },
      ],
      storage: "Journal both snapshots and the policy revision. Compare the latest local evidence generation at archive commit. Record source read times because remote APIs do not form an atomic snapshot.",
      failure: "A changed snapshot, missing check, superseded deployment or failed read blocks positive filing. Preserve an exception record without triggering remediation.",
    },
    ...chart("Revision", ["Filed","Held"], [
      ["Revision","Verified","Same SHA meets check policy","Environment","Request deployment evidence."],
      ["Environment","Evidence","Matching current deployment candidate","Candidate","Recheck both sources."],
      ["Candidate","Seal","Same SHA, deployment and version with current evidence","Filed","File one comparison."],
      ["Candidate","Changed","Evidence changed or candidate mismatch","Held","Reject the stale report."],
      ...["Revision","Environment","Candidate"].map((from): Workflow["edges"][number] =>
        [from,"Refer","Missing or disputed evidence","Held","Record an exception."]),
    ], [
      ["Verified report","Verified Evidence Seal","Filed","File once without changing provider state."],
      ["Inactive before filing","Verified Evidence Changed","Held","Do not reuse the prior success."],
      ["Missing CI","Refer","Held","Skip environment inspection."],
      ["Target mismatch","Verified Refer","Held","No deployment association."],
      ["Final read unavailable","Verified Evidence Refer","Held","Withhold positive filing."],
    ]),
    reference: ref("ReleaseEvidence","Integration drives both workflows and all four machines through a later inactive status. All evidence is synthetic. No live calls or deployment actions."),
  },
];
