import { approve, consent, db, error, failure, field, origin, read, session, signOut,
  cookie, validateClient } from "../../src/server/access.server";

function esc(value:unknown) {
  return String(value).replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;").replaceAll(">","&gt;");
}
const headers={"cache-control":"private, no-store","referrer-policy":"no-referrer","x-frame-options":"DENY",
  "x-content-type-options":"nosniff","content-security-policy":"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'"};
function redirect(path:string,credentials?:string){
  return new Response(null,{status:303,headers:{...headers,location:path,...(credentials?{"set-cookie":credentials}:{})}});
}
function page(title:string,body:string,notice=""){
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · Flatline</title>
    <script src="/passkey.js" defer></script><link rel="stylesheet" href="/connect.css"></head><body>
    <header><a class="word" href="/"><i></i>Flatline</a><a href="/docs/agents">Developer guide ↗</a></header>
    <main><section><div class="tag">Developer access</div><h1>${esc(title)}</h1>
    ${notice?`<p role="alert">${esc(notice)}</p>`:""}${body}</section>
    <aside><span class="tag">Free access</span><h2>From question<br>to working test.</h2>
    <p>Give your coding agent read access to the catalogue. Trace a workflow to its state machines and the Blood tests that check them.</p>
    <div class="example"><pre>flatline catalogue show
  resilience.backoff</pre>
    <ol><li>Request fails before sending</li><li>Wait for the retry timer</li><li>Reject a stale wake-up</li></ol></div>
    <a href="/statecharts/catalogue/resilience.backoff">Explore this example ↗</a>
    </aside></main><footer>Flatline by Blood Works <a href="/docs">Documentation</a></footer></body></html>`,
    {headers:{...headers,"content-type":"text/html; charset=utf-8"}});
}

function show(req:Request,message=""){
  const url=new URL(req.url), args=Object.fromEntries(url.searchParams);
  const user=session(req);
  const signup=args.view==="signup";
  const approval=args.client_id? validateClient(args):null;
  if(!user) {
    const next=new URLSearchParams(url.search);
    next.set("view",signup?"login":"signup");
    return page(signup?"Create an account":"Sign in to Flatline",`
      <p>${signup?"Verify your email, then create a passkey with your fingerprint, face or device PIN. No card required.":"Choose your saved passkey and verify on your device."}</p>
      <form id="passkey" data-kind="${signup?"signup":"login"}" method="post">
      ${signup?`<label for="email">Email address</label>
      <input type="email" id="email" name="email" autocomplete="email" required maxlength="254">
      <label for="company">Company name <span>(optional)</span></label>
      <input id="company" name="company" maxlength="120" autocomplete="organization">
      <div id="verification" hidden><label for="code">Email verification code</label>
      <input name="code" id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" pattern="[0-9]{8}">
      <small>Use the eight digits in your email within ten minutes.</small></div>
      <p role="status" aria-live="polite"></p>`:""}
      <button disabled>${signup?"Send verification code":"Sign in with a passkey"} →</button>
      <small>Biometric data stays on your device.${signup?" Save your passkey somewhere you can access on another device.":""}</small>
      ${signup?`<a id="restart" hidden href="${esc(url.pathname+url.search)}">Change email or request a new code</a>`:""}
      <noscript>Enable JavaScript to use passkeys.</noscript><p role="alert" hidden></p></form>
      <a href="/connect?${esc(next)}">${signup?"Already registered? Sign in":"Create a free account"}</a>`,message);
  }
  if(approval)return page("Allow catalogue access?",`<p>Signed in as <strong>${esc(user.email)}</strong>. This application requests read access to the Flatline catalogue and developer guides.</p>
    <p>Check the return address. Approve only if you started this connection.</p><code>${esc(approval.redirect)}</code>
    <form method="post"><button name="action" value="allow">Allow read access</button>
    <button class="plain" name="action" value="deny">Cancel</button></form>`,message);
  const grants=db().prepare("SELECT id, client, used FROM grants WHERE uid=? AND until>? ORDER BY used DESC")
    .all(user.uid,Math.floor(Date.now()/1000));
  return page("Connect your tools",`<p>Signed in as <strong>${esc(user.email)}</strong>. Run <code>flatline setup --origin ${esc(origin())}</code> for Codex or <code>flatline login --origin ${esc(origin())}</code> for CLI access and enter the code from your terminal. Only approve a code you requested.</p>
    <form method="post"><label for="code">Device code</label><input id="code" placeholder="ABCDE-12345" autocomplete="one-time-code" name="code" maxlength="12" required>
    <button name="action" value="approve">Connect CLI →</button></form>
    <h3>Remote MCP</h3><p>Add this URL in your agent and sign in when prompted.</p><code>${esc(origin())}/mcp</code>
    <h3>Connected tools</h3>${grants.map(g=>`<form class="connected" method="post">
    <span>${g.client==="flatline-cli"?"Flatline CLI":"MCP · "+esc(String(g.client).slice(0,8))}<small>Last used ${new Date(Number(g.used)*1000).toUTCString()}</small></span>
    <input type="hidden" name="grant" value="${esc(g.id)}"><button class="plain" name="action" value="revoke">Revoke</button></form>`).join("")||"<p>No active connections.</p>"}
    <form method="post"><button class="plain" name="action" value="logout">Sign out</button></form>`,message);
}
export function GET(req:Request){
  try{ origin(); return show(req); }catch(e){
    if(e instanceof Response && e.status===503){
      const unavailable=page("Account access unavailable","<p>Try again later. You can still read the public documentation and use local recommendations.</p>");
      return new Response(unavailable.body,{status:503,headers:unavailable.headers});
    }
    return failure(e);
  }
}
export async function POST(req:Request){
  try{
    if(req.headers.get("origin")!==origin())return error("invalid_origin",403);
    const url=new URL(req.url), data=await read(req,true), action=field(data,"action");
    if(!["allow","deny","approve","revoke","logout"].includes(action))return error("invalid_request");
    const user=session(req);
    if(!user)return redirect("/connect"+url.search);
    if(action==="logout"){signOut(req);return redirect("/connect",cookie(""));}
    if(action==="approve")approve(user.uid,field(data,"code").trim());
    else if(action==="revoke")db().prepare("DELETE FROM grants WHERE id=? AND uid=?").run(field(data,"grant"),user.uid);
    else if(action==="allow"||action==="deny")return redirect(consent(user.uid,Object.fromEntries(url.searchParams),action==="allow"));
    else return error("invalid_request");
    return redirect("/connect");
  }catch(e){
    if(e instanceof Response && e.status===400) {
      const reason=(await e.clone().json()).error;
      const help:Record<string,string>={invalid_code:"That code is invalid, expired or already used."};
      if(help[reason])return show(req,help[reason]);
    }
    return failure(e);
  }
}
