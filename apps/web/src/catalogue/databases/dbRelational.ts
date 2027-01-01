import type { DbSystem } from "./dbTypes.ts";
import { sqliteSystems } from "./dbSqlite.ts";
import { mysqlSystems } from "./dbMysql.ts";
import { mariaSystems } from "./dbMaria.ts";
import { mssqlSystems } from "./dbMssql.ts";

export const relational: DbSystem[] = [
  ...sqliteSystems,
  ...mysqlSystems,
  ...mariaSystems,
  ...mssqlSystems,
];
