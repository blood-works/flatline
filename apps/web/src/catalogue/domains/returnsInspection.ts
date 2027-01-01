import { chart, example } from "../protocols.ts";
import type { Workflow } from "../types.ts";

const file = "apps/demo/tests/domains/returns_inspection_tests.blood";

export const returnsInspection: Workflow = {
  id: "retail.returns-inspection", title: "Returns inspection",
  industry: "Retail", pattern: "Quarantined parcel inspection",
  summary: "Check a recovered parcel against its original order lines and resale condition. Report the result to the refund coordinator while stock stays quarantined.",
  keywords: "returns authorisation RMA depot warehouse SKU serial quantity inspection damaged goods refund quarantine restock reversal",
  owner: "The warehouse examiner owns the inspection record. The depot reversal coordinator requests inspection after reimbursement and alone can request restoration of the original allocation.",
  identity: "Bind the return authorisation to order revision, allocation, depot receipt and parcel serial. Compare every SKU, item serial and quantity against the sealed order manifest. Authenticate examiner and custody evidence for this case.",
  invariant: "Issue one Inspected verdict for the scanned parcel. Only complete matching lines, the exact unit count and a passing condition check authorise a separate restoration. Inspection never changes stock or reverses a refund.",
  recovery: "Persist the report, verdict and outgoing signal together. Deduplicate identical reports. Reject conflicting revisions and refer them for investigation. Keep custody locked until confirmed restoration or manual disposition. Reconcile uncertain ledger effects separately.",
  reference: example("ReturnsInspection", "The test uses a token for verified equality of all order lines and a separate unit count. The adapter validates the manifest, examiner and continuing custody, then maps Inspected(parcel, fit) to the depot coordinator.", file, file, "ReturnsInspection"),
  ...chart("Quarantined", ["Passed", "Failed"], [
    ["Quarantined", "Invalid", "Premature report, wrong parcel, invalid order or missing custody proof", "Quarantined", "Reject without an inspection verdict."],
    ["Quarantined", "Scan", "Matching serial in quarantine with a valid order manifest", "Examining", "Pin the expected lines and quantity."],
    ["Examining", "Rescan", "Same verified parcel scanned again", "Examining", "Keep the current examination."],
    ["Examining", "Unverified", "Report names a different parcel or lacks a complete line comparison", "Examining", "Reject and retain quarantine."],
    ["Examining", "Fit", "All lines and units match and condition passes", "Passed", "Send Inspected for this parcel with a passing verdict."],
    ["Examining", "Mismatch", "Completed report for this parcel shows different lines or quantity", "Failed", "Send a failed verdict and retain quarantine."],
    ["Examining", "Damaged", "Matching lines and units but failed condition check", "Failed", "Report failure without releasing the goods."],
  ], [
    ["Verified parcel", "Invalid Scan Rescan Fit", "Passed", "Send one pass and leave stock restoration to the coordinator."],
    ["Substituted item", "Scan Unverified Mismatch", "Failed", "Reject the unrelated report and fail the confirmed substitution."],
    ["Damaged packaging", "Scan Damaged", "Failed", "Keep the goods isolated and preserve the refund."],
  ]),
};
