import type { DbSystem } from "./dbTypes.ts";
import { mongoSystems } from "./dbMongo.ts";
import { redisSystems } from "./dbRedis.ts";
import { dynamoSystems } from "./dbDynamo.ts";

export const documentSystems: DbSystem[] = [
  ...mongoSystems,
  ...redisSystems,
  ...dynamoSystems,
];
