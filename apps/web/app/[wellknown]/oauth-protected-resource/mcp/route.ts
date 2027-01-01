import { metadata } from "../../../../src/server/access.server";
export function GET(_req:Request, {params}:{params:{wellknown:string}}){
  if (params.wellknown!==".well-known")return new Response(null,{status:404});
  return metadata(false);}
