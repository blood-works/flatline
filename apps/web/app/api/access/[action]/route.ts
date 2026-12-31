import { passkeys } from "../../../../src/server/passkeys.server";
import { access } from "../../../../src/server/access.server";
import { handle } from "../../../../src/server/mcp.server";

export function GET(req:Request, {params}:{params:{action:string}}){return access(req,params.action);}
export function POST(req:Request, {params}:{params:{action:string}}){
  if(params.action==="email" || params.action==="options" || params.action==="verify")return passkeys(req,params.action);
  return params.action==="query"?handle(req,false):access(req,params.action);
}
