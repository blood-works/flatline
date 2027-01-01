import { financeMachines, financeStack } from "./domains/finance.ts";
import { databaseMachines, databaseStack } from "./databases/dbCatalogue.ts";
import { repositoryMachines, repositoryStack } from "./stacks/repositoryStack.ts";
import { printingMachines, printingStack } from "./stacks/printingStack.ts";
import { freightMachines, freightStack } from "./stacks/freightStack.ts";
import { lifecycleMachines, lifecycleStack } from "./stacks/lifecycleStack.ts";
import { lendingMachines, lendingStack } from "./stacks/lendingStack.ts";
import { imagingMachines, imagingStack } from "./stacks/imagingStack.ts";
import { cloudMachines, cloudStack } from "./stacks/cloudStack.ts";
import { ecaMachines, ecaStack } from "./stacks/ecaStack.ts";
import { calendarMachines, calendarStack } from "./stacks/calendarStack.ts";
import { absenceMachines, absenceStack } from "./stacks/absenceStack.ts";
import { statusChange, ruleMatch } from "./domains/ofbizReference.ts";
import { environmentMachines, environmentStack } from "./stacks/environmentStack.ts";
import { subscriptionsMachines, subscriptionsStack } from "./stacks/subscriptionsStack.ts";
import { alertsMachines, alertsStack } from "./stacks/alertsStack.ts";
import { tenderMachines, tenderStack } from "./stacks/tenderStack.ts";
import { billingMachines, billingStack } from "./stacks/billingStack.ts";
import { imageryMachines, imageryStack } from "./stacks/imageryStack.ts";
import { fixMachines, fixStack } from "./stacks/fixStack.ts";
import { preservationMachines, preservationStack } from "./stacks/preservationStack.ts";
import { releaseMachines, releaseStack } from "./stacks/releaseStack.ts";
import { lodgingMachines, lodgingStack } from "./stacks/lodgingStack.ts";
import { educationMachines, educationStack } from "./stacks/educationStack.ts";
import { libraryMachines, libraryStack } from "./stacks/libraryStack.ts";
import { maritimeMachines, maritimeStack } from "./stacks/maritimeStack.ts";
import { airlineMachines, airlineStack } from "./stacks/airlineStack.ts";
import { industrialMachines, industrialStack } from "./stacks/industrialStack.ts";
import { telecomMachines, telecomStack } from "./stacks/telecomStack.ts";
import { ofbizMachines, ofbizStack } from "./stacks/ofbizStack.ts";
import { visibilityMachines, visibilityStack } from "./stacks/visibilityStack.ts";
import { collectionMachines, collectionStack } from "./stacks/collectionStack.ts";
import { transitMachines, transitStack } from "./stacks/transitStack.ts";
import { roamingMachines, roamingStack } from "./stacks/roamingStack.ts";
import { benefitsMachines, benefitsStack } from "./stacks/benefitsStack.ts";
import { bankingMachines, bankingStack } from "./stacks/bankingStack.ts";
import { healthcareMachines, healthcareStack } from "./stacks/healthcareStack.ts";
import { factoryMachines, factoryStack } from "./stacks/factoryStack.ts";
import { staffMachines, staffStack } from "./stacks/staffStack.ts";
import { circularMachines, circularStack } from "./stacks/circularStack.ts";
import { mirrorStack } from "./stacks/mirrorStack.ts";
import { settlementStack } from "./stacks/settlementStack.ts";
import { directoryStack } from "./stacks/directoryStack.ts";
import { procurementStack } from "./stacks/procurementStack.ts";
import { requisitionStack } from "./stacks/requisitionStack.ts";
import { checkout } from "./domains/checkout.ts";
import { standards } from "./domains/standards.ts";
import { connectivity } from "./domains/connectivity.ts";
import { exchange } from "./domains/exchange.ts";
import { backoff } from "./domains/resilience.ts";
import { syncFeeds } from "./domains/syncFeeds.ts";
import { syncWrites } from "./domains/syncWrites.ts";
import { integrations } from "./domains/integrations.ts";
import { syncStack } from "./stacks/syncStack.ts";
import { serviceStack } from "./stacks/serviceStack.ts";
import { fulfilmentStack } from "./stacks/fulfilmentStack.ts";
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
