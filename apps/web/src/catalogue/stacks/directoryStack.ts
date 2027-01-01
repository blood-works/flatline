import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const file = "apps/demo/tests/stacks/directory_stack_tests.blood";
function reference(symbol: string, scope: string) {
  return example(symbol, scope, file, file, symbol);
}

export const directoryStack: Workflow[] = [
  {
    id: "security.roster-transfer", industry: "Cybersecurity", title: "Approved staff roster substitution",
    pattern: "Revision-bound group handover",
    summary: "Review a named successor for a non-privileged contact roster. Require evidence that the atomic group change actually removed the departing member.",
    keywords: "SCIM PATCH offboarding approval revision membership succession contact group",
    owner: "The directory steward owns one frozen roster proposal. The reviewer independently checks successor eligibility.",
    identity: "Bind tenant, case revision, content digest, group ID, starting group version, departing ID and distinct successor ID.",
    invariant: "Only an approved pair may be substituted. An unmatched removal can succeed at protocol level but cannot complete this handover.",
    recovery: "On uncertain PATCH reconcile the original commit against the provider audit trail. Do not reapply. Escalate an unmatched removal or changed version with the actual membership evidence.",
    composition: {
      level: "Workflow",
      components: [
        { id: "documents.approval-revision", role: "Case reviewer", contract: "Submit the frozen case for review. Recheck the current grant before PATCH. Supersession invalidates the old case and requires a new decision." },
        { id: "security.scim-group-patch", role: "Roster authority", contract: "Stage the successor addition then filtered removal in one group PATCH. Require both changes in the same commit. Map rollback or proved mismatch to Failed." },
      ],
      storage: "Commit the grant reference and unique PATCH intent together. Record provider version, ordered change evidence and Ready outbox notice under the expected case revision.",
      failure: "Block retirement on refusal or mismatch. Preserve any committed addition for steward review. Never infer that rollback occurred from an absent member.",
    },
    reference: reference("RosterTransfer", "Local policy for one contact roster with no access grants. Adapters enforce role checks, immutable proposal content and group version preconditions."),
    ...chart("Proposed", ["Transferred", "Held"], [
      ["Proposed", "Submit", "Positive revision and distinct positive member IDs", "Reviewing", "Request review of the pinned substitution"],
      ["Reviewing", "Approve", "Current revision approved", "Applying", "Request an atomic roster change"],
      ["Reviewing", "Reject", "Current revision declined", "Held", "Escalate without patching"],
      ["Applying", "Committed", "Revision, addition and actual removal match", "Transferred", "Report departing ID and revision"],
      ["Applying", "Failed", "Final failure or confirmed discrepancy", "Held", "Notify the directory steward"],
    ], [
      ["Replacement confirmed", "Submit Approve Committed", "Transferred", "Send one Ready for the departing member."],
      ["Reviewer veto", "Submit Reject", "Held", "Preserve the existing group."],
      ["Unmatched removal", "Submit Approve Failed", "Held", "Record the discrepancy and withhold Ready."],
    ]),
  },
  {
    id: "security.directory-retirement", industry: "Cybersecurity", title: "SCIM deletion and visibility checks",
    pattern: "Removal with two independent observations",
    summary: "Retire the immutable user ID, confirm the deletion receipt and check both direct lookup and collection visibility.",
    keywords: "SCIM deprovisioning deletion 404 204 retained record search replica backoff",
    owner: "The provisioning service owns one deletion intent. The directory provider owns resource visibility.",
    identity: "Bind tenant, provider, immutable user ID and exit revision to a single deletion key. Deduplicate by receipt ID and fence attempts independently.",
    invariant: "Neither an unexplained 404 nor a search miss proves deletion. Require attributable commit evidence followed by both authorised visibility checks.",
    recovery: "Keep uncertain deletion parked until explicit audit reconciliation. If the provider cannot prove the commit, retain suspension and open an investigation outside automation.",
    composition: {
      level: "Workflow",
      components: [
        { id: "security.scim-user-removal", role: "Directory resource owner", contract: "Correlate a 204 to the immutable target. Observe the same deletion fence twice, once by direct GET and once by a query that would include the active subject." },
        { id: "resilience.backoff", role: "Deletion scheduler", contract: "Accept NotSent only after proven non-transmission and a scheduled retry. Deliver Wake only for the current eligible claim within budget. Route exhaustion to Blocked and possible transmission to Lost." },
      ],
      storage: "Persist attempt, timer generation and deadline with the child snapshot. Journal the committed removal and both observation receipts before publishing Done.",
      failure: "Stop on visible records or exhausted retries. Reconcile any lost response manually. Do not delete by username or infer session termination.",
    },
    reference: reference("DirectoryRetirement", "Local control flow for one directory. The scheduler supplies bounded, eligible wakes and adapters validate the tenant, attempt and completeness of reads."),
    ...chart("Open", ["Removed", "Held"], [
      ["Open", "Start", "Positive immutable user ID", "Sending", "Submit deletion"],
      ["Sending", "NotSent", "Proved unsent with active timer generation", "Waiting", "Retain the scheduler generation"],
      ["Waiting", "Wake", "Generation matches eligible claim", "Sending", "Resume original deletion key"],
      ["Waiting", "Blocked", "Scheduler deadline passed", "Held", "Escalate without sending"],
      ["Sending", "Blocked", "Final refusal or exhausted budget", "Held", "Escalate refusal"],
      ["Sending", "Lost", "Request may have executed", "Uncertain", "Suspend retries"],
      ["Uncertain", "Verified", "Original deletion confirmed for the same ID", "Reading", "Request direct lookup"],
      ["Sending", "Deleted", "Matching committed removal receipt", "Reading", "Request direct lookup"],
      ["Reading", "Missing", "Authorised lookup of same ID returns 404", "Searching", "Check collection visibility"],
      ["Reading", "Blocked", "Direct check fails", "Held", "Report visibility incident"],
      ["Searching", "Omitted", "Complete authorised result excludes same ID", "Removed", "Report verified removal"],
      ["Searching", "Blocked", "Query still exposes the user or cannot prove exclusion", "Held", "Report search incident"],
    ], [
      ["Pre-send outage", "Start NotSent Wake Deleted Missing Omitted", "Removed", "Resume once then check both read paths."],
      ["Uncertain write", "Start Lost Verified Missing Omitted", "Removed", "Resolve the original effect without another deletion."],
      ["Deadline", "Start NotSent Blocked", "Held", "Escalate without a late claim."],
      ["Refused", "Start Blocked", "Held", "Withhold removal confirmation."],
      ["Direct exposure", "Start Deleted Blocked", "Held", "Record the failed lookup check."],
      ["Stale query", "Start Deleted Missing Blocked", "Held", "Do not certify removal from direct lookup alone."],
    ]),
  },
  {
    id: "security.directory-exit", industry: "Cybersecurity", title: "Staff offboarding after access suspension",
    pattern: "Suspension-gated directory exit",
    summary: "After independent access suspension, transfer one contact roster and verify SCIM removal before archiving the directory case.",
    keywords: "employee departure staff leaver offboarding identity SCIM deprovisioning IAM",
    owner: "Identity operations owns the exit case. An independent access service maintains suspension throughout the case.",
    identity: "One tenant, exit case revision and immutable departing user ID. Pin the suspension evidence, deletion authority and roster plan to this case.",
    invariant: "Keep access suspended across all outcomes. No retirement before verified handover and no archive before both visibility checks succeed.",
    recovery: "Reload the child journal after a missed signal. Reconcile the active intent before issuing any new work. Keep suspension in place during review, including after a partial handover.",
    composition: {
      level: "System",
      components: [
        { id: "security.roster-transfer", role: "Contact handover", contract: "Transfer loads the exact frozen proposal. Ready must identify the departing user and revision. Map Escalate to a correlated Incident." },
        { id: "security.directory-retirement", role: "SCIM cleanup", contract: "Revalidate deletion authority and suspension before starting retirement. Bind Done to the active child revision and departing ID. Report a blocked removal as Incident." },
      ],
      storage: "Commit case revision, receipt inbox and child command outbox atomically. Deduplicate by case, child role and notice ID. Authenticate the active sender and reject conflicting payloads.",
      failure: "A held case leaves suspension intact. Route evidence to identity operations. A later reinstatement requires independent approval and cannot replay this case.",
    },
    reference: reference("DirectoryExit", "Local policy and integration test using synthetic receipts through both reducers. Prior suspension, session revocation, other groups and downstream applications are separate responsibilities."),
    ...chart("Open", ["Archived", "Held"], [
      ["Open", "Suspended", "Verified prior suspension for positive revision and user ID", "Transferring", "Request roster transfer"],
      ["Transferring", "Ready", "Handover matches revision and departing user", "Retiring", "Request directory retirement"],
      ["Transferring", "Incident", "Matching roster case held", "Held", "Escalate without deletion"],
      ["Retiring", "Done", "Verified retirement matches revision and user", "Archived", "Archive directory evidence"],
      ["Retiring", "Incident", "Matching retirement blocked", "Held", "Escalate incomplete removal"],
    ], [
      ["Directory complete", "Suspended Ready Done", "Archived", "Archive this directory case only."],
      ["Roster exception", "Suspended Incident", "Held", "Keep suspension and withhold deletion."],
      ["Removal exception", "Suspended Ready Incident", "Held", "Preserve the handover and investigate removal."],
    ]),
  },
];
