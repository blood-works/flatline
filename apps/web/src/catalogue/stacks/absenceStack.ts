import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Enterprise software";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/absence_stack_tests.blood";
  return example(symbol, "Offline Sieve vacation decisions with synthetic mailbox handles. " + scope, file, file, symbol);
}
function sieve(section:string, rule:string, boundary:string, number=5230): Authority {
  return {publisher:"RFC Editor", title:number === 5230 ? "RFC 5230 · Sieve Vacation Extension" : "RFC 6131 · Sieve Vacation Seconds Parameter",
    url:"https://www.rfc-editor.org/rfc/rfc" + number + ".html#section-" + section, section:"Section " + section, rule, boundary};
}

export const absenceMachines: Workflow[] = [
  {
    id:"absence.action-scan", industry, title:"Check the executed Sieve vacation actions",
    pattern:"Whole-script compatibility", keywords:"IETF RFC 5230 vacation reject refuse keep discard fileinto redirect email filtering",
    summary:"Check the entire executed action sequence before selecting an absence response. Detect an incompatible refusal in either order.",
    owner:"The mailbox rule evaluator owns one completed execution path. This check classifies vacation compatibility only.",
    identity:"Bind mailbox, immutable rule revision, delivery ID and executed action ordinal. Replay of one evaluation must not append its actions to another.",
    invariant:"Allow one executed vacation action. A second execution or a conflicting refusal produces a script error. Vacation alone does not cancel implicit keep.",
    recovery:"Discard incomplete evaluations after interruption. Re-evaluate the original pinned input without duplicating delivery actions. Report rule errors to the mailbox owner.",
    source:sieve("4.7","A script can execute vacation only once. It conflicts with rejection but can coexist with ordinary filing or redirection actions.",
      "Consumes executed actions, not static occurrences in unused branches. Parsing and the effects of other Sieve actions remain with the host."),
    reference:reducer("VacationActions","Checks cardinality and refusal ordering. The host supplies only the executed path and a verified end marker."),
    ...chart("Scanning",["Invalid","Selected","NoneSelected"],[
      ["Scanning","Vacation","First vacation without an earlier refusal","Scanning","Remember selection without releasing it."],
      ["Scanning","Refusal","Rejection before any vacation action","Scanning","Remember the incompatibility."],
      ["Scanning","Compatible","Compatible action encountered","Scanning","Leave vacation selection unchanged."],
      ["Scanning","Conflict","Repeated vacation or incompatible pair","Invalid","Report a script error."],
      ["Scanning","End","One valid vacation at script end","Selected","Start recipient screening."],
      ["Scanning","Empty","End without a vacation action","NoneSelected","Do nothing for this rule."],
    ],[
      ["Filed message","Vacation Compatible End","Selected","Preserve compatible filing actions."],
      ["Earlier refusal","Refusal Conflict","Invalid","No absence response candidate."],
      ["Second execution","Vacation Conflict","Invalid","Invalidate the provisional selection."],
      ["No applicable rule","Empty","NoneSelected","Do not inspect sender history."],
    ]),
  },
  {
    id:"absence.personal-header", industry, title:"Verify personal addressing before an absence reply",
    pattern:"Recipient field membership", keywords:"RFC 5230 Sieve addresses To Cc Bcc Resent-To Resent-Cc Resent-Bcc mailbox alias",
    summary:"Require a recognised address for the recipient in an eligible recipient field of the original message.",
    owner:"The mailbox service resolves its known addresses, available final envelope recipient and configured additional addresses. The parser identifies eligible recipient fields.",
    identity:"Pin the original delivery and the address set for this mailbox and script. Inspect To, Cc, Bcc and their Resent equivalents. Compare parsed mailbox identities.",
    invariant:"A matching mailbox in an unrelated field is insufficient. The envelope recipient can identify an owned address but cannot replace evidence in a recipient header.",
    recovery:"On parsing failure withhold a positive decision. Reprocess the same protected header snapshot after resolving an ambiguous address or missing alias binding.",
    source:sieve("4.5","Personal replies require a recipient address in an eligible original header. The script may supply additional addresses for this user.",
      "The reducer consumes parsed membership results. It does not reconstruct missing blind-copy fields or perform mailbox canonicalisation."),
    reference:reducer("PersonalHeader","Tests incomplete and unrelated recipient matches. The adapter checks the original fields and authorised alias set."),
    ...chart("Searching",["Personal","Suppressed"],[
      ["Searching","Other","Ineligible header field","Searching","Ignore its addresses."],
      ["Searching","Unrelated","Eligible field without the user","Searching","Inspect the next field."],
      ["Searching","Match","Eligible field contains an owned mailbox","Personal","Continue to sender checks."],
      ["Searching","End","No qualifying address found","Suppressed","Skip this response."],
    ],[
      ["Recognised alias","Unrelated Match","Personal","A later recipient field matches."],
      ["Only sender matches","Other End","Suppressed","No approval from a sender field."],
      ["Envelope only","End","Suppressed","No inferred header membership."],
    ]),
  },
  {
    id:"absence.loop-filter", industry, title:"Suppress list and automated absence responses",
    pattern:"Return-path and automation screening", keywords:"Sieve RFC 5230 List-Id List-Unsubscribe Auto-Submitted return path mailing list daemon",
    summary:"Check the original envelope sender and screen out list mail, automated replies and excluded system addresses.",
    owner:"The mail host owns the trusted return path and suppression list. The mailbox connector supplies validated list and automation indicators.",
    identity:"Bind the incoming delivery, envelope sender and suppression-policy revision. Use a protected address handle and reserve zero for an unavailable or null return path.",
    invariant:"A personal address match cannot override a blocked sender. In this profile suppress any listed mailing-list header and any Auto-Submitted value other than no.",
    recovery:"Treat unavailable header analysis or an unreadable exclusion list as unresolved. Keep the original delivery intact and avoid guessing a reply target from a display name.",
    source:sieve("4.6","Implementations must maintain excluded addresses. The extension recommends suppressing mailing-list and automated messages.",
      "This policy enforces both recommendations and excludes null return paths. Use the envelope sender as specified in section 4. No actual email is generated."),
    reference:reducer("ResponseFilter","Tests suppression precedence and an eligible return path. The adapter inspects all relevant headers and the current exclusion list."),
    ...chart("Inspecting",["Eligible","Suppressed"],[
      ["Inspecting","Null","Return path absent or empty","Suppressed","Record no target."],
      ["Inspecting","Blocked","Sender on the local exclusion list","Suppressed","Record the exclusion."],
      ["Inspecting","List","List metadata present","Suppressed","Record list suppression."],
      ["Inspecting","Automatic","Automated submission detected","Suppressed","Stop the reply loop."],
      ["Inspecting","Clear","Known sender passes all checks","Eligible","Evaluate response history."],
    ],[
      ["Empty return path","Null","Suppressed","No alternative address selected."],
      ["Excluded service","Blocked","Suppressed","No history lookup."],
      ["Mailing list","List","Suppressed","No response planned."],
      ["Other responder","Automatic","Suppressed","No reciprocal automation."],
      ["Ordinary sender","Clear","Eligible","Check the exact sender handle."],
    ]),
  },
  {
    id:"absence.interval-policy", industry, title:"Resolve the vacation response interval",
    pattern:"Mutually exclusive duration parameters", keywords:"Sieve RFC 6131 vacation-seconds days seconds zero default interval clamp",
    summary:"Compute the effective duplicate suppression interval from a single duration parameter or the site default.",
    owner:"The script compiler validates the extension and parameter grammar. The mailbox service owns the configured effective limits.",
    identity:"Pin script revision, enabled capabilities and site policy. Preserve absent parameters separately from an explicit zero.",
    invariant:"Accept one duration unit. For this site, omitted duration means seven days and the maximum is sixty days. Zero seconds disables interval suppression but never disables other checks.",
    recovery:"Reject conflicting units or malformed parameters before history lookup. Clamp valid large inputs before conversion. Recompute under a new evaluation when policy changes.",
    source:sieve("2","Seconds replace days and the two parameters cannot coexist. Zero seconds can disable repeat suppression. Sites may bound the effective interval.",
      "Assumes vacation-seconds support. Local limits are zero seconds or one day minimum according to the chosen unit and sixty days maximum. Day defaults follow RFC 5230 section 4.1.",6131),
    reference:reducer("VacationInterval","Tests parameter conflicts, 31-bit range boundary, explicit zero and site limits. The host validates Sieve numeric syntax."),
    ...chart("Reading",["Effective","Invalid"],[
      ["Reading","Default","Neither duration specified","Effective","Use seven days."],
      ["Reading","Seconds","Only seconds, zero through 2147483647","Effective","Cap at the site maximum."],
      ["Reading","Days","Only a positive day count","Effective","Cap before converting to seconds."],
      ["Reading","Conflict","Both units supplied","Invalid","Reject the rule."],
      ["Reading","Range","Zero days or seconds outside the permitted range","Invalid","Reject the value."],
    ],[
      ["Default rule","Default","Effective","Use 604800 seconds."],
      ["Zero seconds","Seconds","Effective","Do not suppress merely due to recency."],
      ["Long absence","Days","Effective","Limit 61 days to 60."],
      ["Two duration units","Conflict","Invalid","Do not pick one silently."],
      ["Invalid seconds","Range","Invalid","Reject 2147483648."],
    ]),
  },
  {
    id:"absence.response-history", industry, title:"Check prior responses for the same sender and rule",
    pattern:"Per-response suppression window", keywords:"Sieve RFC 5230 vacation handle tracking previous response duplicate sender interval",
    summary:"Suppress a recent repetition of the same absence notice while keeping independently identified responses separate.",
    owner:"One mailbox history service records confirmed responses. It resolves the envelope sender and the logical response identity.",
    identity:"Key by mailbox, sender and explicit handle. Without a handle use the unexpanded subject, from, MIME and reason arguments. Distinguish that derived identity from an explicit handle.",
    invariant:"Use the last confirmed send for the exact key. Elapsed time below the effective interval suppresses this candidate. At the boundary it can proceed. Never store a plan as a sent response.",
    recovery:"A missing history row is safe only after an authoritative lookup. Hold unknown delivery outcomes separately. Reconcile before reassessing, and investigate timestamps ahead of the evaluation clock.",
    source:sieve("4.2","Tracking accounts for both recipient address of a response and response identity. An explicit handle groups equivalent responses.",
      "One verified history lookup with whole-second precision. An adapter resolves identity before variable expansion and serialises concurrent candidates."),
    reference:reducer("VacationHistory","Tests key equality, clock regression and elapsed time. The history adapter verifies confirmed dispatch and any pending intents."),
    ...chart("Looking",["Due","Recent"],[
      ["Looking","Mismatch","History key differs","Looking","Reject the unrelated lookup."],
      ["Looking","Future","Last send later than evaluation time","Looking","Reject the clock inconsistency."],
      ["Looking","First","No previous confirmed response for this key","Due","Propose a candidate."],
      ["Looking","Elapsed","Interval reached or zero","Due","Allow another candidate."],
      ["Looking","Recent","Prior send inside the interval","Recent","Suppress this duplicate."],
    ],[
      ["Initial notice","Mismatch First","Due","Use only the correct key."],
      ["Boundary","Elapsed","Due","Allow exactly at the threshold."],
      ["Clock anomaly","Future","Looking","No decision from a future timestamp."],
      ["Recent reply","Recent","Recent","No new candidate."],
    ]),
  },
];

