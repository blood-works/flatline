import { financeMachines, financeStack } from "./finance.ts";
import { databaseMachines, databaseStack } from "./dbCatalogue.ts";
import { repositoryMachines, repositoryStack } from "./repositoryStack.ts";
import { printingMachines, printingStack } from "./printingStack.ts";
import { freightMachines, freightStack } from "./freightStack.ts";
import { lifecycleMachines, lifecycleStack } from "./lifecycleStack.ts";
import { lendingMachines, lendingStack } from "./lendingStack.ts";
import { imagingMachines, imagingStack } from "./imagingStack.ts";
import { cloudMachines, cloudStack } from "./cloudStack.ts";
import { ecaMachines, ecaStack } from "./ecaStack.ts";
import { calendarMachines, calendarStack } from "./calendarStack.ts";
import { absenceMachines, absenceStack } from "./absenceStack.ts";
import { statusChange, ruleMatch } from "./ofbizReference.ts";
import { environmentMachines, environmentStack } from "./environmentStack.ts";
import { subscriptionsMachines, subscriptionsStack } from "./subscriptionsStack.ts";
import { alertsMachines, alertsStack } from "./alertsStack.ts";
import { tenderMachines, tenderStack } from "./tenderStack.ts";
import { billingMachines, billingStack } from "./billingStack.ts";
import { imageryMachines, imageryStack } from "./imageryStack.ts";
import { fixMachines, fixStack } from "./fixStack.ts";
import { preservationMachines, preservationStack } from "./preservationStack.ts";
import { releaseMachines, releaseStack } from "./releaseStack.ts";
import { lodgingMachines, lodgingStack } from "./lodgingStack.ts";
import { educationMachines, educationStack } from "./educationStack.ts";
import { libraryMachines, libraryStack } from "./libraryStack.ts";
import { maritimeMachines, maritimeStack } from "./maritimeStack.ts";
import { airlineMachines, airlineStack } from "./airlineStack.ts";
import { industrialMachines, industrialStack } from "./industrialStack.ts";
import { telecomMachines, telecomStack } from "./telecomStack.ts";
import { ofbizMachines, ofbizStack } from "./ofbizStack.ts";
import { visibilityMachines, visibilityStack } from "./visibilityStack.ts";
import { collectionMachines, collectionStack } from "./collectionStack.ts";
import { transitMachines, transitStack } from "./transitStack.ts";
import { roamingMachines, roamingStack } from "./roamingStack.ts";
import { benefitsMachines, benefitsStack } from "./benefitsStack.ts";
import { bankingMachines, bankingStack } from "./bankingStack.ts";
import { healthcareMachines, healthcareStack } from "./healthcareStack.ts";
import { factoryMachines, factoryStack } from "./factoryStack.ts";
import { staffMachines, staffStack } from "./staffStack.ts";
import { circularMachines, circularStack } from "./circularStack.ts";
import { mirrorStack } from "./mirrorStack.ts";
import { settlementStack } from "./settlementStack.ts";
import { directoryStack } from "./directoryStack.ts";
import { procurementStack } from "./procurementStack.ts";
import { requisitionStack } from "./requisitionStack.ts";
import { checkout } from "./checkout.ts";
import { standards } from "./standards.ts";
import { connectivity } from "./connectivity.ts";
import { exchange } from "./exchange.ts";
import { backoff } from "./resilience.ts";
import { syncFeeds } from "./syncFeeds.ts";
import { syncWrites } from "./syncWrites.ts";
import { integrations } from "./integrations.ts";
import { syncStack } from "./syncStack.ts";
import { serviceStack } from "./serviceStack.ts";
import { fulfilmentStack } from "./fulfilmentStack.ts";
import type { Workflow } from "./types.ts";

// Bounded lifecycles backed by a named publication and a dedicated reducer.
export const specified: Workflow[] = [...standards, ...connectivity, ...checkout, ...exchange,
  backoff, ...syncFeeds, ...syncWrites, ...integrations,
  ...bankingMachines, ...healthcareMachines, ...factoryMachines, ...staffMachines, ...circularMachines,
  ...transitMachines, ...roamingMachines, ...benefitsMachines,
  ...visibilityMachines, ...collectionMachines,
  ...educationMachines, ...libraryMachines, ...maritimeMachines, ...airlineMachines, ...industrialMachines, ...telecomMachines, ...ofbizMachines, statusChange, ruleMatch,
  ...preservationMachines, ...releaseMachines, ...lodgingMachines,
  ...fixMachines,
  ...tenderMachines, ...billingMachines, ...imageryMachines,
  ...environmentMachines, ...subscriptionsMachines, ...alertsMachines,
  ...calendarMachines, ...absenceMachines,
  ...ecaMachines,
  ...lifecycleMachines, ...lendingMachines, ...imagingMachines, ...cloudMachines,
  ...freightMachines,
  ...repositoryMachines, ...printingMachines, ...databaseMachines,
  ...financeMachines];
export const compositions: Workflow[] = [...syncStack, ...serviceStack, ...fulfilmentStack,
  ...procurementStack, ...directoryStack, ...requisitionStack,
  ...bankingStack, ...healthcareStack, ...factoryStack, ...staffStack, ...circularStack, ...mirrorStack, ...settlementStack,
  ...transitStack, ...roamingStack, ...benefitsStack,
  ...visibilityStack, ...collectionStack,
  ...educationStack, ...libraryStack, ...maritimeStack, ...airlineStack, ...industrialStack, ...telecomStack, ...ofbizStack,
  ...preservationStack, ...releaseStack, ...lodgingStack,
  ...fixStack,
  ...tenderStack, ...billingStack, ...imageryStack,
  ...environmentStack, ...subscriptionsStack, ...alertsStack,
  ...calendarStack, ...absenceStack,
  ...ecaStack,
  ...lifecycleStack, ...lendingStack, ...imagingStack, ...cloudStack,
  ...freightStack,
  ...repositoryStack, ...printingStack, ...databaseStack,
  ...financeStack];
