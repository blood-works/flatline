import { reliabilitySnapshot } from "../../../src/server/reliability.server.ts";

export function GET(request: Request) {
  return reliabilitySnapshot(request);
}