export const absenceStack: Workflow[] = [
  {
    id:"absence.message-screen", industry, title:"Screen a mailbox delivery for vacation eligibility",
    pattern:"Ordered script and message checks", keywords:"Sieve out of office vacation action eligibility automatic response screening mail",
    summary:"Finish checking the executed script, verify personal addressing and exclude automated senders before opening the history ledger.",
    owner:"The mailbox host owns the executed action list and the original message snapshot. A single evaluator combines the decisions.",
    identity:"Bind one delivery, mailbox, immutable script and response identity. Verify every child result against the same evaluation attempt.",
    invariant:"The sender can enter history lookup only after an eligible executed action, a personal address match and a successful loop screen. A script error is distinct from ordinary suppression.",
    recovery:"Re-evaluate stale results from the original delivery snapshot under a fresh attempt. Preserve ordinary mail processing independently of this planning result.",
    reference:reducer("AbsenceScreen","Tests strict sequencing, invalid scripts and suppressed deliveries. Child adapters pin the immutable message evidence."),
    composition:{
      level:"Workflow",components:[
        {id:"absence.action-scan",role:"Validate executed actions",contract:"Selected opens recipient checks. NoAction suppresses vacation. Error holds the evaluation for script review."},
        {id:"absence.personal-header",role:"Check personal delivery",contract:"InspectHeaders checks the original snapshot. Personal opens the sender filter. No recognised recipient yields Excluded."},
        {id:"absence.loop-filter",role:"Verify the response target",contract:"InspectEnvelope binds the sender. Allowed supplies a positive sender handle. Any exclusion ends the evaluation."},
      ],
      storage:"Journal the execution identifier and reason codes. Commit one Evaluate message with the eligible sender and original rule binding.",
      failure:"Any indeterminate child check prevents release of the candidate. Do not substitute message header authors for missing envelope evidence.",
    },
    ...chart("Rules",["Eligible","Invalid","Suppressed"],[
      ["Rules","Selected","One compatible vacation action","Address","Inspect recipients."],
      ["Rules","NoAction","No applicable action","Suppressed","Stop this check."],
      ["Rules","Error","Invalid action combination","Invalid","Request script review."],
      ["Address","Personal","Recognised recipient in a permitted header","Sender","Screen the envelope sender."],
      ["Address","Excluded","No recipient match","Suppressed","Skip history lookup."],
      ["Sender","Allowed","Sender passes all checks","Eligible","Request interval evaluation."],
      ["Sender","Excluded","Loop or suppression condition","Suppressed","Stop the response."],
    ],[
      ["Personal message","Selected Personal Allowed","Eligible","Look up the matched sender."],
      ["No applicable rule","NoAction","Suppressed","No header inspection."],
      ["Broken script","Error","Invalid","No candidate."],
      ["Indirect recipient","Selected Excluded","Suppressed","No sender evaluation."],
      ["Automated sender","Selected Personal Excluded","Suppressed","No history query."],
    ]),
  },
  {
    id:"absence.history-window", industry, title:"Resolve repeat suppression for a vacation notice",
    pattern:"Rule interval and ledger comparison", keywords:"mailbox vacation Sieve history previous response duplicate suppression",
    summary:"Resolve a rule’s duration and compare it with confirmed history for the same sender and logical response.",
    owner:"The mailbox history worker owns one lookup under an immutable interval policy. The host identifies the selected response.",
    identity:"Pin sender handle, response handle, message evaluation, effective interval and history revision. Reject stale lookups from an earlier evaluation.",
    invariant:"A missing, uncertain or unrelated lookup cannot be treated as an empty history. Only a confirmed due result can propose a notice.",
    recovery:"On uncertain history hold the proposal. Resolve any pending response intent before re-reading the ledger. Fresh reads require a new evaluation fence.",
    reference:reducer("AbsenceWindow","Tests key correlation, missing intervals and unresolved history. The ledger adapter supplies the revision for the final comparison."),
    composition:{
      level:"Workflow",components:[
        {id:"absence.interval-policy",role:"Compute the effective period",contract:"UseSeconds yields Interval even for explicit zero. A parameter error yields Invalid and prevents history lookup."},
        {id:"absence.response-history",role:"Check confirmed responses",contract:"ReadHistory pins sender, response and interval. Due permits Propose. Recent suppresses. Unknown evidence yields Uncertain."},
      ],
      storage:"Persist the lookup key, chosen interval, observation time and inspected ledger revision with the proposed decision.",
      failure:"Hold on policy errors, unresolved sends or unreliable clocks. A proposal remains provisional until the version comparison succeeds.",
    },
    ...chart("Configuring",["Candidate","Suppressed","Held"],[
      ["Configuring","Invalid","Invalid duration parameters","Held","Inspect the rule."],
      ["Configuring","Interval","Effective duration resolved","CheckingHistory","Read the ledger."],
      ["CheckingHistory","Wrong","Response or sender mismatch","CheckingHistory","Reject the evidence."],
      ["CheckingHistory","Due","Bound response eligible","Candidate","Propose the decision."],
      ["CheckingHistory","Recent","Same notice recently sent","Suppressed","Stop this evaluation."],
      ["CheckingHistory","Uncertain","History unreliable","Held","Investigate the prior outcome."],
    ],[
      ["Due candidate","Interval Wrong Due","Candidate","Use only the matched history."],
      ["Recent notice","Interval Recent","Suppressed","No proposal."],
      ["Unknown send","Interval Uncertain","Held","No assumption of failed delivery."],
      ["Invalid duration","Invalid","Held","No ledger query."],
    ]),
  },
  {
    id:"absence.mailbox-planner", industry, title:"Out-of-office response planning for shared mailboxes",
    pattern:"Concurrent eligibility and history recheck", keywords:"enterprise mail Sieve vacation out of office automatic reply office absence response ledger",
    summary:"Decide whether to retain an absence response plan for one mailbox delivery. Recheck if another worker records a response during evaluation.",
    owner:"The mailbox service owns the original delivery, rule evaluation and candidate ledger. This planner cannot transmit messages or alter the original delivery.",
    identity:"Bind tenant, mailbox, immutable delivery key, script revision and evaluation attempt. Scope the history comparison to mailbox, envelope sender and response identity. Check the lookup revision on every save.",
    invariant:"Retain a plan once only when screening and history agree. A changed history requires re-evaluation. Planning never records a sent reply. A zero interval does not disable delivery replay protection.",
    recovery:"Reload the saved decision on replay. Compare ledger revisions under exclusive ownership. On a competing change repeat the lookup with a fresh fence and bounded retries. Inspect uncertain saves by delivery key before retrying.",
    reference:reducer("AbsencePlanner","Integration tests both workflow reducers and a competing history update. The adapter supplies atomic revision comparison, durable decision storage and any future transport controls."),
    composition:{
      level:"System",components:[
        {id:"absence.message-screen",role:"Admit one personally addressed delivery",contract:"Evaluate carries the allowed sender and selected response. Ordinary exclusions become Suppress. Script errors yield Hold."},
        {id:"absence.history-window",role:"Evaluate repeat suppression",contract:"CheckWindow reads the latest history under a new attempt. Propose carries the key and inspected ledger revision. A competing commit yields Changed and restarts this check."},
      ],
      storage:"Atomically compare the inspected sender-response history revision and store one candidate decision per delivery. Keep candidate records separate from confirmed-send history.",
      failure:"Fail closed on ambiguous evidence. Any future sender must independently claim the sender-response key and recheck current history before dispatch. No outbound delivery is implemented here.",
    },
    ...chart("Screening",["Skipped","Review","Planned"],[
      ["Screening","Suppress","No eligible response","Skipped","Record the reason."],
      ["Screening","Hold","Screening requires review","Review","Inspect the rule."],
      ["Screening","Eligible","Personal delivery passed sender checks","Evaluating","Check response history."],
      ["Evaluating","Wrong","Candidate for another key","Evaluating","Reject mismatched evidence."],
      ["Evaluating","Candidate","Verified sender and response","Comparing","Request a conditional plan save."],
      ["Evaluating","Suppress","Recent reply confirmed","Skipped","Do not create a plan."],
      ["Evaluating","Hold","History unavailable","Review","Inspect the uncertainty."],
      ["Comparing","Changed","History changed before save","Evaluating","Restart the history check."],
      ["Comparing","Saved","Matching conditional save receipt","Planned","Retain the plan only."],
    ],[
      ["Eligible delivery","Eligible Wrong Candidate Saved","Planned","One plan without sending mail."],
      ["Concurrent response","Eligible Candidate Changed Suppress","Skipped","A new prior response prevents saving."],
      ["Message excluded","Suppress","Skipped","No history lookup."],
      ["Rule conflict","Hold","Review","No plan created."],
      ["Uncertain history","Eligible Hold","Review","No implicit approval."],
    ]),
  },
];
