import { pagination } from "./generated/pagination.ts";
import { chart, example } from "./protocols.ts";
import type { Edge, Workflow } from "./types.ts";

type Trace = [string,string,string,string];
export const pageMachines: Workflow[] = pagination.map(([publisher, service, industry, operation, rule])=>{
  const {id, inputToken, outputToken, required, items, mandatory, pageSize, partial} = rule;
  const name = operation.split("#").pop()!;
  const fields = required.join(", ");
  const subject = name.replace(/([a-z0-9])([A-Z])/g,"$1 $2").replaceAll("."," ");
  const constraint = fields ? "Bind " + fields + " before the first fetch." : "Pin all parameters before the first fetch.";
  const transitions: Edge[] = [
    ["Initial","Start",constraint + " Run budget positive and " + inputToken + " absent.","Fetching","Fetch page 1 under the pinned parameters."],
    ["Initial","Invalid","Scope incomplete, invalid page controls or unexpected starting cursor","Initial","Reject without a fetch."],
    ["Fetching","Stale","Key, version, page or cursor mismatch","Fetching","Reject the obsolete page."],
    ["Fetching","InvalidProjection","Unverified response fields or inconsistent continuation name and handle","Fetching","Reject the incomplete projection. Keep the current cursor."],
    ["Fetching","Continue","Valid " + items + " projection, unused " + outputToken + " and pages remaining","Staging","Stage even an empty page with its protected continuation handle."],
    ["Fetching","Final","Valid " + items + " projection and no further token","Staging","Stage the last page and its receipt."],
    ["Fetching","Expired","Provider confirms expired cursor","Rebuild","Preserve the old generation and start a separate traversal."],
    ["Fetching","Cycle","Previously committed " + outputToken + " repeats","Held","Hold the run and investigate the cursor cycle."],
    ["Fetching","Limit","Another page would exceed the run budget","Held","Keep the last safe checkpoint and surface the incomplete run."],
    ["Staging","WrongReceipt","Wrong page or content receipt","Staging","Reject without advancing the cursor."],
    ["Staging","Conflict","Durable store reports a conflicting payload","Held","Quarantine both receipts. Do not refetch or publish."],
    ["Staging","SavedMore","Matching receipt, pending continuation","Fetching","Commit the checkpoint. Issue one fetch with " + inputToken + " set to the saved handle."],
    ["Staging","SavedLast","Matching receipt, no continuation","Complete","Seal the traversal. Require separate reconciliation before publication."],
  ];
  const paths: Trace[] = [
    ["Empty page with continuation","Invalid Start Continue WrongReceipt SavedMore Stale Final SavedLast","Complete","Commit both pages once and retain one completion signal."],
    ["Expired token","Start Continue SavedMore Expired","Rebuild","Keep the prior complete view visible."],
    ["Duplicate continuation","Start Continue SavedMore Cycle","Held","Do not cycle on the same cursor."],
    ["Bounded work","Start Limit","Held","Do not report partial data as complete."],
    ["Inconsistent stage","Start Final Conflict","Held","Keep the conflicting generation private."],
    ["Field mask omitted the cursor","Start InvalidProjection Final SavedLast","Complete","Wait for a complete projection before accepting the last page."],
  ];
  if (mandatory) {
    transitions.push(["Fetching","MissingList",items + " omitted despite a required result member","Fetching","Reject the malformed response."]);
    paths.push(["Missing collection","Start MissingList Final SavedLast","Complete","Only an authenticated corrected response may advance the run."]);
  }
  if (partial.length) {
    transitions.push(["Fetching","Partial","A partial result is indicated by " + partial.join(", "),"Held","Hold this generation for scope repair."]);
    paths.push(["Incomplete coverage","Start Partial","Held","Do not publish a partial view."]);
  }
  return {
    id, industry, pagination:rule, title:publisher + " " + (publisher==="AWS" ? service + " · " : "") + subject,
    pattern:"Checkpointed pagination", keywords:[service,name,items,inputToken,outputToken,fields,pageSize,"sync pagination cursor collection import"].join(" "),
    summary:"Stage " + items + " one page at a time. " + constraint + " Carry " + outputToken + " into " + inputToken + " only after commit.",
    owner:"The ingestion coordinator owns the run key, token registry, page budget and checkpoint. " + publisher + " owns " + name + " and the meaning of the response.",
    identity:"Bind one generation to tenant, account, region, " + name + ", schema revision and immutable filters. " + constraint +
      " Deduplicate per generation, page number and input cursor with an immutable receipt for the response bytes. Intern tokens to stable, protected run-local handles.",
    invariant:"A fetch may use only a committed cursor from this run. Require a matching storage receipt before any advance. An empty collection can have a continuation. A sealed traversal alone cannot prove a point-in-time snapshot.",
    recovery:"After a crash reload the saved phase and original generation. Reconcile an uncertain stage by its exact receipt. Resume a committed token with the identical filter and fresh authorisation. Abandon expired generations. Never delete unseen records based only on a listing.",
    source:{publisher,title:service + (publisher==="AWS" ? " · Smithy pagination" : " · Discovery list method"),url:rule.publication,
      section:operation + (publisher==="AWS" ? " · smithy.api#paginated" : " · request parameters and response properties"),
      rule:"The " + name + " model declares " + items + " as the collection, " + outputToken + " as the continuation response and " + inputToken + " as the next request field." +
        (fields ? " Required input fields include " + fields + "." : "") + (pageSize ? " The page size field is " + pageSize + "." : ""),
      boundary:"The publication supplies wire fields. Receipt fencing, cycle detection, generation isolation and limits are local policy. Verify that the response projection includes the list, cursor and partial indicators. Normalise a confirmed end to an empty continuation name and zero handle. Reject unknown terminal semantics."},
    reference: example("PageRule","Shared traversal reducer over this exact field binding. Synthetic tests cover request scope, continuation mapping, receipt order, stale replies, expiry and cycle detection. The adapter owns transport, durable staging and source consistency.",
      "packages/patterns/page.blood","packages/patterns/tests/unit/page_tests.blood","PageRule"),
    ...chart("Initial",["Complete","Held","Rebuild"],transitions,paths),
  };
});
