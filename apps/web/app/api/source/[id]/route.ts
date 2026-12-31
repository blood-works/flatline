import { sourceResponse } from "../../../../src/server/source.server";
export function GET(request:Request, {params}:{params:{id:string}}) {
  return sourceResponse(params.id,new URL(request.url).searchParams.has("sandbox"));
}
