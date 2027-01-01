import { caseStudy } from "../catalogue/brief.ts";

export const intro = "A station gate only needs to remember whether it’s locked. What does a payment service need to remember to avoid charging twice?";
export const definition = "A finite state machine tracks the current state and decides what each event can change. A statechart shows those rules as a diagram.";
export const originLead = "It took a pair of scientists thinking about brains, engineers designing circuits and a computer scientist with a standing Thursday appointment.";
export const history = [
  {
    date: "1943", title: "It started with a question about brains",
    text: "Could you describe a network of nerve cells using logic? Warren McCulloch and Walter Pitts tried it with a simplified model of neurons that fired or stayed quiet. That work helped set the stage for finite automata. The idea has roots more than eighty years deep, with several inventors along the way.",
    source: "A short history of finite automata", url: "https://www.cambridge.org/core/books/abs/resources-for-teaching-discrete-mathematics/twoway-deterministic-finite-automata/B38E24E8A55EF0464A835127FBBF162D",
  },
  {
    date: "1955–56", title: "Where does the bell belong?",
    text: "George Mealy and Edward Moore gave engineers two ways to describe outputs. Imagine a gate with a green lamp and a bell. The lamp glows whenever the gate is unlocked. That’s a Moore output, determined by state. The bell rings when a valid ticket arrives at a locked gate. That’s a Mealy output, determined by state and input together.",
    source: "Auburn University on Mealy and Moore machines", url: "https://eng.auburn.edu/~agrawvd/COURSE/E2200_Fall15/LECTURES/lec7_SeqCkt.pdf#page=26",
  },
  {
    date: "1956–59", title: "How much does the gate have to remember?",
    text: "A gate could keep a diary of every passenger. For the next push, a single fact will do. Is it locked? Stephen Kleene connected patterns of events to finite automata. Michael Rabin and Dana Scott explored the theory further in 1959, including machines that can follow several possible paths for the same input.",
    source: "Kleene on nerve nets and finite automata", url: "https://www.degruyterbrill.com/document/doi/10.1515/9781400882618-002/html",
    further: "Rabin and Scott’s contribution", more: "https://www.cambridge.org/core/books/abs/resources-for-teaching-discrete-mathematics/twoway-deterministic-finite-automata/B38E24E8A55EF0464A835127FBBF162D",
  },
  {
    date: "1980s", title: "Thursdays at the aircraft factory",
    text: "David Harel spent Thursdays with engineers working on the Lavi fighter aircraft at Israel Aircraft Industries. Imagine drawing every combination of radio mode, display mode and navigation mode on one sheet. Now add a switch. Harel’s statecharts let designers group related states and show parts that run in parallel. He published the formalism in 1987.",
    source: "Harel’s personal account", url: "https://www.state-machine.com/doc/Harel10.pdf",
    further: "The 1987 statecharts paper", more: "https://www.weizmann.ac.il/math/harel/sites/math.harel/files/users/user50/Statecharts.pdf",
  },
  {
    date: "Today", title: "The diagram can ask a coding agent a question",
    text: "An agent can write a booking service and a test that agrees with it in the same sitting. Give it an independent rule to challenge both. If a ticket has already opened one gate, can a delayed message open another? A two-state sketch just exposed a missing piece of the design. Somewhere, someone must remember which ticket was used.",
    source: "Test a duplicate with Blood", url: "/docs/state-machines#duplicates",
  },
];

export const units = [
  { title: "Read a statechart", goal: "Learn the vocabulary by making three decisions." },
  { title: "Compare five industries", goal: "See how event order affects deliveries, referrals and payments." },
  { title: "Recover interrupted work", goal: "Crash a worker, unwind a sale and repair a batch." },
  { title: "Build with an agent", goal: "Write a test that catches a second dispatch for the same order." },
];

interface Exercise {
  unit: number;
  slug: string;
  subject: string;
  title: string;
  id: string;
  scenario: string;
  event: string;
  expected: string;
  occurrence?: number;
  story: string;
  question: string;
  right: string;
  wrong: string;
  reason: string;
  mistake: string;
  tryIt: string;
  guide: string;
  reading?: [string, string];
  reflection?: [string, string];
}

