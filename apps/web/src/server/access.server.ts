import { DatabaseSync } from "node:sqlite";
import { randomBytes, createHash } from "node:crypto";
import { isAbsolute } from "node:path";

const sessionSeconds = 7 * 86400;
export const scope = "catalogue:read";
const now = () => Math.floor(Date.now() / 1000);
const random = (n = 32) => randomBytes(n).toString("base64url");
const hash = (s:string) => createHash("sha256").update(s).digest("base64url");
let storage: DatabaseSync | undefined;


export function origin() {
  const value = process.env.FLATLINE_PUBLIC_ORIGIN ?? "";
  if (!/^(https:\/\/[a-z0-9.-]+|http:\/\/(127\.0\.0\.1|localhost))(:\d+)?$/.test(value) ||
      new URL(value).origin !== value) throw error("service_unavailable", 503);
  return value;
}
export function db() {
  if (storage) return storage;
  const file = process.env.FLATLINE_ACCOUNTS_DB;
  if (!file || !isAbsolute(file)) throw error("service_unavailable",503);
  const store = new DatabaseSync(file);
  const columns=store.prepare("PRAGMA table_info(users)").all();
  if (columns.length && !columns.some(col=>col.name==="email_verified_at")) {
    store.close();
    throw error("passkey_database_required",503);
  }
  store.exec(`PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, email_verified_at INTEGER NOT NULL,
      company TEXT, handle TEXT UNIQUE NOT NULL, credential TEXT UNIQUE NOT NULL,
      public_key BLOB NOT NULL, counter INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS email_codes(id TEXT PRIMARY KEY, email TEXT NOT NULL, digest TEXT NOT NULL,
      attempts INTEGER DEFAULT 0, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ceremonies(id TEXT PRIMARY KEY, kind TEXT NOT NULL, challenge TEXT NOT NULL,
      handle TEXT, email TEXT, company TEXT, verified_at INTEGER, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, uid INTEGER NOT NULL, expires INTEGER);
    CREATE TABLE IF NOT EXISTS clients(id TEXT PRIMARY KEY, redirects TEXT NOT NULL, expires INTEGER);
    CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, code TEXT UNIQUE, client TEXT, redirect TEXT,
      challenge TEXT, uid INTEGER, expires INTEGER, last INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, uid INTEGER, client TEXT, access TEXT UNIQUE,
      expires INTEGER, refresh TEXT UNIQUE, until INTEGER, used INTEGER);
    CREATE TABLE IF NOT EXISTS limits(id TEXT PRIMARY KEY, hits INTEGER, expires INTEGER);`);
  storage = store;
  return store;
}
export function limit(label:string, max:number, ttl=60) {
  const t = now();
  const count = db().prepare(`INSERT INTO limits VALUES(?,1,?)
    ON CONFLICT(id) DO UPDATE SET hits=CASE WHEN expires<=? THEN 1 ELSE hits+1 END,
      expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END RETURNING hits`)
    .get(hash(label), t+ttl,t,t)!;
  if (Number(count.hits)>max) throw error("rate_limited",429,{"retry-after":String(ttl)});
}
export function prune() {
  for (const table of ["sessions","clients","requests","limits","ceremonies","email_codes"])
    db().prepare("DELETE FROM "+table+" WHERE expires<=?").run(now());
  db().prepare("DELETE FROM grants WHERE until<=?").run(now());
}
export function json(body:unknown,status=200,headers:Record<string,string>={}) {
  return Response.json(body,{status,headers:{"cache-control":"private, no-store",...headers}});
}
export function error(code:string,status=400,headers:Record<string,string>={}) {
  return json({error:code},status,headers);
}
export function failure(e:unknown) {
  return e instanceof Response ? e : error("service_unavailable",503);
}
export async function read(req:Request, form=false) {
  const type=req.headers.get("content-type")?.split(";")[0].trim();
  if (type!=="application/json" && !(form && type==="application/x-www-form-urlencoded"))
    throw error("unsupported_media_type",415);
  const reader=req.body?.getReader();
  if(!reader) throw error("missing_body");
  const chunks:Uint8Array[]=[];
  let length=0;
  for(;;) {
    const {done,value}=await reader.read();
    if(done) break;
    length+=value.length;
    if(length>65536) {await reader.cancel(); throw error("request_too_large",413);}
    chunks.push(value);
  }
  const text=Buffer.concat(chunks).toString("utf8");
  try {
    const data=type==="application/json"?JSON.parse(text):Object.fromEntries(new URLSearchParams(text));
    if (!data || typeof data!=="object" || Array.isArray(data)) throw new Error();
    return data as Record<string,unknown>;
  } catch {throw error("bad_request");}
}
export function field(data:Record<string,unknown>, name:string) {
  const v=data[name];
  return typeof v==="string"?v:"";
}
function cookieName(){return origin().startsWith("https:")?"__Host-fl_session":"fl_local";}
export function cookieValue(req:Request,name=cookieName()) {
  return req.headers.get("cookie")?.split(/;\s*/).find(t=>t.startsWith(name+"="))?.split("=")[1]??"";
}
export function cookie(value:string){
  return cookieName()+"="+value+"; Path=/; HttpOnly; SameSite=Lax; Max-Age="+
    (value?sessionSeconds:0)+(origin().startsWith("https:")?"; Secure":"");
}
export function session(req:Request){
  return db().prepare("SELECT users.id AS uid,email,company FROM users JOIN sessions ON uid=users.id WHERE sessions.id=? AND expires>?")
    .get(hash(cookieValue(req)),now()) as {uid:number;email:string;company:string|null}|undefined;
}
export function signOut(req:Request){
  db().prepare("DELETE FROM sessions WHERE id=?").run(hash(cookieValue(req)));
}
export function startSession(uid:number) {
  const secret=random();
  db().prepare("INSERT INTO sessions VALUES(?,?,?)").run(hash(secret),uid,now()+sessionSeconds);
  return cookie(secret);
}

