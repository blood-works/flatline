import { auditHistory } from "../../../src/server/history.server.ts";

export function GET(request: Request) {
  return auditHistory(request);
}
