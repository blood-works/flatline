import { accountingMachines, accountingStack } from "./accountingStack.ts";
import { airwallexBatchMachines, airwallexBatchStack } from "./airwallexBatchStack.ts";
import { bankSyncMachines, bankSyncStack } from "./bankSyncStack.ts";
import { batchBridgeMachines, batchBridgeStack } from "./batchBridgeStack.ts";
import { businessCentralMachines, businessCentralStack } from "./businessCentralStack.ts";
import { clearingMachines, clearingStack } from "./clearingStack.ts";
import { correspondentMachines, correspondentStack } from "./correspondentStack.ts";
import { fedwireMachines, fedwireStack } from "./fedwireStack.ts";
import { fedwireReturnMachines, fedwireReturnStack } from "./fedwireReturnStack.ts";
import { interbankCloseStack } from "./interbankCloseStack.ts";
import { statementControlMachines, statementControlStack } from "./statementControlStack.ts";
import { tigerCorrectionMachines, tigerCorrectionStack } from "./tigerCorrectionStack.ts";
import { tigerJournalMachines, tigerJournalStack } from "./tigerJournalStack.ts";
import { fxMachines, fxStack } from "./fxStack.ts";
import { fxSettlementMachines, fxSettlementStack } from "./fxSettlementStack.ts";
import { receiptMachines, receiptStack } from "./receiptStack.ts";
import { supplierMachines, supplierStack } from "./supplierStack.ts";
import { tigerFxMachines, tigerFxStack } from "./tigerFxStack.ts";
import { tigerHoldMachines, tigerHoldStack } from "./tigerHoldStack.ts";
import { tigerRecoveryMachines, tigerRecoveryStack } from "./tigerRecoveryStack.ts";
import { tigerSweepMachines, tigerSweepStack } from "./tigerSweepStack.ts";
import { wiseMachines, wiseStack } from "./wiseStack.ts";
import { xeroBatchMachines, xeroBatchStack } from "./xeroBatchStack.ts";
import { xeroSyncMachines, xeroSyncStack } from "./xeroSyncStack.ts";
import type { Workflow } from "./types.ts";

// Keep one searchable collection across several industries. Use the same
// handoff IDs in the API, CLI and downloadable reading pack.
function treasury(item:Workflow):Workflow {
  const category = item.id.startsWith("tigerbeetle.") ? " double entry ledger banking" : "";
  return {...item, keywords:item.keywords+category+" treasury integrations"};
}
export const financeMachines = [
  ...accountingMachines,
  ...airwallexBatchMachines,
  ...bankSyncMachines,
  ...batchBridgeMachines,
  ...businessCentralMachines,
  ...clearingMachines,
  ...correspondentMachines,
  ...fedwireMachines,
  ...fedwireReturnMachines,
  ...statementControlMachines,
  ...tigerCorrectionMachines,
  ...tigerJournalMachines,
  ...fxMachines,
  ...fxSettlementMachines,
  ...receiptMachines,
  ...supplierMachines,
  ...tigerFxMachines,
  ...tigerHoldMachines,
  ...tigerRecoveryMachines,
  ...tigerSweepMachines,
  ...wiseMachines,
  ...xeroBatchMachines,
  ...xeroSyncMachines,
].map(treasury);
export const financeStack = [
  ...accountingStack,
  ...airwallexBatchStack,
  ...bankSyncStack,
  ...batchBridgeStack,
  ...businessCentralStack,
  ...clearingStack,
  ...correspondentStack,
  ...fedwireStack,
  ...fedwireReturnStack,
  ...interbankCloseStack,
  ...statementControlStack,
  ...tigerCorrectionStack,
  ...tigerJournalStack,
  ...fxStack,
  ...fxSettlementStack,
  ...receiptStack,
  ...supplierStack,
  ...tigerFxStack,
  ...tigerHoldStack,
  ...tigerRecoveryStack,
  ...tigerSweepStack,
  ...wiseStack,
  ...xeroBatchStack,
  ...xeroSyncStack,
].map(treasury);

const records = new Map([...financeStack,...financeMachines].map(row=>[row.id,row]));
const systems = financeStack.filter(row=>row.composition?.level==="System").map(system=>{
  const workflows = system.composition!.components.map(({id,contract})=>{
    const workflow = records.get(id)!;
    const machines = workflow.composition!.components.map(({id})=>{
      const row = records.get(id)!;
      const {publisher,url,section,rule,boundary} = row.source!;
      return {id,title:row.title,publisher,url,section,rule,boundary,test:row.reference.command};
    });
    return {id,title:workflow.title,contract,test:workflow.reference.command,
      bundle:"/catalogue/v1/"+id+".bundle.json",machines};
  });
  const providers = [...new Set(workflows.flatMap(w=>w.machines.map(m=>m.publisher)))].sort();
  return {id:system.id,title:system.title,industry:system.industry,summary:system.summary,
    test:system.reference.command,bundle:"/catalogue/v1/"+system.id+".bundle.json",
    providers,workflows,...(system.source ? {source:system.source} : {})};
});
const root = "finance.supplier-settlement";
export const financeIndex = {
  root,
  example:"/catalogue/v1/"+root+".bundle.json",
  scope:"Synthetic financial integrations. Compare the handoff contract and source boundary before substituting providers. The examples move no funds.",
  counts:{machines:financeMachines.length,workflows:financeStack.length-systems.length,systems:systems.length},
  providers:[...new Set(systems.flatMap(s=>s.providers))].sort().map(publisher=>({
    publisher,systems:systems.filter(s=>s.providers.includes(publisher)).map(s=>s.id),
  })),
  systems,
};
