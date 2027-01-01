// Start a production Vessel process on loopback with a fresh, temporary database.
import { mailbox } from "./test-mailbox.mjs";
import { authenticator, testBrowserScript, verifyMail } from "./test-passkey.mjs";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const tmp = mkdtempSync(join(tmpdir(), "flatline-access-"));
process.env.FLATLINE_TEST_INBOX=tmp;
const mail=await mailbox(tmp);
const portProbe = createServer().listen(0, "127.0.0.1");
await once(portProbe, "listening");
const {port} = portProbe.address();
await new Promise(resolve => portProbe.close(resolve));
const base = "http://127.0.0.1:" + port;
const app = spawn(process.execPath, ["./node_modules/.bin/vessel", "start", "--host", "127.0.0.1", "--port", String(port)], {
  env: {...process.env, FLATLINE_PUBLIC_ORIGIN:base, FLATLINE_ACCOUNTS_DB:join(tmp,"accounts.sqlite"), FLATLINE_CALLBACKS:"", FLATLINE_SMTP_HOST:"", FLATLINE_TEST_SMTP_PORT:String(mail.address().port)},
  stdio:"inherit"
});
const random = () => randomBytes(32).toString("base64url");
const uri = path => base + path;
const post = (path,data,token) => fetch(uri(path), {
  method:"POST", headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{})},
  body:JSON.stringify(data)
});
let cookie = "";
const form = (data,path="/connect",origin=base) => fetch(uri(path), {
  method:"POST",redirect:"manual",headers:{origin,cookie},body:new URLSearchParams(data)
});
const result = async (response,status=200) => {
  const data=await response.json();
  assert.equal(response.status,status,data.error);
  return data;
};
const token = data => post("/api/access/token",data);