const exercises: Exercise[] = [
  {
    unit: 0, slug: "lost-reply", subject: "States and events", title: "Did I pay twice?",
    id: "resilience.backoff", scenario: "Unknown outcome", event: "Uncertain", expected: "Investigating",
    story: "You tap your card for coffee. The terminal spins. The barista reaches for the retry button. The bank might already have taken your money.",
    question: "The reply is missing. What should the terminal do?",
    right: "Check the original payment", wrong: "Try the payment again",
    reason: "A state is what the machine remembers. An event is news it receives. Here the news is uncertainty. The arrow to Investigating tells the worker to wait for evidence about the first payment.",
    mistake: "A timeout tells you how long you waited. It says nothing about whether the bank charged you.",
    tryIt: "Select Stop before sending. Step through the early alarm and the real one. Now lose the reply. Why is there no timer this time?",
    guide: "/docs/durable-workflows#ticket",
    reflection: ["Break the rule in the sandbox", "Choose Break one rule to replace Investigating with Waiting for the Uncertain event. Select Run & verify. The code can compile while the payment rule fails. Find the first difference, then choose Restore original."],
  },
  {
    unit: 0, slug: "wrong-parcel", subject: "Guards", title: "The scanner found the wrong box",
    id: "retail.carrier-handover", scenario: "Wrong parcel", event: "OtherParcel", expected: "Checking",
    story: "You are waiting for the carrier to confirm parcel 64. A scan arrives. Right van, right day, right depot. Parcel 63.",
    question: "Is that enough to tell the customer their parcel has shipped?",
    right: "Keep checking parcel 64", wrong: "Send the tracking link",
    reason: "A guard is a condition on an arrow. This one asks whether the scan identifies the parcel we handed over. An event can arrive without moving us to a new state.",
    mistake: "The driver could have taken both boxes, but this scan identifies only one of them.",
    tryIt: "Select Scan box 63, then take the next step. Watch what changes when the carrier finally scans 64. Compare that with a refused collection.",
    guide: "/docs/catalogue#custody",
  },
  {
    unit: 0, slug: "double-click", subject: "Commands", title: "One click, two emails?",
    id: "documents.approval-revision", scenario: "Duplicate submission", event: "Replay", expected: "Review",
    story: "You submit a document for review. The browser hangs. You click again. The reviewer already has the first assignment.",
    question: "What should the second click do?",
    right: "Keep the original assignment", wrong: "Invite the reviewer again",
    reason: "A command asks another part of the system to do work. Two paths can finish in Review yet send different numbers of invitations. Count the commands as well as checking the state.",
    mistake: "A second notification may look harmless here. Swap the invitation for a paid extraction and the same bug costs money.",
    tryIt: "Go back one step and compare the two clicks. Then replace the draft. The state still says In review. Which action now needs to happen a second time?",
    guide: "/docs/state-machines#duplicates",
  },
  {
    unit: 1, slug: "defence", subject: "Defence logistics", title: "The receipt beats the truck",
    id: "defence-logistics.in-transit-balance", scenario: "Receipt first", event: "Receipt", expected: "ReceiptOnly",
    story: "A depot receives seven boxes of stationery. Its scanner is quicker than the dispatch office. Your in-transit report still shows zero when the receipt arrives.",
    question: "How do you keep a balance of minus seven off the report?",
    right: "Save the unmatched receipt", wrong: "Discard it until dispatch reports in",
    reason: "The order in which reports arrive can differ from the order of physical events. Keeping the first receipt lets you match the shipment later without counting the boxes as still on the road.",
    mistake: "Throw away that receipt and the later dispatch notice can leave seven imaginary boxes in transit.",
    tryIt: "Play the two receipts and the late confirmation. Then change the count. Which quantity must the depot confirm to clear the balance?",
    guide: "/docs/verification#scope",
    reading: ["Defence Logistics Management Standards, volume 2", "https://www.dla.mil/Portals/104/Documents/DLMS/Manuals/DLM/V2/Volume2.pdf"],
  },
  {
    unit: 1, slug: "aerospace", subject: "Aerospace", title: "A new edition of Mars",
    id: "aerospace.archive-publication", scenario: "Race at publication", event: "Stale", expected: "Held",
    story: "You’re adding a planetary observation to an archive. Your candidate passed review against edition 7. In the time it took to reach the publish button, a colleague released edition 8.",
    question: "Can your reviewed edition go straight out?",
    right: "Review it against edition 8", wrong: "Publish the approved candidate",
    reason: "The approval belongs to a specific starting version. Check that version again at publication. Otherwise a perfectly reviewed release could erase your colleague’s changes.",
    mistake: "The review never saw edition 8. A green tick from yesterday cannot resolve today’s conflict.",
    tryIt: "Publish as planned, then release edition 8 first. The package passed review in both cases. Where does the archive catch the difference?",
    guide: "/docs/verification#scope",
    reading: ["NASA JPL on state machines in F Prime", "https://fprime.jpl.nasa.gov/v3.6.2/docs/user-manual/framework/state-machines/"],
  },
  {
    unit: 1, slug: "healthcare", subject: "Healthcare administration", title: "Two desks, one referral",
    id: "healthcare.referral-task", scenario: "Contested decision", event: "Other", expected: "Received",
    story: "The morning scheduling team takes a referral for review. A second team sees the same item in an old queue and tries to accept it.",
    question: "Who can start scheduling in this example?",
    right: "Only the assigned team", wrong: "Whichever desk responds first",
    reason: "Received and Accepted have different meanings. The first records responsibility for the review. The second records a decision by the owner. This example uses synthetic identifiers for administrative work.",
    mistake: "The second desk has a copy of the task. That alone does not give it authority to decide.",
    tryIt: "Take the next step to see the morning desk accept the referral. How would a real system check that the reply came from that team?",
    guide: "/docs/agent-tools#machine",
    reading: ["HL7 FHIR task statuses", "https://hl7.org/fhir/R4/codesystem-task-status.html"],
  },
  {
    unit: 1, slug: "finance", subject: "Finance", title: "The cancel button lost a race",
    id: "fix.pending-precedence", scenario: "Fill wins", event: "Full", expected: "FullyFilled",
    story: "An exchange acknowledges a cancellation request. While it is pending, a trade uses every remaining unit of the order. Your screen has room for one headline.",
    question: "Which fact must survive the next update?",
    right: "All units traded", wrong: "The cancellation succeeded",
    reason: "A pending cancellation and an execution can overlap. Preserve the filled quantity and wait for the final cancellation response. The FIX order examples document this race.",
    mistake: "The acknowledgement only says the cancellation request arrived. It cannot undo an execution.",
    tryIt: "Finish the full trade, then cancel the rest of a partially filled order. Which units can a successful cancellation still affect?",
    guide: "/docs/cookbook#settlement",
    reading: ["FIX order state changes, pending cancellation", "https://www.fixtrading.org/wp-content/uploads/download-manager-files/Order-State-Changes.pdf#page=14"],
  },
  {
    unit: 1, slug: "communications", subject: "Communications", title: "The email that may arrive twice",
    id: "communications.smtp-data-transfer", scenario: "Reply lost", event: "Lost", expected: "Uncertain",
    story: "Your mail server sends the last byte of a message. The connection drops before the other server’s reply arrives. The recipient might already have a copy on the way.",
    question: "What can this sender honestly record?",
    right: "Acceptance is uncertain", wrong: "The relay refused the message",
    reason: "Losing a reply and receiving a refusal are different events. This example preserves the uncertainty for investigation. Even a positive relay reply cannot tell you that a person read the email.",
    mistake: "The connection can break after the relay accepts the message. A second submission could produce a duplicate.",
    tryIt: "Accept the email, then drop the connection instead. What evidence makes the difference between acceptance and an unknown result?",
    guide: "/docs/operations#partition",
    reading: ["SMTP mail transactions in RFC 5321", "https://www.rfc-editor.org/rfc/rfc5321.html#section-3.3"],
  },
  {
    unit: 2, slug: "worker-crash", subject: "Recovery", title: "The worker disappeared with the receipt",
    id: "payments.account-transfer", scenario: "Two crash points", event: "DebitOutcomeUnknown", expected: "Debiting",
    story: "You’re moving 2,000 units between two accounts. The first worker disappears just as the ledger updates. Its replacement finds an unfinished debit.",
    question: "What should the replacement do first?",
    right: "Look up the original debit", wrong: "Issue a new debit",
    reason: "The workflow keeps the unresolved key. A matching debit receipt can let it continue to credit the other account. Only authoritative evidence that the debit never ran can justify another attempt after explicit reconciliation.",
    mistake: "A new worker inherits the old uncertainty. Starting with a fresh key risks moving the money twice.",
    tryIt: "Follow the debit receipt and the later credit interruption. Then lose the clearing reply. Which request must the next worker investigate?",
    guide: "/docs/payment-recovery#experiment",
  },
  {
    unit: 2, slug: "undo", subject: "Compensation", title: "The courier says no",
    id: "retail.order-fulfilment", scenario: "Shipping refused", event: "ShipFailed", expected: "Compensating",
    story: "The shop has reserved the last pair of boots and secured a card authorisation. The courier definitively refuses the job before collection.",
    question: "What starts the recovery in this shop?",
    right: "Void the card authorisation", wrong: "Release the stock and close the order",
    reason: "Compensation is work that undoes an earlier commitment. This shop waits for the card hold to be voided before releasing the boots. Both steps need receipts.",
    mistake: "Putting the boots back on sale would leave the customer’s card hold unresolved.",
    tryIt: "Follow the two receipts that undo the order. Then fail the reversal. Which commitment still needs someone’s attention?",
    guide: "/docs/workflows#families",
  },
  {
    unit: 2, slug: "batch", subject: "Parallel work", title: "Three jobs you can save",
    id: "data.partitioned-import", scenario: "Selective replay", event: "BarrierReported [ignored]", expected: "CompletedPartial",
    story: "Four workers process a batch. Two succeed, one reports failure and one needs manual replay. The same progress report arrives again.",
    question: "How much fresh work did that report prove?",
    right: "None. Keep the counts", wrong: "Add two more successes",
    reason: "A barrier collects results from independent workers. A report revision identifies the snapshot you’ve already counted. One newer report can replace it after the targeted repair.",
    mistake: "Counting the same report twice makes four jobs look finished. The two outstanding outcomes disappear from view.",
    tryIt: "Step forward to the new report. Count how many jobs actually needed replay. How much work would you repeat by running all four again?",
    guide: "/docs/cookbook#parallel",
    reflection: ["Check your arithmetic", "Suppose each partition takes six worker minutes. A full rerun costs 24 worker minutes. Replaying one costs six. That saves 18 worker minutes for this repair. Parallel runs might finish at the same time on the clock. Measure elapsed time and total work separately."],
  },
  {
    unit: 3, slug: "capstone", subject: "Final project", title: "Ship the order once",
    id: "retail.order-system", scenario: "Duplicate checkout messages", event: "Paid", occurrence: 2, expected: "Dispatching",
    story: "Your agent just wrote a warehouse integration. The happy path works. The payment service sends its confirmation twice, and a second picking slip comes out of the printer.",
    question: "Which test would catch the extra slip?",
    right: "Count dispatch commands after both receipts", wrong: "Check that the order says Dispatching",
    reason: "Both implementations can reach Dispatching. Only one asks the warehouse to act twice. A small test of the command list gives a reviewer a way to challenge a large generated change.",
    mistake: "A status check passes even if a worker prints a slip every time it sees Paid.",
    tryIt: "Step back to the first payment confirmation and compare the two dispatch decisions. Then repeat a return. Which command must happen only once in each case?",
    guide: "/docs#change",
    reflection: ["What would you send back for another review?", "A patch that ignores every later payment might pass the single-parcel test. It could also hide a changed payment reference or block the second parcel. Give the agent those two cases before asking it to write more code."],
  },
];

