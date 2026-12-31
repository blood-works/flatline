import { catalogueResponse } from "../../../../src/server/catalogue.server.ts";

export function GET(request: Request, {params}: {params: {resource: string}}) {
  return catalogueResponse(request, params.resource);
}
