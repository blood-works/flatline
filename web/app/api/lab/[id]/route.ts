import { labApi } from "../../../../src/server/lab.server";
type Context = { params: { id:string } };
export function GET(request:Request, {params}:Context) { return labApi(params.id,request); }
export function POST(request:Request, {params}:Context) { return labApi(params.id,request); }