const resource=()=>origin()+"/mcp";
export function identity(req:Request) {
  const token=/^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(req.headers.get("authorization")??"")?.[1];
  const row=token && db().prepare(`SELECT grants.id AS grant_id, users.id AS uid, email, company
    FROM grants JOIN users ON uid=users.id WHERE access=? AND expires>?`).get(hash(token),now());
  if(!row)throw error("invalid_token",401,{"www-authenticate":`Bearer resource_metadata="${origin()}/.well-known/oauth-protected-resource/mcp", scope="${scope}"`});
  limit("account:"+row.uid,180);
  db().prepare("UPDATE grants SET used=? WHERE id=?").run(now(),row.grant_id);
  return row;
}
export function metadata(issuer:boolean) {
  try {
    const base=origin();
    return json(issuer?{
      issuer:base,authorization_endpoint:base+"/connect",token_endpoint:base+"/api/access/token",
      registration_endpoint:base+"/api/access/register",device_authorization_endpoint:base+"/api/access/device",
      response_types_supported:["code"],grant_types_supported:["authorization_code","refresh_token","urn:ietf:params:oauth:grant-type:device_code"],
      code_challenge_methods_supported:["S256"],scopes_supported:[scope],token_endpoint_auth_methods_supported:["none"],
      authorization_response_iss_parameter_supported:true
    }:{resource:resource(),authorization_servers:[base],scopes_supported:[scope],bearer_methods_supported:["header"]});
  } catch(e) { return failure(e); }
}
function validCallback(raw:string) {
  try {
    const u=new URL(raw);
    return !u.hash && !u.username && !u.password && !u.search &&
      ((u.protocol==="http:" && ["127.0.0.1","[::1]","localhost"].includes(u.hostname)) ||
       (u.protocol==="https:" && (process.env.FLATLINE_CALLBACKS??"").split(",").includes(raw)));
  } catch {return false;}
}
export function validateClient(args:Record<string,unknown>) {
  const client=field(args,"client_id"), redirect=field(args,"redirect_uri"), challenge=field(args,"code_challenge");
  const row=db().prepare("SELECT redirects FROM clients WHERE id=? AND expires>?").get(client,now());
  if(!row || !validCallback(redirect) || !JSON.parse(String(row.redirects)).includes(redirect) ||
     field(args,"resource")!==resource() || field(args,"response_type")!=="code" ||
     (field(args,"scope")||scope)!==scope || field(args,"code_challenge_method")!=="S256" ||
     !/^[a-zA-Z0-9_-]{43}$/.test(challenge)) throw error("invalid_request");
  return {client,redirect,challenge};
}
export function consent(uid:number, args:Record<string,unknown>, allow:boolean) {
  const {client,redirect,challenge}=validateClient(args);
  const target=new URL(redirect);
  target.searchParams.set("iss",origin());
  target.searchParams.set("state",field(args,"state"));
  if(allow) {
    const code=random();
    db().prepare("INSERT INTO requests(id,client,redirect,challenge,uid,expires) VALUES(?,?,?,?,?,?)")
      .run(hash(code),client,redirect,challenge,uid,now()+90);
    target.searchParams.set("code",code);
  } else target.searchParams.set("error","access_denied");
  return target.href;
}
export function approve(uid:number,code:string){
  limit("pair:"+uid,10,300);
  const result=db().prepare("UPDATE requests SET uid=? WHERE code=? AND uid IS NULL AND expires>?")
    .run(uid,hash(code.toUpperCase().replace(/[- ]/g,"")),now());
  if(!result.changes) throw error("invalid_code");
}
function issue(uid:number,client:string,previous?:string,until=now()+30*86400) {
  const token=random(),device=client==="flatline-cli",refresh=device?null:random();
  const seconds=device?30*86400:Math.min(3600,until-now());
  const row=[hash(token),now()+seconds,refresh?hash(refresh):null];
  if(previous) {
    const changed=db().prepare("UPDATE grants SET access=?,expires=?,refresh=? WHERE refresh=? AND until>?")
      .run(...row,previous,now());
    if(!changed.changes) throw error("invalid_grant");
  }else db().prepare("INSERT INTO grants VALUES(?,?,?,?,?,?,?,?)").run(random(16),uid,client,...row,until,now());
  return json({access_token:token,token_type:"Bearer",scope,expires_in:seconds,...(refresh?{refresh_token:refresh}:{})});
}
export async function access(req:Request,action:string){
  try{
    const base=origin();
    if(req.headers.has("origin") && req.headers.get("origin")!==base) throw error("invalid_origin",403);
    if(action==="me" && req.method==="GET"){
      const user=identity(req);
      return json({email:user.email,company:user.company,plan:"free",scope});
    }
    if(req.method!=="POST")throw error("method_not_allowed",405);
    if(action==="revoke"){
      db().prepare("DELETE FROM grants WHERE id=?").run(identity(req).grant_id);
      return json({revoked:true});
    }
    const args=await read(req,true);
    const client=field(args,"client_id");
    if(action==="register"){
      limit("registration",60); prune();
      const urls=args.redirect_uris;
      if(!Array.isArray(urls)||!urls.length||urls.length>8||urls.some(u=>typeof u!=="string"||!validCallback(u)))
        throw error("invalid_redirect_uri");
      const id=random();
      db().prepare("INSERT INTO clients VALUES(?,?,?)").run(id,JSON.stringify(urls),now()+90*86400);
      return json({client_id:id,redirect_uris:urls,token_endpoint_auth_method:"none",grant_types:["authorization_code","refresh_token"],response_types:["code"]},201);
    }
    if(action==="device" && client==="flatline-cli"){
      limit("device",60); prune();
      const code=randomBytes(5).toString("hex").toUpperCase(),secret=random();
      db().prepare("INSERT INTO requests(id,code,client,expires) VALUES(?,?,?,?)").run(hash(secret),hash(code),client,now()+600);
      return json({verification_uri:base+"/connect",user_code:code.slice(0,5)+"-"+code.slice(5),device_code:secret,expires_in:600,interval:3});
    }
    if(action!=="token")throw error("invalid_request");
    limit("token",1200);
    const kind=field(args,"grant_type");
    if(kind==="refresh_token"){
      const prior=hash(field(args,"refresh_token"));
      const grant=db().prepare("SELECT * FROM grants WHERE client=? AND refresh=? AND until>?").get(client,prior,now());
      if(!grant || (args.resource && args.resource!==resource()))throw error("invalid_grant");
      return issue(Number(grant.uid),client,prior,Number(grant.until));
    }
    const device=kind==="urn:ietf:params:oauth:grant-type:device_code";
    if(!device && kind!=="authorization_code")throw error("unsupported_grant_type");
    const id=hash(field(args,device?"device_code":"code"));
    const reqRow=db().prepare("SELECT * FROM requests WHERE id=? AND client=? AND expires>?").get(id,client,now());
    if(!reqRow || !!reqRow.code!==device)throw error(device?"expired_token":"invalid_grant");
    if(device){
      if(now()-Number(reqRow.last)<3) throw error("slow_down");
      db().prepare("UPDATE requests SET last=? WHERE id=?").run(now(),id);
      if(!reqRow.uid)throw error("authorization_pending");
    }else{
      const verifier=field(args,"code_verifier");
      if(field(args,"redirect_uri")!==reqRow.redirect || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) ||
         hash(verifier)!==reqRow.challenge || args.resource!==resource())throw error("invalid_grant");
    }
    if(!db().prepare("DELETE FROM requests WHERE id=?").run(id).changes)throw error("invalid_grant");
    return issue(Number(reqRow.uid),client);
  }catch(e){return failure(e);}
}
