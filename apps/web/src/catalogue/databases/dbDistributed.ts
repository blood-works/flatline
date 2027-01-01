import type { DbSystem } from "./dbTypes.ts";
import { cockroachSystems } from "./dbCockroach.ts";
import { spannerSystems } from "./dbSpanner.ts";
import { fdbSurrealSystems } from "./dbFdbSurreal.ts";
import { cassandraClickhouseSystems } from "./dbCassandraClickhouse.ts";

export const distributed: DbSystem[] = [
  ...cockroachSystems,
  ...spannerSystems,
  ...fdbSurrealSystems,
  ...cassandraClickhouseSystems,
];
