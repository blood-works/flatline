import { caseStudy } from "../catalogue/brief.ts";
import { nativeSource } from "./academySource.ts";
import { model } from "../features/lab/model.ts";
import type { course } from "./academy.ts";

// Only the captions and layout belong here. The catalogue owns every event,
// transition, guard and effect, including repeated events and self-loops.
type Plan = {
  cases: [scenario: string, label: string, stopAt: number][];
  places: Record<string, [column: number, row: number, caption: string, symbol: string]>;
  events: Record<string, [headline: string, explanation: string]>;
};

const plans: Record<string, Plan> = {
  "lost-reply": {
    cases: [["Unknown outcome","Lose the reply",1],["Old timer","Stop before sending",1],["First attempt","Approve payment",1]],
    places: {
      Attempt:[0,1,"Tap card","card"], Investigating:[2,1,"Check bank","search"],
      Waiting:[1,2,"Wait","clock"], Succeeded:[1,0,"Paid","tick"],
    },
    events: {
      Uncertain:["The reply goes missing","The bank may already have taken the money. Keep the original payment on hold. No retry timer starts."],
      NotSent:["Nothing left the shop","The terminal can prove it never sent the request. There’s time for a retry, so it sets one timer."],
      Early:["The timer fires early","Keep waiting. An early alarm cannot authorise a payment."],
      Wake:["The wait is over","The right timer has fired before the deadline. A worker can claim the same payment again."],
      Applied:["The bank confirms payment","The receipt matches the request. Hand over the coffee and close the payment."],
    },
  },
  "wrong-parcel": {
    cases: [["Wrong parcel","Scan box 63",3],["Carrier scan","Scan box 64",2],["Collection refused","Refuse collection",3]],
    places: {
      Packed:[0,0,"Packed","box"], HandingOver:[1,0,"Handover","truck"], Checking:[1,1.7,"Check ID","search"],
      Collected:[2,0,"Collected","tick"], Returned:[2,1.7,"Returned","box"],
    },
    events: {
      Book:["Book collection","Seal parcel 64 and ask the driver to collect it once."],
      Lost:["The scanner goes offline","Hold the parcel record open. We don’t yet know who has the box."],
      OtherParcel:["The scan says 63","Wrong serial. No tracking message goes out. Watch the arrow come back to the same state."],
      Scan:["Parcel 64 is on the van","The carrier’s receipt matches this parcel. Share the original tracking number."],
      ReturnedToDepot:["The box is back","The carrier refused the booking and the depot verified the physical parcel. Release the lock."],
    },
  },
  "double-click": {
    cases: [["Duplicate submission","Click twice",2],["Editor wins the race","Replace the draft",2],["Current signature","Approve it",2]],
    places: {
      Draft:[0,1,"Draft","file"], Review:[1,1,"In review","search"], Approved:[2,0,"Approved","tick"], Rejected:[2,2,"Rejected","cross"],
    },
    events: {
      Submit:["Send edition 7 for review","The reviewer gets one assignment for this exact edition."],
      Replay:["A second click lands","The same edition is already waiting for review. The count stays at one assignment."],
      Reject:["The reviewer says no","Close the review without granting permission to publish."],
      Replace:["Edition 8 replaces 7","The review stays open, but the old assignment is void. Send one fresh request for edition 8."],
      Stale:["Approval arrives for 7","The answer is for the old edition. Keep edition 8 in review."],
      Approve:["Approval matches edition 7","Only that edition may be released."],
    },
  },
  defence: {
    cases: [["Receipt first","Receipt first",1],["Quantity conflict","Change the count",3],["Customer pickup","Collect in person",1]],
    places: {
      Empty:[0,1,"No record","file"], Outstanding:[1,0,"In transit","truck"], ReceiptOnly:[1,1,"Receipt only","file"],
      Matched:[2,0.5,"Matched","tick"], Excluded:[1,2,"Excluded","cross"],
    },
    events: {
      "Empty/Receipt":["Seven boxes arrived","Save the receipt. Until dispatch reports in, the in-transit count stays at zero."],
      "ReceiptOnly/Receipt":["The scanner repeats itself","The depot has already recorded those seven boxes. The count stays at zero."],
      "ReceiptOnly/Confirmed":["Dispatch catches up","The reports match. The boxes have arrived, so there is nothing left in transit."],
      "Empty/Confirmed":["Seven boxes leave","Add seven to the in-transit count while you wait for the depot."],
      "Confirmed.same":["Same notice, same seven","The shipment is already counted. Seven boxes are still in transit."],
      "Confirmed.conflict":["The next notice says six","The shipment ID matches but the quantity changed. Reject the correction and keep seven."],
      "Outstanding/Receipt":["Seven arrive at the depot","The receipt matches the original quantity. Remove all seven from the balance."],
      OutOfScope:["The customer collected them","This pickup is outside the in-transit report. Leave the balance alone."],
    },
  },
  aerospace: {
    cases: [["Race at publication","Release edition 8 first",2],["New edition","Publish as planned",3],["Bad package","Damage the file",1]],
    places: {
      Intake:[0,0,"Intake","planet"], Review:[1,0,"In review","search"], Published:[2,0,"Published","tick"], Held:[1,1.7,"On hold","pause"],
    },
    events: {
      Ready:["Edition 7 is current","The archive accepts the candidate for review against edition 7."],
      Stale:["The archive has moved on","Edition 8 is now current. Hold the candidate and ask for a new review against that version."],
      Duplicate:["The same file arrives twice","Keep the existing assessment. There is no second review."],
      Publish:["The versions still agree","Publish one new edition and queue its announcement."],
      Hold:["The package fails intake","Keep the existing archive. The candidate never reaches review."],
    },
  },
  healthcare: {
    cases: [["Contested decision","Try the other desk",2],["Intake only","Repeat intake",2],["Returned task","Decline referral",2]],
    places: {
      Requested:[0,1,"Referral","file"], Received:[1,1,"Assigned","person"], Accepted:[2,0,"Accepted","calendar"], Rejected:[2,2,"Returned","cross"],
    },
    events: {
      Receive:["The morning desk takes the file","One team now owns the decision. Nobody has started looking for a slot."],
      Other:["The other desk tries to accept","Its team ID doesn’t match. Leave the referral with the morning desk."],
      Accept:["The owner accepts","The assigned team can start the scheduling work. No appointment has been booked yet."],
      Replay:["The same team receives it again","Keep the first assignment. The referral still needs a decision."],
      Reject:["The owner declines","Notify the sender and leave the calendar untouched."],
    },
  },
  finance: {
    cases: [["Fill wins","Fill the order",2],["Cancel wins residual","Cancel the rest",3],["Reject with residual","Refuse cancellation",3]],
    places: {
      Open:[0,0,"Open","file"], Pending:[0,1.7,"Cancelling","clock"], PartFilled:[1,0,"Part filled","chart"],
      FullyFilled:[1,1.7,"Filled","chart"], Resolved:[2,0.8,"Resolved","tick"],
    },
    events: {
      Pending:["The exchange gets the request","The cancellation is pending. The order can still trade."],
      Full:["All units trade","Record the full execution even though the cancellation is pending. Wait for its final response."],
      TooLate:["The cancellation was too late","Report the full fill. There are no units left to cancel."],
      Partial:["Only part of the order trades","Keep the completed trades and wait for news about the remaining units."],
      Cancel:["The exchange cancels the rest","The earlier trades stand. Only the unfilled quantity was cancelled."],
      Reject:["The exchange says no","The unfilled quantity stays open. The previous trades still count."],
    },
  },
  communications: {
    cases: [["Reply lost","Drop the connection",2],["Relay accepts","Accept the email",2],["Policy rejection","Reject the email",2]],
    places: {
      AwaitingData:[0,1,"Ready","mail"], AwaitingResult:[1,1,"Body sent","send"],
      Accepted:[2,0,"Accepted","tick"], Uncertain:[2,1,"Uncertain","search"], Refused:[2,2,"Refused","cross"],
    },
    events: {
      Continue:["The relay says 354","The server has permission to send the body of the email. Send it once."],
      Lost:["The final reply disappears","The relay might have accepted the message. Record the uncertainty before anyone decides to send another copy."],
      Success:["The relay says 250","Record acceptance by the next server. We still don’t know whether a person read it."],
      Refusal:["The relay refuses the message","Keep the permanent failure response. This time you have a definite answer."],
    },
  },
  "worker-crash": {
    cases: [["Two crash points","Lose the debit reply",2],["Settlement","Complete the transfer",5],["Clearing receipt missing","Lose the clearing reply",4]],
    places: {
      Pending:[0,0,"Requested","file"], Debiting:[1,0,"Debit","card"], Crediting:[2,0,"Credit","bank"],
      Clearing:[2,1.7,"Clearing","clock"], Settled:[1,1.7,"Settled","tick"],
    },
    events: {
      Submit:["Start a transfer","Request one debit of 2,000 units from the source account."],
      DebitOutcomeUnknown:["The debit worker disappears","Keep the payment key. A second worker cannot debit the account while the first result is unknown."],
      DebitSucceeded:["The original debit is confirmed","The matching ledger receipt lets the receiving account be credited."],
      CreditOutcomeUnknown:["A second worker crashes","The credit has no confirmed result. Keep the debit and check the original credit request."],
      CreditSucceeded:["The credit is confirmed","With a receipt for each side, submit the transfer for clearing."],
      ClearingSubmitted:["Clearing acknowledges the request","Save the reference and start the settlement timer."],
      ClearingSettled:["The transfer settles","Cancel the timer. The balances now reflect one transfer."],
      ClearingOutcomeUnknown:["Clearing goes quiet","Keep the key. No settlement timer, resubmission or reversal until the original submission is resolved."],
    },
  },
  undo: {
    cases: [["Shipping refused","Refuse collection",4],["Dispatch","Ship the boots",4],["Void failed","Fail the reversal",5]],
    places: {
      Pending:[0,0,"Order","file"], Reserving:[1,0,"Reserve","box"], Authorizing:[2,0,"Card hold","card"],
      Shipping:[2,1,"Ship","truck"], Completed:[2,2,"Shipped","tick"], Compensating:[1,1,"Undo","undo"],
      Compensated:[0,1,"Restored","tick"], Escalated:[1,2,"Review","person"],
    },
    events: {
      Submit:["The order arrives","Ask the warehouse to hold the boots."],
      StockReserved:["The boots are reserved","Use the reservation ID and request a card hold."],
      CardAuthorized:["The card hold succeeds","Book collection for the reserved pair."],
      ShipFailed:["The courier refuses","The boots never left the shop. Void the card hold first."],
      "CompensationSucceeded [card]":["The hold is gone","The card processor confirms the void. Now ask the warehouse to release the boots."],
      "CompensationSucceeded [stock]":["Back on the shelf","The warehouse confirms the release. No further action is needed."],
      OrderShipped:["The courier collects the boots","The tracking reference closes the order."],
      CompensationFailed:["The void fails","Stop and ask for help. Keep the evidence of the failed reversal."],
    },
  },
  batch: {
    cases: [["Selective replay","Repeat a report",4],["First report complete","Finish together",3],["Preparation failure","Fail setup",2]],
    places: {
      Pending:[0,0,"Queued","file"], Ingesting:[1,0,"Prepare","grid"], WaitingBarrier:[2,0,"Wait","clock"],
      CompletedPartial:[2,1.7,"Partial","grid"], Converged:[1,1.7,"Reported","tick"], Escalated:[0,1.7,"Review","person"],
    },
    events: {
      Submit:["Start a batch","Prepare a list of independent jobs."],
      BatchPrepared:["The jobs start","Remember the expected count. Collect a result from each worker."],
      PrepareFailed:["Setup fails","Stop before starting any jobs and flag the failure."],
      "BarrierReported [partial]":["One job needs replay","Two successes, one failure and one job set aside. Save the first report."],
      "BarrierReported [ignored]":["Same report, same totals","The revision hasn’t changed. Keep the original counts and replay only the job set aside."],
      "CompletedPartial/BarrierReported [complete]":["A newer report arrives","Replace the totals with three successes and one failure. No job is waiting for replay."],
      "WaitingBarrier/BarrierReported [complete]":["All jobs have reported","The first report covers the batch. There’s nothing to replay."],
    },
  },
  capstone: {
    cases: [["Duplicate checkout messages","Repeat payment",4],["Duplicate depot receipt","Repeat a return",4],["Recovery blocked","Block the refund",4]],
    places: {
      Open:[0,0,"Order","file"], Funding:[1,0,"Payment","card"], Dispatching:[2,0,"Dispatch","box"],
      Shipped:[2,1.7,"Shipped","truck"], Reversing:[1,1.7,"Reverse","undo"],
      Reversed:[0,1,"Restored","tick"], Review:[0,2,"Review","person"],
    },
    events: {
      "Open/Place":["Order 42 arrives","Ask checkout for stock and payment receipts."],
      "Funding/Place":["The same order arrives again","One checkout is enough. Ignore the matching duplicate."],
      "Funding/Paid":["Payment is confirmed","Send one dispatch instruction for the paid parcel."],
      "Dispatching/Paid":["The printer stays quiet","The stock and payment receipts match the first pair. Ignore the repeat. One dispatch instruction in total."],
      Collected:["The carrier confirms collection","Publish tracking for the matching parcel."],
      "Dispatching/Depot":["The parcel stayed at the depot","The collection is closed and the depot has the parcel. Start one reversal."],
      "Reversing/Depot":["The depot repeats its notice","Keep the reversal in progress. No second refund."],
      Reversed:["The reversal finishes","The refund and stock restoration are both confirmed."],
      ReversalIncident:["Recovery needs a person","Open a case. Keep the parcel out of dispatch."],
    },
  },
};

export function experiment(lesson: (typeof course)[number]) {
  const { cases, places, events } = plans[lesson.slug];
  const { item } = caseStudy(lesson.id, lesson.scenario);
  const chart = model(item);
  const paths = cases.map(([scenario, label, stopAt]) => {
    const { steps } = caseStudy(lesson.id, scenario);
    if (!steps[stopAt - 1]) throw Error("Invalid stopping point for " + scenario);
    return { label, scenario, stopAt, steps: steps.map(({ from, event, to }) => {
      const copy = events[from + "/" + event] ?? events[event];
      if (!copy || !places[from] || !places[to]) throw Error("Missing illustration for " + lesson.id + " " + event);
      return { from, event, to, headline: copy[0], detail: copy[1] };
    }) };
  });
  const first = paths[0];
  if (first.scenario !== lesson.scenario || first.steps[first.stopAt-1].event !== lesson.event)
    throw Error("Lesson and diagram disagree for " + lesson.slug);
  return { chart, paths, places, native:nativeSource(item) };
}

export type Experiment = ReturnType<typeof experiment>;
