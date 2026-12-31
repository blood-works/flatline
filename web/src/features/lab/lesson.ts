import { parse, play, type Model, type Rule } from "./model.ts";

// The payment story illustrates the retry policy. Keep the catalogue's
// original names and step numbers for links, compiler inputs and handoffs.
export const retryId = "resilience.backoff";
export const cases = [
  ["Unknown outcome", "The bank’s reply gets lost"],
  ["Permanent error", "The bank declines the payment"],
  ["Old timer", "The request never leaves the shop"],
  ["First attempt", "The bank confirms the payment"],
  ["Retry limit", "The connection keeps failing"],
  ["Deadline missed", "The retry arrives too late"],
] as const;

const eventNames: Record<string,string> = {
  Applied:"Bank confirms payment", Permanent:"Bank declines payment", Uncertain:"Reply lost",
  NotSent:"Request never sent", Limit:"Retry limit reached", Expired:"Deadline passed",
  Early:"Timer fires early", Wake:"Timer fires",
};
const decisions: Record<string,string> = {
  Succeeded:"Payment complete", Failed:"Stop here", Waiting:"Wait to retry",
  Attempt:"Try again", Investigating:"Check with the bank", Exhausted:"Stop retrying",
};
const nextActions: Record<string,string> = {
  Early:"Try before the wait is over", Wake:"Advance to the retry time", Applied:"Receive confirmation",
  NotSent:"Lose the connection again", Limit:"Reach the retry limit", Expired:"Pass the deadline",
};
const explanations: Record<string,[string,string]> = {
  Applied:["Payment confirmed. Stop here.", "The bank confirmed this payment. Sending it again could charge the customer twice."],
  Permanent:["Payment declined. Stop here.", "The bank gave a final answer. Flatline records the decline and schedules no retry. This is the expected result for this example."],
  Uncertain:["Check before trying again.", "The bank may already have charged the customer. Flatline waits for someone to check the original payment with the bank. A timer alone cannot make a retry safe."],
  NotSent:["It’s safe to schedule a retry.", "The shop knows the request never left, so the bank couldn’t have charged the customer. Flatline waits until the retry is due."],
  Early:["Too early. Keep waiting.", "The timer fired before the agreed time. Flatline ignores it and keeps the original retry time."],
  Wake:["One more attempt is allowed.", "The retry is due, there’s time left and the previous request never went out. The shop can try the same payment again."],
  Expired:["The deadline has passed.", "The retry arrived too late. Flatline stops without sending another request."],
  Limit:["No retries remain.", "Flatline stops so the shop can tell the customer the payment could not be sent."],
};
const ruleNotes: Record<string,string> = {
  Applied:"Applied means the bank confirmed the payment. Succeeded closes the attempt.",
  Permanent:"Permanent means the bank gave a final refusal. Failed describes the payment. The example is behaving as expected.",
  Uncertain:"Uncertain means the reply is missing. Investigating puts the payment on hold while the shop checks with the bank.",
  NotSent:"NotSent means the request never went out. Waiting keeps the shop from retrying too soon.",
  Early:"Early leaves the payment in Waiting. The original retry time still applies.",
  Wake:"Wake means the retry is due. Only a payment in Waiting can return to Attempt.",
  Expired:"Expired means the deadline has passed. Exhausted prevents another attempt.",
  Limit:"Limit means there are no retries left. Exhausted ends the process.",
};
const words = (s:string) => s.replace(/([a-z])([A-Z])/g,"$1 $2").replaceAll("_"," ");

export function lesson(m:Model, table:Rule[], scenario:number, history:string[], source:string) {
  const payment = m.id === retryId;
  const path = m.scenarios[scenario];
  const trace = play(m,table,history);
  const last = trace.at(-1);
  const current = last?.state ?? m.initial;
  const onPath = history.every((e,i) => e === path.events[i]);
  const next = onPath ? path.events[history.length] : undefined;
  const changed = trace.find(r => r.expected !== r.to);
  const edge = m.edges.find(r => r.from === last?.from && r.event === last?.event);
  const eventLabel = (e:string) => payment ? eventNames[e] : words(e);
  const stateLabel = (s:string) => payment ? decisions[s] : words(s);
  const before = last && (payment && last.from === "Attempt" ? "Payment attempt" : words(last.from));
  const actual = last?.to ? stateLabel(last.to) : "Stay in place";
  const lost = changed?.event === "Uncertain" && changed.to === "Waiting" && payment;
  const timerTest = payment && trace.length === 1 && last?.event === "Uncertain";
  let action = next;
  let button = next && (payment ? nextActions[next] ?? eventNames[next] : "Next · " + words(next));
  if (timerTest) {
    action = "Wake";
    button = "What if a timer fires?";
  }
  let heading = payment ? "The customer clicks Pay." : words(m.initial);
  let detail = payment ? "Choose what happens to the request to see whether the shop should try again." : path.expect;
  if (last) {
    if (changed) {
      heading = "Your code changed the outcome.";
      detail = `The original rule for ${eventLabel(changed.event)} would lead to “${changed.expected ? stateLabel(changed.expected) : "Stay in place"}”. Your version gives “${changed.to ? stateLabel(changed.to) : "Stay in place"}”.`;
      if (lost && timerTest) {
        heading = "Your code schedules a risky retry.";
        detail = "The reply went missing. The bank may already have taken the payment. Let the timer fire to see what your change allows.";
      } else if (lost && last.event === "Wake" && current === "Attempt") {
        heading = "A second charge is now possible.";
        detail = "Your timer allowed another attempt before the shop checked the first payment. Restore the original code to block this retry.";
      }
    } else if (last.to === null) {
      const parked = payment && current === "Investigating" && last.event === "Wake";
      heading = parked ? "The timer fired. No second attempt." : "Nothing changed.";
      detail = parked ? "The payment is still unconfirmed. Only evidence about the original payment can resolve it." :
        `There is no rule for ${eventLabel(last.event)} in ${words(current)}. The state stays the same.`;
    } else if (payment) {
      [heading,detail] = explanations[last.event];
    } else {
      heading = words(current);
      detail = edge?.action ?? "";
    }
  }
  const rule = last ?? (next ? {from:current,event:next} : undefined);
  const lines = source.split("\n");
  const row = rule && parse(m,source).find(r => r.from === rule.from && r.event === rule.event);
  const line = row?.line ?? lines.findIndex(l => l.trim().startsWith("_ => .None"))+1;
  const explanation = payment && last && !changed ? ruleNotes[last.event] : undefined;
  const note = row?.to === null ? "This rule explicitly ignores the event. The state stays the same."
    : !row ? "No rule matched, so the workflow stays where it is."
    : explanation ?? `When ${row.event} happens in ${row.from}, this rule selects ${row.to} as the next state.`;
  return { payment, trace, last, current, onPath, heading, detail, action, button,
    before, actual, eventLabel, line, code:lines[line-1].trim(), note };
}
