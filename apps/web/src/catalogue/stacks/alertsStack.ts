import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const industry = "Critical communications";
function reducer(symbol:string, scope:string) {
  const file = "apps/demo/tests/stacks/alerts_stack_tests.blood";
  return example(symbol, "Offline synthetic Test and Exercise fixtures only. " + scope, file, file, symbol);
}
function cap(section:string, rule:string, boundary:string): Authority {
  return {publisher:"OASIS", title:"Common Alerting Protocol Version 1.2",
    url:"https://docs.oasis-open.org/emergency/cap/v1.2/CAP-v1.2-os.html", section, rule, boundary};
}

export const alertsMachines: Workflow[] = [
  {
    id:"alerts.drill-status", industry, title:"Separate CAP tests from exercise fixtures",
    pattern:"Training-only status filter", keywords:"CAP OASIS Common Alerting Protocol status Test Exercise training administration",
    summary:"Count technical tests without displaying their content. Route only the configured exercise to a roster check.",
    owner:"The training administrator configures an isolated exercise. The fixture reader accepts only synthetic test and exercise data.",
    identity:"Bind the local session, configured exercise identifier and immutable fixture identity. Verify the exercise identifier from the note under this profile.",
    invariant:"A Test can produce only a technical count. Exercise requires a matching exercise identifier and a separate participant check. Every other status is excluded.",
    recovery:"Quarantine unrecognised or unbound fixtures without rendering content. Preserve minimal diagnostic metadata for the administrator.",
    source:cap("3.2.1 · alert.status and alert.note",
      "Test is for technical testing and recipients disregard it. Exercise is limited to designated participants. The note can identify the exercise.",
      "Local training profile requires a matching exercise identifier. No operational feed, public distribution or alert transmission."),
    reference:reducer("DrillStatus","Tests status separation and session matching. The adapter validates the exercise note and fixture source."),
    ...chart("Reading",["Counted","Designated","Held"],[
      ["Reading","Test","Technical test fixture","Counted","Count without content."],
      ["Reading","Exercise","Configured exercise matches","Designated","Check the participant roster."],
      ["Reading","Other","Unrelated exercise or unsupported input","Held","Quarantine the fixture."],
    ],[
      ["Technical check","Test","Counted","No participant preview."],
      ["Matching exercise","Exercise","Designated","Check enrolment before access."],
      ["Different session","Other","Held","No content exposed."],
    ]),
  },
  {
    id:"alerts.drill-scope", industry, title:"Check a participant’s exercise scope",
    pattern:"Roster and audience intersection", keywords:"OASIS CAP Private Restricted scope addresses restriction exercise roster",
    summary:"Require both session enrolment and the appropriate scope evidence before a private exercise preview.",
    owner:"The training coordinator owns the roster and permitted restriction rules. Only an authenticated local participant can request a preview.",
    identity:"Bind session, roster revision, participant and fixture. Resolve private addresses as exact identifiers and restricted rules through a configured allowlist.",
    invariant:"Enrolment alone does not satisfy a private recipient list or restricted audience. Reject absent scope evidence and any unsupported scope.",
    recovery:"Recheck after roster or rule changes. Revoke local views on missing authority. Avoid retaining recipient lists in diagnostics.",
    source:cap("3.2.1 · alert.scope, restriction and addresses",
      "Private scope identifies recipient addresses. Restricted scope describes a limiting rule. Exercise handling remains limited to designated participants.",
      "Only Private and Restricted training fixtures. Public dissemination and arbitrary interpretation of free-text restrictions are excluded."),
    reference:reducer("DrillScope","Tests combined roster and scope membership. The adapter parses quoted address lists and evaluates configured restrictions."),
    ...chart("Inspecting",["Permitted","Excluded","Invalid"],[
      ["Inspecting","Private","Enrolled and explicitly addressed","Permitted","Allow the local preview check."],
      ["Inspecting","Restricted","Enrolled and restriction satisfied","Permitted","Allow the local preview check."],
      ["Inspecting","Excluded","Participant fails either requirement","Excluded","Block the view."],
      ["Inspecting","Invalid","Unsupported scope or missing audience evidence","Invalid","Quarantine the fixture."],
    ],[
      ["Named participant","Private","Permitted","Match the exact private address."],
      ["Enrolled role","Restricted","Permitted","Validate the local rule."],
      ["Removed participant","Excluded","Excluded","No preview despite an address match."],
      ["Empty address list","Invalid","Invalid","Do not broaden the audience."],
    ]),
  },
  {
    id:"alerts.drill-lineage", industry, title:"Follow exercise updates and cancellations",
    pattern:"Exact predecessor reference", keywords:"CAP exercise msgType references sender identifier sent update cancel",
    summary:"Track a single exercise thread. Reject an update or cancellation referring to an obsolete message.",
    owner:"The offline exercise journal owns the current fixture identity and the complete set of previously seen identifiers.",
    identity:"Intern each exact sender, identifier and sent tuple within the configured exercise. Reject conflicting payloads, reused historical identifiers and cross-session references before reduction.",
    invariant:"Only a matching current predecessor can be replaced or cancelled. A new update has a distinct identity. Supersession does not grant admission to the new content.",
    recovery:"Hold references that arrive before their predecessor. Reconstruct the chain from the local fixture journal before reassessing them. Never reopen a cancelled thread on replay.",
    source:cap("3.2.1 · alert.msgType and references",
      "Update supersedes referenced messages. Cancel cancels referenced messages. Extended references use sender, identifier and sent.",
      "One synthetic exercise thread with exactly one predecessor per change. Multiple references, receipt and error messages are outside this profile."),
    reference:reducer("DrillLineage","Tests predecessor identity and stale cancellation. The adapter validates complete reference tuples and historical uniqueness."),
    ...chart("Initial",["Cancelled"],[
      ["Initial","Alert","First admitted exercise fixture","Current","Select this identity."],
      ["Current","Replay","Identical current fixture","Current","Ignore duplicate intake."],
      ["Current","Wrong","Predecessor mismatch or reused identity","Current","Reject the change."],
      ["Current","Update","Fresh fixture references current identity","Current","Replace the selected identity."],
      ["Current","Cancel","Cancellation references current identity","Cancelled","Hide the referenced fixture."],
    ],[
      ["Updated thread","Alert Update Wrong Cancel","Cancelled","Reject cancellation of the superseded version."],
      ["Initial replay","Alert Replay","Current","Keep a single record."],
      ["Wrong reference","Alert Wrong","Current","No replacement."],
    ]),
  },
  {
    id:"alerts.drill-window", industry, title:"Bound the effective time of training information",
    pattern:"Effective interval with delayed wakeup", keywords:"OASIS CAP info effective onset expires sent exercise timer",
    summary:"Use the message timestamp when effective is omitted. Suppress the preview if the scheduled wake occurs after expiry.",
    owner:"A local simulator clock supplies evaluation time for one information block. It has no live scheduling or dispatch connection.",
    identity:"Key the interval by fixture revision, selected information block and exercise session. Normalise CAP timestamps to one time scale before comparison.",
    invariant:"Use effective or the sent fallback for the beginning. Treat expiry as exclusive. A missed wake cannot enable an expired preview.",
    recovery:"On restart compare the simulated time to both saved bounds. Discard obsolete timers after update or cancellation. Hide content when expiry cannot be established.",
    source:cap("3.2.2 · info.effective, onset and expires",
      "Effective defaults to sent. Onset concerns the subject event. Expires identifies when the information expires.",
      "Single training information block. This local profile requires explicit expiry and a positive interval, although the specification permits omitted expiry."),
    reference:reducer("DrillWindow","Tests default start and exact expiry boundaries. The adapter validates timestamp syntax and supplies simulated ticks."),
    ...chart("Unread",["Expired"],[
      ["Unread","Invalid","Expiry not after effective time","Unread","Reject the interval."],
      ["Unread","Future","Effective time is later","Waiting","Schedule a local check."],
      ["Unread","Now","Current time inside the interval","Active","Permit a time-limited preview."],
      ["Unread","Past","Expiry reached before intake","Expired","Keep hidden."],
      ["Waiting","Early","Check before effective time","Waiting","Keep waiting."],
      ["Waiting","Due","Effective and still unexpired","Active","Enable until expiry."],
      ["Waiting","Late","Check at or after expiry","Expired","Skip display."],
      ["Active","Expire","Expiry reached","Expired","Hide the information."],
    ],[
      ["Default effective","Now Expire","Expired","Use sent and stop at expiry."],
      ["Future fixture","Future Early Due Expire","Expired","No early preview."],
      ["Delayed clock","Future Late","Expired","Do not flash expired content."],
      ["Expired fixture","Past","Expired","Remain hidden."],
      ["Inverted bounds","Invalid","Unread","No timer created."],
    ]),
  },
];

