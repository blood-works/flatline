import { chart, example } from "../protocols.ts";
import type { Authority, Workflow } from "../types.ts";

const mes = "Manufacturing";
const erp = "ERP";
function reference(symbol: string, scope: string, industry = mes) {
  const file = industry === mes ? "apps/demo/tests/domains/factory_mes_tests.blood" : "apps/demo/tests/domains/factory_erp_tests.blood";
  return example(symbol, scope, file, file, symbol);
}
function opc(section: string, rule: string, boundary: string): Authority {
  return {
    publisher: "OPC Foundation", title: "OPC 40001-3 · OPC UA for Machinery · Job Management",
    url: "https://reference.opcfoundation.org/specs/OPC-40001-3/full", section, rule, boundary,
  };
}
function central(section: string, rule: string, boundary: string): Authority {
  return {
    publisher: "Microsoft", title: "Dynamics 365 Business Central · Count and adjust inventory",
    url: "https://learn.microsoft.com/en-au/dynamics365/business-central/inventory-how-count-inventory-with-documents",
    section, rule, boundary,
  };
}

export const factoryMachines: Workflow[] = [
  {
    id: "manufacturing.run-tally", title: "Finite production run coverage", industry: mes,
    pattern: "Monotone run counters", keywords: "OPC UA machinery job RunsPlanned RunsStarted RunsCompleted MES continuous",
    summary: "Check a finite run plan against cumulative starts and completions. A zero plan requires separate handling.",
    owner: "The machinery interface supplies counters. The MES observer tracks a frozen job plan.",
    identity: "Pin the plant, machine instance, job execution and plan revision. Deduplicate by observation sequence.",
    invariant: "Completed runs cannot exceed starts. Require both counters to reach the finite plan before reporting coverage.",
    recovery: "Reject a regressing or repeated sample. Read a coherent snapshot after gaps. Isolate resets as a possible new execution.",
    source: opc("7.2 · RunsPlanned, RunsStarted and RunsCompleted", "Zero denotes an unknown planned run count. Successful finite processing should bring both counters to the plan.", "This observer excludes overproduction and routes continuous work elsewhere. It never controls equipment."),
    reference: reference("RunTally", "Synthetic cumulative counters from one execution. The adapter validates the source UInt32 fields and observation order."),
    ...chart("Open", ["Complete", "Continuous"], [
      ["Open","Plan","Positive finite plan","Watching","Initialise both counters at zero."],
      ["Open","UnknownPlan","RunsPlanned is zero","Continuous","Route to separate reporting."],
      ["Watching","Sample","Monotone advance with completed at most started, started at most planned and completed below plan","Watching","Save progress without claiming success."],
      ["Watching","Covered","Both counters equal the plan","Complete","Report covered runs."],
    ], [
      ["Incremental coverage","Plan Sample Covered","Complete","Report completion once after a partial snapshot."],
      ["First snapshot complete","Plan Covered","Complete","Accept a jump to the known total."],
      ["Continuous order","UnknownPlan","Continuous","Do not infer completion from zero."],
    ]),
  },
  {
    id: "manufacturing.job-verdict", title: "Machinery job result classification", industry: mes,
    pattern: "Execution verdict", keywords: "OPC UA JobResult MES Unknown Successful Unsuccessful",
    summary: "Interpret the reported job result without promoting a still-unknown execution to success or failure.",
    owner: "The job response consumer records the machine's high-level execution verdict.",
    identity: "Correlate the response to the job order and execution incarnation on the reporting machine.",
    invariant: "Only result code 1 reports successful execution. The verdict says nothing about good output quantity.",
    recovery: "Wait for a fresh observation on unknown. Reject undefined codes and refer contradictory final reports to the job owner.",
    source: opc("9.2 · Table 8, JobResult Items", "JobResult distinguishes unknown (0), successful (1) and unsuccessful (2).", "Freezing the first final verdict per execution is local journal policy."),
    reference: reference("JobVerdict", "Tests the numeric result mapping and rejects unknown enumeration extensions."),
    ...chart("Pending", ["Succeeded", "Failed"], [
      ["Pending","Unknown","Result 0","Pending","Retain the open case."],
      ["Pending","Successful","Result 1","Succeeded","Report execution success."],
      ["Pending","Unsuccessful","Result 2","Failed","Flag the job."],
    ], [
      ["Unresolved","Unknown","Pending","Do not fabricate a verdict."],
      ["Later success","Unknown Successful","Succeeded","Accept only the final success."],
      ["Failed execution","Unsuccessful","Failed","Withhold completion evidence."],
    ]),
  },
  {
    id: "manufacturing.output-binding", title: "Cross-check output material and lot identity", industry: mes,
    pattern: "Material identity agreement", keywords: "OPC UA ISA95 material definition Identification LotNumber ItemNumber genealogy",
    summary: "Check the material definition and lot against the identification carried with the job output.",
    owner: "The MES genealogy service compares independently decoded output identifiers.",
    identity: "Scope identifiers to the plant namespace, execution and output position. Preserve exact string equality when mapping IDs to tokens.",
    invariant: "Require both the definition and lot to match their counterparts. A shared lot number alone cannot identify an item.",
    recovery: "Quarantine a disagreement with both originals. Obtain corrected evidence under a fresh revision without overwriting history.",
    source: opc("7.6 · Material, Identification and Table 3", "When supplied together, ItemNumber corresponds to MaterialDefinitionID and LotNumber to MaterialLotID. Both pairs must agree.", "Local policy requires both pairs. The adapter also checks required quantity and engineering units."),
    reference: reference("OutputBinding", "Uses positive surrogate IDs for one output with both identifiers present. Missing identification remains unresolved."),
    ...chart("Open", ["Linked","Conflict"], [
      ["Open","Material","Positive item and lot tokens","Bound","Pin the material pair."],
      ["Bound","Agree","Item and lot both match","Linked","Link the lot to the output."],
      ["Bound","Disagree","Either identifier differs","Conflict","Report conflicting identities."],
    ], [
      ["Pending identity","Material","Bound","Make no link on material alone."],
      ["Confirmed lot","Material Agree","Linked","Emit the matched lot."],
      ["Reused lot number","Material Disagree","Conflict","A wrong item blocks the link."],
    ]),
  },
  {
    id: "manufacturing.yield-balance", title: "Separate good output from unresolved units", industry: mes,
    pattern: "Reported yield balance", keywords: "OPC UA ProducedQuantity GoodQuantity rework scrap quality H87",
    summary: "Compare produced and good pieces in one job response. Preserve the remainder without inferring its disposition.",
    owner: "The quality reporting service owns the comparison for a single output item.",
    identity: "Pin execution, output lot, observation revision and common piece unit to both quantities.",
    invariant: "Good pieces cannot exceed produced pieces. The difference alone cannot distinguish scrap from rework.",
    recovery: "Reject impossible totals. Retain each original report and attach later quality findings as new evidence.",
    source: opc("7.2 · ProducedQuantity and GoodQuantity", "Production totals include good, scrap and rework quantities. Later quality evidence need not retrospectively alter the server record.", "The example restricts both fields to whole pieces and positive output. Equality is a reporting checkpoint only."),
    reference: reference("YieldBalance", "Tests subtraction after bounds checks. No quality certification, release or equipment actuation."),
    ...chart("Open", ["Balanced","Residual"], [
      ["Open","Produced","Positive whole pieces","Measured","Pin the produced total."],
      ["Measured","AllGood","Good equals produced","Balanced","Report all pieces accounted for as good."],
      ["Measured","Remainder","Good below produced","Residual","Report produced minus good."],
    ], [
      ["Awaiting grade","Produced","Measured","Do not count missing evidence as zero."],
      ["Complete yield","Produced AllGood","Balanced","Record the reported total only."],
      ["Unclassified pieces","Produced Remainder","Residual","Keep two pieces unresolved when six of eight are good."],
    ]),
  },
  {
    id: "erp.count-sheet", title: "Physical inventory recording completion", industry: erp,
    pattern: "Explicit count confirmation", keywords: "Dynamics 365 Business Central physical inventory recording recorded zero blind count",
    summary: "Keep an unentered quantity distinct from an explicit zero and require the recording line to be marked before finishing.",
    owner: "The assigned stock counter owns the recording until it is finished.",
    identity: "Bind company, inventory order, recording number, line ID, counter and edit revision.",
    invariant: "Transfer a quantity only from a finished recording with an explicit value and Recorded flag.",
    recovery: "Restore the latest saved entry after interruption. Reject late edits on this finished revision and investigate conflicting count sheets.",
    source: central("To finish a physical inventory recording · steps 2–5", "Enter counted quantities and mark every line Recorded before finishing the recording.", "A single untracked line with whole units. An explicit entry is required locally even for zero."),
    reference: reference("CountSheet", "Tests saved edits and finish eligibility for a one-line inventory recording.",erp),
    ...chart("Open", ["Finished"], [
      ["Open","Enter","Nonnegative whole quantity supplied","Entered","Save the observed quantity."],
      ["Entered","Enter","Corrected quantity before finish","Entered","Replace the recorded value."],
      ["Entered","Finish","Recorded box selected","Finished","Transfer the saved value."],
    ], [
      ["Saved only","Enter","Entered","No transfer yet."],
      ["Empty bin","Enter Finish","Finished","Transfer an explicit zero."],
      ["Corrected count","Enter Enter Finish","Finished","Use the correction once without summing the edits."],
    ]),
  },
  {
    id: "erp.count-destination", title: "Resolve the inventory order line", industry: erp,
    pattern: "Exact recording destination", keywords: "Business Central item variant location bin count recording without order duplicates",
    summary: "Distinguish an exact inventory line match, an allowed unplanned line and an unresolved destination.",
    owner: "The inventory order service owns destination matching under the current order revision.",
    identity: "Within the order compare item number, variant, location and bin together. Pin the recording line and the allow-without-order setting.",
    invariant: "Attach only to one exact match. Never create an unplanned destination when an existing match is ambiguous.",
    recovery: "On duplicate order lines hold the transfer for resolution and rematch against the corrected revision. Deduplicate any new line by recording identity.",
    source: central("To finish a physical inventory recording · line matching, and To find duplicate physical inventory order lines", "Matching compares four item and storage fields. Missing matches require permission to add a line marked Recorded Without Order.", "Duplicate matches are blocked locally pending resolution. This models the routing decision inside finish."),
    reference: reference("CountDestination", "The adapter computes exact matches and commits the selected route atomically with recording finish.",erp),
    ...chart("Pending", ["Existing","Added","Blocked"], [
      ["Pending","Exact","Exactly one order line matches","Existing","Attach the recording."],
      ["Pending","Allowed","No match and unplanned entries permitted","Added","Create a flagged order line."],
      ["Pending","Forbidden","No match and permission absent","Blocked","Reject the transfer."],
      ["Pending","Duplicate","More than one matching order line","Blocked","Request duplicate resolution."],
    ], [
      ["Known stock","Exact","Existing","Preserve the existing line."],
      ["Discovery allowed","Allowed","Added","Flag the new line as unplanned."],
      ["Unknown bin","Forbidden","Blocked","Do not add a line."],
      ["Ambiguous item","Duplicate","Blocked","Do not choose a destination arbitrarily."],
    ]),
  },
  {
    id: "erp.count-variance", title: "Classify a base quantity variance", industry: erp,
    pattern: "Directional stock difference", keywords: "Business Central counted expected negative positive discrepancy shortage overage",
    summary: "Compare the recorded quantity to the expected balance and populate the correct side of the difference.",
    owner: "The physical inventory order owns the expected and recorded base quantities.",
    identity: "Use a frozen company, location, bin, item, variant, unit and inventory snapshot revision.",
    invariant: "At most one side can be positive. Expected plus the gain minus the loss equals the recorded count.",
    recovery: "Recompute from the same frozen quantities after restart. If movements invalidate the baseline, hold the variance for a new count.",
    source: central("To complete a physical inventory order · Qty. Recorded and differences", "The recorded count is compared with expected stock and the difference is represented as positive or negative base quantity.", "One untracked item with nonnegative whole base units. No ledger posting occurs here."),
    reference: reference("CountVariance", "Checks both subtraction directions and equality without signed conversion.",erp),
    ...chart("Open", ["Gain","Loss","Equal"], [
      ["Open","Baseline","Expected stock calculated","Expected","Retain the base quantity."],
      ["Expected","Above","Recorded exceeds expected","Gain","Report surplus magnitude."],
      ["Expected","Below","Recorded below expected","Loss","Report shortage magnitude."],
      ["Expected","Same","Quantities equal","Equal","Report zero difference."],
    ], [
      ["Surplus","Baseline Above","Gain","Thirteen against ten gives three positive."],
      ["Shortage","Baseline Below","Loss","Zero against ten gives ten negative."],
      ["Agreement","Baseline Same","Equal","No adjustment magnitude."],
    ]),
  },
  {
    id: "erp.inventory-order", title: "Finish and archive an inventory order", industry: erp,
    pattern: "Inventory document closure", keywords: "Dynamics Business Central physical inventory order finish post reopen posted receipt",
    summary: "Check complete recording coverage and calculated expectations before finish. Track a reopened order separately from a posted document.",
    owner: "The ERP document service owns order status and the posted document archive.",
    identity: "Pin company, physical inventory order number and revision. Associate a distinct posted document identity with the original order.",
    invariant: "Never treat finish as posting. Reopening invalidates the sealed revision and requires a new eligibility check.",
    recovery: "After a lost receipt inspect the posted order archive and audit trail by original identity. Disappearance of the open document alone proves nothing.",
    source: central("To post a physical inventory order and To view posted physical inventory orders", "Finish requires finished recordings, recording coverage on all lines and calculated expectations. Reopening permits changes. After posting a posted document replaces the open order.", "Each reducer covers one revision. The adapter proves all flags, line coverage and posted document identity."),
    reference: reference("InventoryOrder", "Tests three eligibility predicates and distinguishes posting evidence from reopening.",erp),
    ...chart("Open", ["Reopened","Posted"], [
      ["Open","Finish","Positive order ID, all recordings finished, every line covered and marked, expectations calculated","Finished","Seal the order revision."],
      ["Finished","Reopen","Authorised change","Reopened","Invalidate this seal."],
      ["Finished","Posted","Matching original order and positive posted document ID","Posted","Retain the posted identity."],
    ], [
      ["Ready for posting","Finish","Finished","No archive receipt yet."],
      ["Edit requested","Finish Reopen","Reopened","Discard eligibility for this revision."],
      ["Document found","Finish Posted","Posted","Link the separate posted document."],
    ]),
  },
];

