// Shared by the animated examples and their Markdown edition. Keep the full
// catalogue and Blood source extracts out of the interactive browser bundle.
export const paymentBrief = "/catalogue/v1/payments.account-transfer.brief.json?scenario=Two%20crash%20points";

export const flowLinks = {
  stock: { id: "retail.backorder-allocation", guide: "/docs/cookbook#retail.backorder-allocation", label: "Test older demand first" },
  enrichment: { id: "documents.approval-revision", guide: "/docs/ai-review#approval", label: "Preserve an approval" },
  supply: { id: "retail.checkout-stock-hold", guide: "/docs/durable-workflows#identity", label: "Choose the request key" },
  trade: { id: "payments.account-transfer", guide: "/docs/payment-recovery#decision", label: "Verify a payment" },
  shop: { id: "retail.parcel-dispatch", guide: "/docs/catalogue#custody", label: "Trace a missing scan" },
  document: { id: "documents.review-and-index", guide: "/docs/ai-review#pipeline", label: "Test the review pipeline" },
  batch: { id: "data.partitioned-import", guide: "/docs/cookbook#parallel", label: "Check both report revisions" },
};