export const course = exercises.map((exercise, index) => {
  const { id, scenario, event, expected, slug } = exercise;
  const { steps, link, item } = caseStudy(id, scenario);
  const matches = steps.filter(s => s.event === event);
  const position = steps.indexOf(matches[(exercise.occurrence ?? 1) - 1]);
  const step = steps[position];
  if (!step || step.to !== expected) throw Error("Academy exercise needs review: " + slug);
  return {
    ...exercise, number: index + 1, href: "/academy/" + slug, link, step,
    edit: link.lab + "&step=" + (position + 1),
    checkpoint: link.brief + "&step=" + (position + 1),
    command: item.reference.command, scope: item.reference.scope,
  };
});

export function lessonFor(id: string, scenario: string) {
  const match = course.find(l => l.id === id && l.scenario === scenario);
  return match ? { href: match.href, number: match.number } : null;
}

export const projectBundle = "/catalogue/v1/retail.order-system.bundle.json";
export const project = [
  "Two warehouses can now share an order. Can the first parcel leave while the second is delayed? Who can authorise a partial refund?",
  "The coding agent starts with the OrderSystem example and uses Blood 0.0.28 to expose the gap. The original rule treats a second dispatch as a duplicate, even when a second parcel is legitimate.",
  "The agent models each parcel separately and interrupts a synthetic booking. The affected parcel waits for confirmation while unrelated orders keep moving.",
  "A reviewing agent checks the command counts and recovery tests. The decision for the business is whether the extra delivery cost is worth getting part of the order to the customer sooner.",
];