export const factoryStack: Workflow[] = [
  {
    id: "manufacturing.run-review", title: "Confirm a finite job execution", industry: mes,
    pattern: "Counter and verdict correlation", keywords: "MES OPC UA run coverage failed execution result",
    summary: "Combine completed run coverage with the reported job verdict. Surface a failed execution even if the counters stop short.",
    owner: "The MES execution journal coordinates observations from one job response stream.",
    identity: "Pin job execution ID, machine namespace, plan revision and finite run count. Deduplicate each observation by source sequence.",
    invariant: "Coverage alone cannot finish the case. An unsuccessful job can stop review before the planned run count is reached.",
    recovery: "Defer early success until coverage and recheck against the latest coherent response. Investigate missing counter history without issuing machine commands.",
    composition: {
      level: "Workflow",
      components: [
        {id:"manufacturing.run-tally",role:"Observe run coverage",contract:"Track the finite plan. Enrich Covered with the executing job ID. Keep partial progress internal."},
        {id:"manufacturing.job-verdict",role:"Interpret execution outcome",contract:"Route Flag immediately to Failure. After coverage read the correlated verdict and map Accept to Success and AwaitEvidence to Unknown."},
      ],
      storage: "Persist the latest source sequence and coverage receipt with the case version. Commit Finished and its outbox notice together.",
      failure: "Keep incomplete executions visible to operations. A failed verdict blocks the quality handoff regardless of completed runs.",
    },
    reference: reference("RunReview","Local policy for a finite job. The adapter checks ordered observations and binds every verdict to the same execution."),
    ...chart("Open", ["Confirmed","Held"], [
      ["Open","Begin","Positive execution ID and finite plan","Counting","Observe execution reports."],
      ["Counting","Covered","Same execution and exact planned total","Deciding","Read the job result."],
      ["Counting","Failure","Matching unsuccessful execution","Held","Report early failure."],
      ["Deciding","Unknown","Current job has no verdict","Deciding","Wait for new evidence."],
      ["Deciding","Success","Matching positive verdict","Confirmed","Send Finished for this job."],
      ["Deciding","Failure","Matching unsuccessful result","Held","Flag the completed run set."],
    ], [
      ["Late verdict","Begin Covered Unknown Success","Confirmed","Wait for both observations."],
      ["Partial failure","Begin Failure","Held","Avoid waiting forever for remaining runs."],
      ["Runs without success","Begin Covered Failure","Held","Suppress Finished despite full counters."],
    ]),
  },
  {
    id: "manufacturing.lot-review", title: "Attribute reported yield to an output lot", industry: mes,
    pattern: "Lot-scoped quality evidence", keywords: "MES material genealogy good quantity yield shortfall",
    summary: "Bind the output material before attributing a good quantity. Route inconsistent genealogy and unexplained units to review.",
    owner: "The MES lot journal owns attribution of the observed output.",
    identity: "Scope each review to one job response revision, output position, identified lot and positive piece total.",
    invariant: "Record a fully accounted lot only when its identity matches and its good quantity equals the pinned produced quantity.",
    recovery: "Reload the binding and original totals after interruption. Review later quality corrections in a linked revision without mutating the original report.",
    composition: {
      level: "Workflow",
      components: [
        {id:"manufacturing.output-binding",role:"Resolve output identity",contract:"Use Link only for the planned lot. Route an identity dispute to Conflict before assessing quantities."},
        {id:"manufacturing.yield-balance",role:"Compare output and grade",contract:"For the linked lot pass AllGood as Balanced and Unclassified as Residual. Reject impossible totals at ingestion."},
      ],
      storage: "Save the material receipt, quantity snapshot and case revision. Emit one Record or incident under the lot review key.",
      failure: "Quarantine disputed evidence. A residual creates a review case without assigning scrap, release or rework.",
    },
    reference: reference("LotReview","Local one-lot policy over already normalised quantities and identity receipts. No product disposition."),
    ...chart("Open", ["Clear","Held"], [
      ["Open","Begin","Positive lot and total","Binding","Request identification."],
      ["Binding","Linked","Matched lot ID","Assessing","Compare the frozen total."],
      ["Binding","Conflict","Identity disagreement","Held","Escalate the lot."],
      ["Assessing","Balanced","Matching lot and full good quantity","Clear","Report lot and total."],
      ["Assessing","Residual","Same lot with a positive remainder at most the total","Held","Request quantity review."],
    ], [
      ["Complete lot","Begin Linked Balanced","Clear","Publish one observation."],
      ["Wrong material","Begin Conflict","Held","Do not attach the grade."],
      ["Yield exception","Begin Linked Residual","Held","Keep the remainder unclassified."],
    ]),
  },
  {
    id: "manufacturing.job-evidence", title: "Production job evidence archive", industry: mes,
    pattern: "Read-only manufacturing execution system", keywords: "MES OPC UA shop floor production order machine reporting run genealogy quality",
    summary: "Join a finite execution to one output lot. Archive the observed job and yield together while keeping production control outside the system.",
    owner: "The manufacturing evidence service coordinates the run journal and the lot journal.",
    identity: "Bind plant, machinery instance, job execution, immutable plan, output lot and evidence revision. Deduplicate each child notice within its role.",
    invariant: "Archive only a successful covered job with a matching fully accounted output. Never derive piece count from run count.",
    recovery: "Resume at the pending journal using its receipt ID. Preserve unresolved observations and reconcile source gaps with the reporting owner. Later corrections append to history.",
    composition: {
      level: "System",
      components: [
        {id:"manufacturing.run-review",role:"Execution journal",contract:"Survey carries job and run plan. Enrich Finished with the separate ProducedQuantity from the same final snapshot. Forward execution incidents immediately."},
        {id:"manufacturing.lot-review",role:"Quality journal",contract:"CheckLot carries the expected lot and piece total. Bind Record or Incident to the current job execution before accepting the response."},
      ],
      storage: "Each journal commits receipts and outbox notices with its own expected revision. The archive stores source references and both child decisions under one unique execution revision.",
      failure: "A failed or inconsistent report creates an investigation. No branch operates equipment, certifies product quality or posts inventory.",
    },
    reference: reference("JobEvidence","Local single-output architecture. The integration test drives all six reducers with synthetic observations. No OPC connection or persistence adapter."),
    ...chart("Open", ["Archived","Held"], [
      ["Open","Watch","Positive job, lot and planned runs","Running","Start the run review."],
      ["Running","Finished","Same job with separately reported positive output","Checking","Start the lot review."],
      ["Running","RunIncident","Current job failed","Held","Open execution investigation."],
      ["Checking","Recorded","Job, lot and quantity all match","Archived","Store the evidence bundle."],
      ["Checking","LotIncident","Matching job and lot","Held","Escalate the evidence gap."],
    ], [
      ["Three runs and eight pieces","Watch Finished Recorded","Archived","Archive eight pieces without equating them to runs."],
      ["Failed execution","Watch RunIncident","Held","No lot review."],
      ["Grade exception","Watch Finished LotIncident","Held","Retain execution evidence without final archive."],
    ]),
  },
  {
    id: "erp.count-intake", title: "Route a physical count to a planned line", industry: erp,
    pattern: "Recording intake and destination check", keywords: "ERP Business Central recording count sheet unplanned inventory",
    summary: "Retain a confirmed count, including zero, while checking whether it belongs to the planned inventory order line.",
    owner: "The recording coordinator owns the pending transfer inside the physical inventory finish operation.",
    identity: "Pin the recording revision, planned line token and complete item, variant, location and bin key.",
    invariant: "Only an exact existing destination can enter automatic settlement. An allowed discovery still requires local review.",
    recovery: "Revalidate the destination under the order revision before committing. On a blocked route retain the draft and cancel the attempted transfer.",
    composition: {
      level: "Workflow",
      components: [
        {id:"erp.count-sheet",role:"Collect the physical observation",contract:"Transfer carries an explicit count after the Recorded check. Treat it as provisional until destination resolution succeeds."},
        {id:"erp.count-destination",role:"Match the recording",contract:"Map Attach to Existing, MarkUnplanned to Unplanned and Dispute to Blocked. Correlate each with the intake token."},
      ],
      storage: "Keep draft edits separately. Commit the finished recording, destination and notice atomically on a valid route. Journal a rejected attempt separately.",
      failure: "Hold flagged discoveries outside the planned adjustment. Never distribute one quantity over duplicate order lines.",
    },
    reference: reference("CountIntake","Local automation for a single planned inventory line. ERP transaction boundaries and matching are adapter responsibilities.",erp),
    ...chart("Open", ["Linked","Held"], [
      ["Open","Transfer","Positive intake token and saved quantity","Matching","Resolve the destination."],
      ["Matching","Existing","Same token and exact planned line","Linked","Send the original count."],
      ["Matching","Unplanned","Same token but a flagged new line","Held","Request scope review."],
      ["Matching","Blocked","Same token and unresolved destination","Held","Escalate failed transfer."],
    ], [
      ["Explicit zero","Transfer Existing","Linked","Preserve zero as recorded."],
      ["Discovery","Transfer Unplanned","Held","Withhold automatic settlement."],
      ["Duplicate bin line","Transfer Blocked","Held","Keep the original draft."],
    ]),
  },
  {
    id: "erp.count-settlement", title: "Verify an inventory variance before posting", industry: erp,
    pattern: "Variance verification and posting reconciliation", keywords: "Business Central gain loss post adjustment ledger unknown outcome",
    summary: "Check both difference columns, require a current finish seal and resolve any lost posting receipt from the posted archive.",
    owner: "The ERP posting coordinator owns one approved adjustment intent.",
    identity: "Use company, order revision, expected balance snapshot, recorded quantity and one stable posting key. Bind posted document ID separately.",
    invariant: "A matching variance and sealed order are both required before posting. An uncertain attempt can close only on verified evidence.",
    recovery: "On timeout inspect the posted order and original attempt under reconciliation ownership. Leave unresolved attempts parked. A reopened revision needs fresh review.",
    composition: {
      level: "Workflow",
      components: [
        {id:"erp.count-variance",role:"Check discrepancy direction",contract:"Map Positive to the gain column, Negative to the loss column and Zero to two zeroes. Verify both magnitudes against the frozen inputs."},
        {id:"erp.inventory-order",role:"Check document status",contract:"Require a current Seal before dispatch. Invalidate cancels a pending seal. Archive identifies the posted receipt for direct or reconciled completion."},
      ],
      storage: "Commit both columns and the order seal with the posting intent. Recheck revision and posting authority at dispatch. Persist attempt and receipt before Complete.",
      failure: "Hold conflicting snapshots. After possible transmission suppress further posts, including on a concurrent reopening, until explicit reconciliation.",
    },
    reference: reference("CountSettlement","Tests local column validation, seal invalidation before dispatch and explicit recovery of a posted order. No live ERP writes.",erp),
    ...chart("Open", ["Closed","Held"], [
      ["Open","Prepare","Positive order and frozen quantities","Comparing","Calculate both columns."],
      ["Comparing","Variance","Gain and loss match the exact difference","Finishing","Request finish checks."],
      ["Finishing","Sealed","Same order and current seal","Posting","Issue the posting intent."],
      ["Finishing","Reopened","Order reopened before seal acceptance","Held","Invalidate this case."],
      ["Posting","Receipt","Same order and positive posted document","Closed","Publish completion."],
      ["Posting","Lost","Posting outcome uncertain","Unknown","Request investigation only."],
      ["Unknown","Verified","Verified original posting and matching document","Closed","Adopt the existing receipt."],
    ], [
      ["Posted surplus","Prepare Variance Sealed Receipt","Closed","Use one posted document."],
      ["Reopened order","Prepare Variance Reopened","Held","Do not post the old revision."],
      ["Lost shortage receipt","Prepare Variance Sealed Lost Verified","Closed","Recover the existing posting without retry."],
    ]),
  },
  {
    id: "erp.stock-audit", title: "Physical inventory reconciliation system", industry: erp,
    pattern: "Recording to posted document", keywords: "ERP Microsoft Dynamics 365 Business Central warehouse physical count stock audit adjustment",
    summary: "Follow one planned stock line from a physical count through variance verification to an attributable posted ERP document.",
    owner: "Inventory control owns the count case. The ERP posting service retains exclusive authority over stock changes.",
    identity: "Pin company, order revision, planned line, inventory snapshot and base unit. Use separate child IDs for intake and settlement.",
    invariant: "The observed quantity must remain distinct from the expected balance. Only a matched posted receipt closes the audit automatically.",
    recovery: "Recover from the child journal by order revision. Keep a silent posting child pending. Require a fresh case on a changed baseline and reconcile prior effects first.",
    composition: {
      level: "System",
      components: [
        {id:"erp.count-intake",role:"Warehouse recording",contract:"Request identifies the planned line. Count returns its observed quantity. Route an intake investigation to Issue."},
        {id:"erp.count-settlement",role:"ERP posting",contract:"Prepare binds the original expected quantity and the physical count. Only Complete supplies the posted identity. A revoked seal maps to Invalidated, while unknown posting stays open."},
      ],
      storage: "Save the immutable baseline, child command and consumed notice atomically under the parent revision. Enforce one archive link per order revision and reject changed duplicates.",
      failure: "Keep disputed matches and revoked seals out of automatic posting. Never use a missing open order as evidence of posting or permission to repeat it.",
    },
    reference: reference("StockAudit","Local single-line architecture with synthetic Business Central observations. Integration covers the shortage and lost reply path. No financial valuation or live posting.",erp),
    ...chart("Open", ["Archived","Held"], [
      ["Open","Plan","Positive order and line with expected stock","Counting","Request the count."],
      ["Counting","Count","Current planned line","Settling","Send expected and actual quantities separately."],
      ["Counting","Issue","Matching line has a routing exception","Held","Escalate count intake."],
      ["Settling","Complete","Matching order with positive posted document","Archived","Archive the posting link."],
      ["Settling","Invalidated","Matching revision invalidated","Held","Stop and request review."],
    ], [
      ["Recovered posting","Plan Count Complete","Archived","Archive seven against ten with the recovered receipt."],
      ["Unplanned stock","Plan Issue","Held","Do not start settlement."],
      ["Invalidated seal","Plan Count Invalidated","Held","Do not silently resume the order."],
    ]),
  },
];
