// Disposable WebAuthn fixture for isolated HTTP tests. No grant or verification bypass.
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { randomBytes, generateKeyPairSync, createHash, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { pathToFileURL } from "node:url";

const sha = data => createHash("sha256").update(data).digest();
const encode = data => Buffer.from(data).toString("base64url");
const decode = data => Buffer.from(data,"base64url");

const address=()=>randomBytes(12).toString("hex")+"@example.invalid";
const delivered=email=>readFileSync(join(process.env.FLATLINE_TEST_INBOX,email),"utf8");
export async function verifyMail(base,email=address()){
  const res=await fetch(base+"/api/access/email",{method:"POST",headers:{origin:base,"content-type":"application/json"},
    body:JSON.stringify({email})});
  assert.equal(res.status,200);
  assert.deepEqual(await res.json(),{sent:true});
  return {cookie:res.headers.get("set-cookie").split(";")[0],code:delivered(email),email};
}
export function authenticator(base){
  assert.match(base,/^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
  const rp=sha(new URL(base).hostname);
  const {publicKey,privateKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
  const {x,y}=publicKey.export({format:"jwk"});
  const key=isoCBOR.encode(new Map([[1,2],[3,-7],[-1,1],[-2,decode(x)],[-3,decode(y)]]));
  const credentialId=randomBytes(32);
  const id=encode(credentialId);
  let userHandle;
  async function begin(kind,company,email){
    const pending=kind==="signup"?await verifyMail(base,email):{};
    const res=await fetch(base+"/api/access/options",{method:"POST",
      headers:{origin:base,cookie:pending.cookie||"","content-type":"application/json"},body:JSON.stringify({kind,company,code:pending.code})});
    assert.equal(res.status,200);
    const cookie=res.headers.get("set-cookie").split(";")[0];
    const opts=await res.json();
    assert.equal((opts.authenticatorSelection??opts).userVerification,"required");
    if(kind==="signup"){
      assert.equal(opts.authenticatorSelection.residentKey,"required");
      assert.equal(opts.user.name,pending.email);
      userHandle=opts.user.id;
    }
    return async function finish(flags){
      return fetch(base+"/api/access/verify",{method:"POST",
        headers:{origin:base,cookie,"content-type":"application/json"},
        body:JSON.stringify({credential:reply(kind,opts.challenge,flags)})});
    };
  }
  function reply(kind,challenge,{uv=true,origin=base,counter=1,badSignature=false}={}){
      const signup=kind==="signup";
      const client=Buffer.from(JSON.stringify({type:signup?"webauthn.create":"webauthn.get",origin,challenge}));
      const flags=1+(uv?4:0)+(signup?64:0);
      const auth=Buffer.concat([rp,Buffer.from([flags,0,0,0,signup?0:counter])]);
      const response={clientDataJSON:encode(client)};
      if(signup){
        const authData=Buffer.concat([auth,Buffer.alloc(16),Buffer.from([0,32]),credentialId,key]);
        response.attestationObject=encode(isoCBOR.encode(new Map([["fmt","none"],["attStmt",new Map()],["authData",authData]])));
      }else{
        response.userHandle=userHandle;
        response.authenticatorData=encode(auth);
        response.signature=encode(sign("sha256",Buffer.concat([auth,sha(badSignature?"wrong":client)]),privateKey));
      }
      return {id,rawId:id,type:"public-key",response,clientExtensionResults:{}};
  }
  begin.browserKey = (kind,options) => {
    if(kind==="signup")userHandle=encode(options.user.id);
    const key=reply(kind,encode(options.challenge));
    return {...key,rawId:decode(key.rawId),getClientExtensionResults:()=>({}),
      response:Object.fromEntries(Object.entries(key.response).map(([k,v])=>[k,decode(v)]))};
  }
  return begin;
}
// Exercise the shipped browser script against the real server with a test-only navigator.
export async function testBrowserScript(base){
  const fixture=authenticator(base);
  const script=readFileSync(new URL("../../../public/passkey.js",import.meta.url),"utf8");
  for(const kind of ["signup","login"]){
    let submit,cookie="",reload=false;
    const alert={}, button={};
    const email=address();
    const form={dataset:{kind},elements:{email:{value:email},company:{value:""},code:{focus(){}}},querySelector:s=>s==="button"?button:alert,
      addEventListener:(event,fn)=>{assert.equal(event,"submit");submit=fn;}};
    runInNewContext(script,{
      document:{getElementById:()=>form},window:{isSecureContext:true,PublicKeyCredential:{},location:{reload:()=>reload=true}},
      navigator:{credentials:{create:({publicKey})=>fixture.browserKey("signup",publicKey),
        get:({publicKey})=>fixture.browserKey("login",publicKey)}},
      atob,btoa,fetch:async(path,init)=>{
        const res=await fetch(base+path,{...init,headers:{...init.headers,origin:base,cookie}});
        cookie=res.headers.get("set-cookie")?.split(";")[0]??"";
        return res;
      }
    });
    if(kind==="signup"){
      await submit({preventDefault(){}});
      assert.match(button.textContent,/Verify email/);
      form.elements.code.value=delivered(email);
      await submit({preventDefault(){}});
      assert.match(button.textContent,/Create passkey/);
    }
    await submit({preventDefault(){}});
    assert.ok(reload,alert.textContent);
    assert.match(await (await fetch(base+"/connect",{headers:{cookie}})).text(),/Connect your tools/);
  }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const enroll=await authenticator(process.env.FLATLINE_ORIGIN)("signup");
  const verified=await enroll();
  assert.equal(verified.status,200);
  // Pass the disposable cookie only to the parent acceptance runner over a pipe.
  process.stdout.write(verified.headers.get("set-cookie").split(";")[0]);
}