try {
  for(let i=0;i<150;i++){
    if(await fetch(base+"/connect").catch(()=>false))break;
    await delay(100);
  }
  const resource=uri("/mcp");
  const denied=await post("/mcp",{});
  assert.equal(denied.status,401);
  assert.match(denied.headers.get("www-authenticate"),/oauth-protected-resource\/mcp/);
  assert.equal((await result(await fetch(uri("/.well-known/oauth-protected-resource/mcp")))).resource,resource);
  assert.equal((await result(await fetch(uri("/.well-known/oauth-authorization-server")))).issuer,base);
  assert.equal((await fetch(uri("/other/oauth-authorization-server"))).status,404);
  const signup=await (await fetch(uri("/connect?view=signup"))).text();
  assert.match(signup,/Company name/);
  assert.doesNotMatch(signup,/type="password"|name="name"/);
  assert.equal((await form({action:"signup"})).status,400);
  assert.equal((await form({action:"login"})).status,400);
  assert.equal((await post("/api/access/options",{kind:"signup"})).status,403);
  const codeAttempt=(cookie,code)=>fetch(uri("/api/access/options"),{
    method:"POST",headers:{origin:base,cookie,"content-type":"application/json"},
    body:JSON.stringify({kind:"signup",code,email:"unverified@example.invalid"})
  });
  assert.equal((await codeAttempt("","")).status,400);
  const pending=await verifyMail(base);
  assert.equal((await codeAttempt("",pending.code)).status,400);
  const bad=pending.code==="00000000"?"11111111":"00000000";
  assert.equal((await codeAttempt(pending.cookie,bad)).status,400);
  const verified=await result(await codeAttempt(pending.cookie,pending.code));
  assert.equal(verified.user.name,pending.email);
  assert.equal((await codeAttempt(pending.cookie,pending.code)).status,400);
  const locked=await verifyMail(base);
  for(let i=0;i<5;i++)assert.equal((await codeAttempt(locked.cookie,"wrong")).status,400);
  assert.equal((await codeAttempt(locked.cookie,locked.code)).status,400);
  await testBrowserScript(base);
  const begin=authenticator(base);
  assert.equal((await (await begin("signup"))({uv:false})).status,401);
  assert.equal((await (await begin("signup"))({origin:"https://other.invalid"})).status,401);
  const enroll=await begin("signup","Small & Co","team@example.invalid");
  const created=await enroll();
  assert.equal(created.status,200);
  assert.equal((await enroll()).status,400);
  const session=created.headers.get("set-cookie");
  assert.match(session,/HttpOnly/);
  cookie=session.split(";")[0];
  assert.match(await (await fetch(uri("/connect"),{headers:{cookie}})).text(),/team@example.invalid/);
  assert.equal((await form({action:"logout"})).status,303);
  assert.match(await (await fetch(uri("/connect"),{headers:{cookie}})).text(),/Sign in to Flatline/);
  assert.equal((await (await begin("login"))({uv:false})).status,401);
  assert.equal((await (await begin("login"))({badSignature:true})).status,401);
  const login=await (await begin("login"))();
  assert.equal(login.status,200);
  cookie=login.headers.get("set-cookie").split(";")[0];
  assert.equal((await (await begin("login"))()).status,401);
  const unnamed=await (await authenticator(base)("signup"))();
  assert.equal(unnamed.status,200);
  const redirect_uri="http://127.0.0.1:39877/callback";
  await result(await post("/api/access/register",{redirect_uris:["https://example.invalid/"]}),400);
  const {client_id}=await result(await post("/api/access/register",{redirect_uris:[redirect_uri]}),201);
  const code_verifier=random();
  const params={client_id,redirect_uri,resource,response_type:"code",state:random(),scope:"catalogue:read",
    code_challenge_method:"S256",code_challenge:createHash("sha256").update(code_verifier).digest("base64url")};
  const path="/connect?"+new URLSearchParams(params);
  assert.equal((await form({action:"allow"},path.replace("S256","plain"))).status,400);
  assert.equal((await form({action:"allow"},path.replace("39877","39878"))).status,400);
  const approved=await form({action:"allow"},path);
  assert.equal(approved.status,303);
  const callback=new URL(approved.headers.get("location"));
  assert.equal(callback.searchParams.get("state"),params.state);
  const grant={grant_type:"authorization_code",client_id,resource,redirect_uri,code_verifier,code:callback.searchParams.get("code")};
  await result(await token({...grant,resource:uri("/wrong")}),400);
  await result(await token({...grant,code_verifier:random()}),400);
  const first=await result(await token(grant));
  await result(await token(grant),400);
  const refresh={grant_type:"refresh_token",client_id,resource,refresh_token:first.refresh_token};
  const {access_token}=await result(await token(refresh));
  await result(await token(refresh),400);
  await result(await post("/mcp",{},first.access_token),401);
  const rpc=async(method,params={})=>(await result(await post("/mcp",{jsonrpc:"2.0",method,params,id:1},access_token))).result;
  assert.equal((await rpc("initialize",{protocolVersion:"2025-11-25"})).serverInfo.name,"flatline");
  const _meta={"io.modelcontextprotocol/protocolVersion":"2026-07-28"};
  assert.equal((await rpc("server/discover",{_meta})).resultType,"complete");
  assert.equal((await rpc("tools/list")).tools.length,5);
  for(const [name,args] of [
    ["search_docs",{q:"retry"}],["search_catalogue",{q:"backoff"}],
    ...["get_pattern","get_scenario","get_verification"].map(name=>[name,{id:"resilience.backoff"}])
  ]){
    const direct=await result(await post("/api/access/query",{name,arguments:args},access_token));
    assert.deepEqual((await rpc("tools/call",{name,arguments:args,_meta})).structuredContent,direct);
  }
  assert.equal((await rpc("tools/call",{name:"get_pattern",arguments:{id:"unknown"}})).isError,true);
  const dashboard=await (await fetch(uri("/connect"),{headers:{cookie}})).text();
  const grantId=dashboard.match(/name="grant" value="([^"]+)"/)[1];
  assert.equal((await form({action:"revoke",grant:grantId})).status,303);
  await result(await post("/mcp",{},access_token),401);

  const device=await result(await post("/api/access/device",{client_id:"flatline-cli"}));
  const deviceGrant={client_id:"flatline-cli",grant_type:"urn:ietf:params:oauth:grant-type:device_code",device_code:device.device_code};
  assert.equal((await result(await token(deviceGrant),400)).error,"authorization_pending");
  assert.equal((await result(await token(deviceGrant),400)).error,"slow_down");
  assert.equal((await form({action:"approve",code:device.user_code})).status,303);
  assert.match(await (await form({action:"approve",code:device.user_code})).text(),/invalid, expired/);
  await delay(3100);
  const local=await result(await token(deviceGrant));
  await result(await token(deviceGrant),400);
  const profile=await result(await fetch(uri("/api/access/me"),{headers:{authorization:"Bearer "+local.access_token}}));
  assert.equal(profile.plan,"free");
  assert.equal(profile.email,"team@example.invalid");
  const duplicate=await verifyMail(base,"team@example.invalid");
  assert.equal((await codeAttempt(duplicate.cookie,duplicate.code)).status,409);
  assert.equal(profile.company,"Small & Co");
  await result(await post("/api/access/revoke",{},local.access_token));
  await result(await post("/mcp",{},local.access_token),401);
  if(process.env.FLATLINE_ACCEPTANCE_RUNNER && process.env.FLATLINE_ACCEPTANCE_CLI){
    const child=spawn("bun",[process.env.FLATLINE_ACCEPTANCE_RUNNER,process.env.FLATLINE_ACCEPTANCE_CLI],{
      env:{...process.env,FLATLINE_ORIGIN:base,FLATLINE_PASSKEY_FIXTURE:join(process.cwd(),"scripts/tests/portal/test-passkey.mjs")},stdio:"inherit"});
    assert.equal((await once(child,"exit"))[0],0);
  }
  console.log("Verified email, browser script, passkeys, optional company, replay rejection, device approval, PKCE, refresh rotation, revocation, discovery and MCP parity passed");
} finally {
  if(app.exitCode===null && app.signalCode===null){app.kill();await once(app,"exit");}
  mail.close();
  rmSync(tmp,{recursive:true,force:true});
}
