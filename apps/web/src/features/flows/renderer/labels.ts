import type { SymbolName } from "../../../components/canvas/plates.ts";
import type { ChartKind } from "../timeline.ts";

export type Label = [string, string, SymbolName];

// The same unknown-outcome protocol has different consequences in each workflow.
export const checks: Record<ChartKind, [Label, Label]> = {
  stock: [
    ["Backorder", "Wait for delivery", "page"],
    ["Restocked", "Check receipt", "stock"],
  ],
  enrichment: [
    ["AI offline", "Nothing sent", "fault"],
    ["Restore state", "Approval + timer", "layers"],
  ],
  supply: [
    ["Reply lost", "Worker crashed", "fault"],
    ["Stock check", "Look up order", "scan"],
  ],
  trade: [
    ["Debit posted", "Reply missing", "fault"],
    ["Ledger check", "Match debit key", "scan"],
  ],
  shop: [
    ["No receipt", "Parcel collected", "fault"],
    ["Carrier scan", "Find tracking ID", "scan"],
  ],
  document: [
    ["Write stopped", "Entry unconfirmed", "fault"],
    ["Index lookup", "Check for entry", "scan"],
  ],
  batch: [
    ["Job 2 stopped", "", "fault"],
    ["Check job 2", "", "scan"],
  ],
};

export const families: Record<ChartKind, [Label, Label, Label, Label, string]> = {
  stock: [
    ["Web order", "W-1042 · 2 filters", "inbox"],
    ["ERP stock", "2 available?", "layers"],
    ["Reserving", "Allocate 2 filters", "pair"],
    ["Fulfilment", "Send pick request", "truck"],
    "Sent",
  ],
  enrichment: [
    ["Case C-218", "Source document", "page"],
    ["Extraction", "Identify company", "scan"],
    ["Human", "review", "page"],
    ["Approval", "Save correction", "copy"],
    "Indexed",
  ],
  supply: [
    ["Parts order", "Three parts", "inbox"],
    ["Reserving", "Reserve stock", "parts"],
    ["Authorising", "Check payment", "card"],
    ["Shipping", "Dispatch order", "truck"],
    "Dispatched",
  ],
  trade: [
    ["Matching", "Check tickets", "swap"],
    ["Debiting", "Debit buyer", "minus"],
    ["Crediting", "Stage credit", "plus"],
    ["Settling", "Release funds", "bank"],
    "Settled",
  ],
  shop: [
    ["ERP intake", "Check order key", "inbox"],
    ["Reserving", "Reserve stock", "pair"],
    ["Authorising", "Check payment", "card"],
    ["Shipping", "Send parcel", "truck"],
    "Tracked",
  ],
  document: [
    ["First read", "Scan document", "page"],
    ["Second read", "Check text again", "copy"],
    ["Review", "Human decision", "page"],
    ["Indexing", "Write index", "layers"],
    "Indexed",
  ],
  batch: [
    ["Ingesting", "Create batch", "inbox"],
    ["Fan out", "Start four jobs", "swap"],
    ["Barrier", "Await children", "layers"],
    ["Merge results", "Join results", "copy"],
    "Complete",
  ],
};
