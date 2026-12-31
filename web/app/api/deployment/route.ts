import { deploymentInfo } from "../../../src/server/deployment.server.ts";

export function GET(request: Request) {
  return deploymentInfo(request);
}