export const alertsStack: Workflow[] = [
  {
    id:"alerts.drill-admission", industry, title:"Admit an exercise fixture for one participant",
    pattern:"Status before scope", keywords:"CAP exercise training participant admission private scope Test",
    summary:"Separate technical test counting from participant access and bind every audience decision to the screened fixture.",
    owner:"A training session owns one admission per participant and fixture. Roster decisions remain revocable.",
    identity:"Bind exercise session, participant, roster epoch and exact fixture revision. Validate the roster snapshot before committing admission.",
    invariant:"Only an Exercise can enter a roster check. Test closes with a count only. A mismatched scope result cannot open the participant view.",
    recovery:"Refresh expired roster evidence and reject delayed decisions after a version change. Preserve denial without rendering message content.",
    reference:reducer("DrillAdmission","Tests the two admission stages and mismatched scope evidence. The adapter owns roster validation."),
    composition:{
      level:"Workflow",components:[
        {id:"alerts.drill-status",role:"Classify the fixture",contract:"CountTest terminates technical handling. CheckRoster opens Exercise only for the configured session. Other inputs are denied."},
        {id:"alerts.drill-scope",role:"Check participant access",contract:"CheckScope targets the same fixture and roster revision. Only AllowView yields Allowed. Invalid or excluded results yield Denied."},
      ],
      storage:"Save a session-local decision and roster revision with a short-lived fixture reference. Keep technical counts separate from content.",
      failure:"A missing roster decision blocks the preview. Never widen access to recover from a parsing failure.",
    },
    ...chart("Screening",["Counted","Blocked","Admitted"],[
      ["Screening","Test","Technical test","Counted","Count only."],
      ["Screening","Denied","Not an eligible fixture","Blocked","Suppress the view."],
      ["Screening","Exercise","Configured exercise","Roster","Check the scope."],
      ["Roster","Stale","Wrong fixture identity","Roster","Reject the scope reply."],
      ["Roster","Allowed","Participant passes both checks","Admitted","Admit this fixture only."],
      ["Roster","Denied","Scope or enrolment failed","Blocked","Suppress the view."],
    ],[
      ["Technical only","Test","Counted","Never open content."],
      ["Wrong session","Denied","Blocked","No scope lookup."],
      ["Corrected scope","Exercise Stale Allowed","Admitted","Admit the selected fixture."],
      ["Unlisted participant","Exercise Denied","Blocked","No preview."],
    ]),
  },
  {
    id:"alerts.drill-preview", industry, title:"Retire expired or superseded exercise previews",
    pattern:"Identity and time intersection", keywords:"CAP exercise timeline cancellation supersession fixture expiry preview",
    summary:"Enforce one effective interval per admitted message. An update ends the old preview and requires separate admission of its replacement.",
    owner:"The exercise journal selects the current revision. The simulated clock controls its eligible preview interval.",
    identity:"Pin fixture identity and information block under the exercise thread. Each replacement receives a fresh preview and separate timer identity.",
    invariant:"A view requires current lineage and an active interval. Cancellation, replacement or expiry permanently closes this preview, even before its first display.",
    recovery:"Rebuild current lineage before evaluating timers. Discard late checks after retirement and invalidate the old view before considering any replacement.",
    reference:reducer("DrillPreview","Tests fixture correlation, replay and retirement. Child adapters validate lineage and the current interval before every enable decision."),
    composition:{
      level:"Workflow",components:[
        {id:"alerts.drill-lineage",role:"Identify the current fixture",contract:"Select pins the preview. Remove or Replace closes the original identity. Updates never inherit another admission."},
        {id:"alerts.drill-window",role:"Limit preview duration",contract:"EnableUntil yields Effective only while the fixture remains current. Hide yields Expired for that identity."},
      ],
      storage:"Save current fixture, bounds and retirement state together. Invalidate any pending enable record when the fixture is replaced.",
      failure:"A stale timer cannot reopen a hidden view. Keep unknown predecessors and ambiguous intervals outside the preview.",
    },
    ...chart("Pending",["Hidden"],[
      ["Pending","Effective","Current fixture inside its interval","Visible","Show the local fixture."],
      ["Pending","Retire","Cancelled, replaced or expired before activation","Hidden","Suppress the fixture."],
      ["Visible","Replay","Repeated enable for this fixture","Visible","Ignore the duplicate."],
      ["Visible","Expired","Interval ended","Hidden","Remove the fixture."],
      ["Visible","Changed","Cancelled or superseded","Hidden","Remove the original fixture."],
    ],[
      ["Normal interval","Effective Replay Expired","Hidden","One preview until expiry."],
      ["Superseded","Effective Changed","Hidden","Replacement needs new admission."],
      ["Missed interval","Retire","Hidden","No display."],
    ]),
  },
  {
    id:"alerts.exercise-console", industry, title:"Offline CAP exercise administration console",
    pattern:"Revocable local training view", keywords:"OASIS CAP training console technical test participant exercise local preview",
    summary:"Count technical tests and support a time-limited exercise preview for a designated participant in an isolated training session.",
    owner:"The training administrator owns the session and roster. The console has no alert transport, operational credentials or external recipients.",
    identity:"Use a synthetic session, participant, roster epoch, fixture identity and preview generation. Scope all local view changes to this exact binding.",
    invariant:"Only admitted and effective exercise content can appear in the local view. Recheck current authority and interval at render time. Test content never appears. No command transmits an alert.",
    recovery:"Start hidden after interruption. Rebuild lineage and recheck enrolment and expiry before restoring a preview. Revocation immediately suppresses access and invalidates queued view changes.",
    reference:reducer("ExerciseConsole","Integration drives both workflows through admission, local preview and supersession. No real alert content, network I/O or public delivery."),
    composition:{
      level:"System",components:[
        {id:"alerts.drill-admission",role:"Control session admission",contract:"Counted and Denied close intake. Admit enables a local timeline watch only for the screened fixture."},
        {id:"alerts.drill-preview",role:"Control visibility",contract:"Watch follows one admitted identity. ShowFixture and HideFixture affect only its local view. Roster revocation overrides either state."},
      ],
      storage:"Keep the exercise journal and view state in an isolated session store. Atomically compare roster and fixture revisions when recording eligibility. Retain only counts for tests.",
      failure:"Hide on uncertain time, lost session authority or supersession. Never forward a fixture to an external alert service.",
    },
    ...chart("Intake",["Closed"],[
      ["Intake","Counted","Technical test","Closed","Count without rendering."],
      ["Intake","Denied","Exercise admission refused","Closed","Suppress content."],
      ["Intake","Admit","Exercise admission matches","Scheduled","Watch this local fixture."],
      ["Scheduled","Stale","Preview belongs to another fixture","Scheduled","Reject the view."],
      ["Scheduled","Hide","Eligibility ends before preview","Closed","Remove any pending view."],
      ["Scheduled","Show","Current admission and effective interval","Displaying","Render locally."],
      ["Displaying","Replay","Duplicate preview evidence","Displaying","Do not create another view."],
      ["Displaying","Hide","Expired or superseded","Closed","Remove the local preview."],
      ["Displaying","Revoked","Participant authority withdrawn","Closed","Clear the local preview."],
    ],[
      ["Technical test","Counted","Closed","No participant display."],
      ["Excluded participant","Denied","Closed","No timeline watch."],
      ["Retired before display","Admit Hide","Closed","No render command."],
      ["Exercise replaced","Admit Stale Show Replay Hide","Closed","Only the admitted revision appears once."],
      ["Roster change","Admit Show Revoked","Closed","Clear the view before the original expiry."],
    ]),
  },
];
