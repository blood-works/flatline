import { entry, version } from "../catalogue/library.ts";
import { search } from "../catalogue/search.ts";
import { agentBrief } from "../catalogue/brief.ts";
import { markdownFor } from "../content/markdown.ts";
import { guides } from "../content/docs.ts";
import { origin, identity, read, field, failure, json, error } from "./access.server.ts";

const serverInfo = {name:"flatline",version:version.flatline};
const supported=["2025-06-18","2025-11-25","2026-07-28"];
const definitions=[
  ["search_catalogue","Find machines, workflows, systems and API references.","q"],
  ["search_docs","Find handbook sections by topic.","q"],
  ["get_pattern","Read a catalogue entry and its evidence.","id"],
  ["get_scenario","Inspect an event sequence including guard conditions.","id","scenario"],
  ["get_verification","Read compiler symbols, capability ceilings and test arguments.","id"]
];
const tools=definitions.map(([name,description,...keys])=>({name,description,annotations:{readOnlyHint:true},
  inputSchema:{type:"object",properties:Object.fromEntries(keys.map(key=>[key,{type:"string",minLength:1,maxLength:256}])),
    required:[keys[0]],additionalProperties:false}}));

function lookup(data:Record<string,unknown>) {
  const name=field(data,"name"), args=data.arguments;
  const spec=tools.find(t=>t.name===name)?.inputSchema;
  if(!spec || !args || typeof args!=="object" || Array.isArray(args))return;
  const a=args as Record<string,unknown>;
  if(Object.keys(a).some(k=>!Object.hasOwn(spec.properties,k)||typeof a[k]!=="string"||!a[k].trim()||a[k].length>256)
    ||!Object.hasOwn(a,spec.required[0]))return;
  const q=field(a,"q").trim();
  if(name==="search_catalogue")return {...version,...search({q,limit:12})};
  if(name==="search_docs"){
    const words=q.toLowerCase().split(/\s+/);
    const results=guides.flatMap(page=>{
      const path="/docs/"+page.slug, doc=markdownFor(path)??"";
      const text=doc.toLowerCase();
      if(!words.every(word=>text.includes(word)))return [];
      const start=Math.max(0,text.indexOf(words[0])-80);
      return [{path,title:page.title,excerpt:doc.slice(start,start+560)}];
    });
    return {...version,results:results.slice(0,10)};
  }
  const item=entry(field(a,"id"));
  if(!item)return;
  const {id,title,level,scope,evidence,reference}=item;
  const common={...version,id,title,level,scope,evidence};
  if(name==="get_verification")return {...common,compiler:reference.compiler,file:reference.file,verdict:"not_run"};
  if(name==="get_scenario"){
    const scenario=a.scenario?item.scenarios.find(s=>s.name===a.scenario):item.scenarios[0];
    return scenario?agentBrief(item,scenario):undefined;
  }
  return {...common,summary:item.summary,edges:item.edges,scenarios:item.scenarios,components:item.components,
    usedBy:item.usedBy,source:item.source,compiler:reference.compiler,path:"/catalogue/v1/"+id+".json"};
}

export async function handle(req:Request, protocol=true){
  try {
    if(req.headers.has("origin") && req.headers.get("origin")!==origin())throw error("invalid_origin",403);
    identity(req);
    if(req.method!=="POST")return error("method_not_allowed",405,{Allow:"POST"});
    const data=await read(req);
    if(!protocol) {
      const row=lookup(data);
      return row?json(row):error("invalid_query_or_unknown_record",400);
    }
    const {id,params,method}=data;
    const p=(params??{}) as Record<string,unknown>;
    const rpcError=(code:number,message:string)=>json({jsonrpc:"2.0",id:id??null,error:{code,message}});
    if(data.jsonrpc!=="2.0"||typeof method!=="string"||!p||typeof p!=="object"||Array.isArray(p))
      return rpcError(-32600,"Invalid request");
    if(id===undefined && method.startsWith("notifications/"))return new Response(null,{status:202});
    if(typeof id!=="number"&&typeof id!=="string")return rpcError(-32600,"Invalid request ID");
    const meta=p._meta as Record<string,unknown>|undefined;
    const v=meta?.["io.modelcontextprotocol/protocolVersion"];
    const modern=v==="2026-07-28";
    const header=req.headers.get("mcp-protocol-version");
    if(header && (!supported.includes(header) || (v && header!==v))) return error("protocol_mismatch",400);
    if(v&&!modern)return rpcError(-32022,"Unsupported protocol version");
    const capabilities={tools:{listChanged:false}};
    function result(body:object,cacheable=false){
      return json({jsonrpc:"2.0",id,result:modern?{resultType:"complete",_meta:{"io.modelcontextprotocol/serverInfo":serverInfo},
        ...(cacheable?{ttlMs:0,cacheScope:"private"}:{}),...body}:body});
    }
    if(method==="initialize"&&!modern)return result({serverInfo,capabilities,
      protocolVersion:p.protocolVersion==="2025-06-18"?"2025-06-18":"2025-11-25"});
    if(method==="server/discover"&&modern)return result({serverInfo,capabilities,supportedVersions:["2026-07-28"]},true);
    if(method==="ping"&&!modern)return result({});
    if(method==="tools/list")return result({tools},true);
    if(method==="tools/call"){
      if(!tools.some(t=>t.name===p.name))return rpcError(-32602,"Unknown tool");
      const row=lookup(p);
      if(!row)return result({isError:true,content:[{type:"text",text:"Invalid arguments or unknown record."}]});
      return result({structuredContent:row,content:[{type:"text",text:JSON.stringify(row)}]});
    }
    return rpcError(-32601,"Unknown method");
  } catch(e){return failure(e);}
}
