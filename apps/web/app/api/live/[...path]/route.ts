import { handleLiveProxyRequest } from "../../../../src/server/liveProxy.server";

interface RouteContext {
  params: {
    path?: string[];
  };
}

export function GET(request: Request, context: RouteContext) {
  return handleLiveProxyRequest(request, context.params?.path ?? []);
}

export function POST(request: Request, context: RouteContext) {
  return handleLiveProxyRequest(request, context.params?.path ?? []);
}
