import { accountingMachines, accountingStack } from "../stacks/accountingStack.ts";
import { airwallexBatchMachines, airwallexBatchStack } from "../stacks/airwallexBatchStack.ts";
import { bankSyncMachines, bankSyncStack } from "../stacks/bankSyncStack.ts";
import { batchBridgeMachines, batchBridgeStack } from "../stacks/batchBridgeStack.ts";
import { businessCentralMachines, businessCentralStack } from "../stacks/businessCentralStack.ts";
import { clearingMachines, clearingStack } from "../stacks/clearingStack.ts";
import { correspondentMachines, correspondentStack } from "../stacks/correspondentStack.ts";
import { fedwireMachines, fedwireStack } from "../stacks/fedwireStack.ts";
import { fedwireReturnMachines, fedwireReturnStack } from "../stacks/fedwireReturnStack.ts";
import { interbankCloseStack } from "../stacks/interbankCloseStack.ts";
import { statementControlMachines, statementControlStack } from "../stacks/statementControlStack.ts";
import { tigerCorrectionMachines, tigerCorrectionStack } from "../stacks/tigerCorrectionStack.ts";
import { tigerJournalMachines, tigerJournalStack } from "../stacks/tigerJournalStack.ts";
import { fxMachines, fxStack } from "../stacks/fxStack.ts";
import { fxSettlementMachines, fxSettlementStack } from "../stacks/fxSettlementStack.ts";
import { receiptMachines, receiptStack } from "../stacks/receiptStack.ts";
import { supplierMachines, supplierStack } from "../stacks/supplierStack.ts";
import { tigerFxMachines, tigerFxStack } from "../stacks/tigerFxStack.ts";
import { tigerHoldMachines, tigerHoldStack } from "../stacks/tigerHoldStack.ts";
import { tigerRecoveryMachines, tigerRecoveryStack } from "../stacks/tigerRecoveryStack.ts";
import { tigerSweepMachines, tigerSweepStack } from "../stacks/tigerSweepStack.ts";
import { wiseMachines, wiseStack } from "../stacks/wiseStack.ts";
import { xeroBatchMachines, xeroBatchStack } from "../stacks/xeroBatchStack.ts";
import { xeroSyncMachines, xeroSyncStack } from "../stacks/xeroSyncStack.ts";
import type { Workflow } from "../types.ts";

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
