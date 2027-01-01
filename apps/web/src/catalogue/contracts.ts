import { operations, publications } from "./generated/operations.ts";
import { chart, example } from "./protocols.ts";
import type { Edge, Workflow } from "./types.ts";

function words(label: string) {
  return label.replace(/[_./-]/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2").replace(/\s+/g, " ").trim();
}

function label(publisher: string, service: string, name: string) {
  const clean = words(service.replace(/^(xero|twilio)[_-]/, ""));
  const product = clean === publisher || publisher === "Google" && name.startsWith(service + ".")
    ? publisher : publisher + " " + clean;
  const title = words(name).replace(/^Post /, "Submit ").replace(/^Patch /, "Amend ");
  return product + " · " + title.charAt(0).toUpperCase() + title.slice(1);
}

// The provider's input and response schemas define the boundary. A successful
// receipt is deliberately weaker than a fulfilled order or a settled payment.
export const contracts: Workflow[] = operations.map(row => {
  const [id, pub, industry, name, section, required, token, success, receipts, errors, tracking, status, values] = row;
  const [publisher, service, url] = publications[pub];
  const transport = publisher === "AWS" ? "Smithy service model" : publisher === "Google" ? "Discovery document" : "OpenAPI specification";
  const code = /^\d{3}$/.test(success) ? "HTTP " + success : success;
  const target = tracking ? "Awaiting" : "Acknowledged";
  const fields = required.join(", ");
  const witness = tracking ? "the operation name" : status ? "the reported " + status : "a validated response field from " + receipts.join(", ");
  const match = code + " with " + witness;
  const scope = tracking
    ? "Track the named operation to its terminal response or error. Its result still needs domain validation."
    : "A receipt confirms the provider response only. Allow for pending work, partial results or a refusal inside a successful response.";
  const conditions = "Match the current operation, key, payload digest and attempt. ";
  const title = label(publisher, service, name);
  const pattern = tracking ? "Long-running operation" : status ? "Status receipt" :
    success === "202" ? "Asynchronous acceptance" : token ? "Token-bound submission" : "Command acknowledgement";
  const edges: Edge[] = [
    ["Ready","Submit","Validated " + name + " with " + fields + (token ? ". Bind " + token + " to the stable key" : "") + ".",
      "Queued","Commit one intent with its pinned operation contract."],
    ["Queued","Claimed","Store grants a live ticket with a newer attempt for the original key and payload",
      "InFlight","Record the fence. Never create another intent on a claim."],
    ["InFlight","Repeat","Same business identity and digest","InFlight","Return existing state. Do not dispatch."],
    ["InFlight","Lost","Reply missing or lease recovered","Uncertain","Retain the original key. Park the effect as UnknownOutcome."],
    ["InFlight","Fault","Unclassified error without proof of non-execution",
      "Uncertain","Preserve error evidence for review. Never infer permission to repeat."],
    ["InFlight","Incomplete","Missing evidence, unexpected response or unrecognised status","Uncertain","Retain the raw response in the protected audit record."],
    ["InFlight",status ? "Observed_" + values[0].replace(/[^a-zA-Z0-9]+/g,"_") : "Receipt",
      conditions + "Require " + match + (status ? " equal to " + values[0] : "") + ".", target,
      tracking ? "Persist the handle and watch it." : "Save the receipt. Leave downstream decisions to the business owner."],
    ["Uncertain","Inconclusive","No definitive evidence, wrong attempt or risk of late execution","Uncertain","Reject the decision. Keep the intent parked."],
    ["Uncertain","ConfirmReceipt",conditions + "Explicit reconciliation with " + match + ".",target,
      tracking ? "Observe the original job by name." : "Adopt the original receipt without a new command."],
    ["Uncertain","ConfirmFailure","Explicit, evidenced final failure of this attempt","Failed","Close the case with the decision record."],
    ["Uncertain","ConfirmAbsent","Explicit evidence of non-execution and exclusion of any late effect","Queued","Reopen the original intent only. Preserve all fences."],
  ];
  const traces: [string,string,string,string][] = [
    ["Provider receipt","Submit Receipt",target,"Keep the original " + code + " evidence."],
    ["Repeated intake","Submit Repeat Receipt",target,"One dispatch across both submissions."],
    ["Ambiguous fault","Submit Fault Inconclusive","Uncertain","Do not infer that the operation failed."],
    ["Invalid evidence","Submit Incomplete","Uncertain","Retain the request and investigate."],
    ["Reply lost","Submit Lost ConfirmReceipt",target,"Recover the original receipt without sending again."],
    ["Definitive refusal","Submit Lost ConfirmFailure","Failed","One terminal decision, no further dispatch."],
    ["Dispatch excluded","Submit Lost ConfirmAbsent Claimed Receipt",target,"A fresh claim resumes the original intent with no new command. Fence the superseded worker."],
  ];
  // Display the provider's own status and fault vocabulary. These observations
  // record evidence, including negative results inside successful responses.
  if (status) {
    const first = "Observed_" + values[0].replace(/[^a-zA-Z0-9]+/g,"_");
    for (const trace of traces) trace[1] = trace[1].replace(/\bReceipt\b/g,first);
    for (const value of values.slice(1)) {
      const event = "Observed_" + value.replace(/[^a-zA-Z0-9]+/g,"_");
      edges.push(["InFlight",event, conditions + code + " reports " + status + " equal to " + value,
        target,"Record " + value + " without inferring business completion."]);
      traces.push([status + " · " + value,"Submit " + event,target,
        "Retain the exact " + status + " value " + value + " for the domain decision."]);
    }
  }
  for (const error of errors) {
    const event = "Fault_" + error;
    edges.push(["InFlight",event, conditions + name + " returned " + error,"Uncertain",
      "Keep " + error + " as evidence. Verify execution before deciding whether to reopen."]);
    traces.push(["Reported fault · " + error,"Submit " + event,"Uncertain",
      "Keep the original attempt and " + error + ". No replacement submission."]);
  }
  if (tracking) {
    edges.push(
      ["Awaiting","Running","Same name with no terminal result","Awaiting","Continue the existing bounded watch."],
      ["Awaiting","Finished","Matching name, done and validated result","Completed","Record the operation response once."],
      ["Awaiting","Failed","Matching name, done and authoritative error","Failed","Retain the terminal operation error."],
    );
    traces.push(
      ["Asynchronous completion","Submit Receipt Running Finished","Completed","No second submission during polling."],
      ["Asynchronous failure","Submit Receipt Failed","Failed","Preserve the original job and its error."],
    );
  }
  return {
    id, industry, title, pattern,
    summary: "Check " + (required.length > 3 ? required.slice(0,3).join(", ") + " and " + (required.length - 3) + " more fields" : fields) +
      " before submission. " + (tracking ? "Track the returned operation by name." : status ? "Record " + status + " from " + code + "." : "Correlate " + code + " with " + receipts[0] + "."),
    keywords: [name, service, publisher, ...receipts, ...errors, ...values, token, "receipt lost reply duplicate"].join(" "),
    source: {
      publisher, title: service + " · " + transport, url, section,
      rule: "Selected input requirements for " + name + " include " + fields + ". Body fields apply when sending the corresponding request body. The " + code + " response model includes " + receipts.join(", ") + "." +
        (status ? " The " + status + " field has a declared vocabulary." : "") + (token ? " Use the declared " + token + " field for idempotency." : ""),
      boundary: "The source defines the interface. The selected receipt fields, fencing, audit trail and recovery decisions are Flatline policy. " + scope,
    },
    contract: {operation:id, publication:url, required, token, success, receipts, errors, tracking, status, values},
    owner: publisher + " owns the " + name + " response. The calling service owns the durable intent, its attempt and the decision to accept evidence.",
    identity: "Scope the operation to tenant, provider account, " + name + " and immutable business key. Bind the full canonical request including " + fields + "." +
      (token ? " Reuse the original " + token + " for the same payload." : " A local key alone cannot deduplicate external calls."),
    invariant: "Keep at most one unresolved " + name + " attempt. Require " + match + " before accepting a receipt. " + scope,
    recovery: "Recover the original attempt from the journal. Seek authenticated " + name + " evidence from " + publisher +
      ". A missing record or timeout is inconclusive. If no authoritative lookup exists, leave UnknownOutcome open for investigation.",
    reference: example("OperationRule",
      "The Blood test exercises this exact contract and the other published operations. Validate values, permissions and receipt authenticity in the adapter. Persist state and effects through the workflow store.",
      "packages/patterns/operation.blood","packages/patterns/tests/unit/operation_tests.blood","OperationRule"),
    ...chart("Ready", tracking ? ["Completed","Failed"] : ["Acknowledged","Failed"], edges,
      traces.map(([label,path,end,expect]) => [label,path.replace(/^Submit /,"Submit Claimed "),end,expect])),
  };
});
