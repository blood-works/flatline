import { emailCode, verifiedEmail } from "./email.server";
import { createHash, randomBytes } from "node:crypto";
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { cookieValue, db, error, failure, field, json, limit, origin, prune, read, startSession } from "./access.server";

const ttl = 180;
const now = () => Math.floor(Date.now()/1000);
const digest = (id:string) => createHash("sha256").update(id).digest("base64url");
const secure = () => origin().startsWith("https:");
const nonceName = () => secure() ? "__Host-fl_challenge" : "fl_local_challenge";
const binding = (value:string) => nonceName()+"="+value+"; HttpOnly; Path=/; SameSite=Strict; Max-Age="+ttl+(secure()?"; Secure":"");

interface Ceremony {
  kind:"signup"|"login";
  challenge:string;
  email:string;
  verified_at:number;
  handle:string;
  company:string|null;
}

async function begin(req:Request,data:Record<string,unknown>, rpID:string){
  const kind=field(data,"kind");
  if(kind!=="signup" && kind!=="login")throw error("invalid_request");
  if(data.company!==undefined && typeof data.company!=="string")throw error("invalid_company");
  const company=field(data,"company").trim();
  if(company.length>120 || /[\u0000-\u001f\u007f]/.test(company))throw error("invalid_company");
  limit("passkey-options",180);
  prune();
  const id=randomBytes(32).toString("base64url");
  const email=kind==="signup"?verifiedEmail(req,data):"";
  const verifiedAt=now();
  const handle=randomBytes(32);
  const options=kind==="signup"
    ? await generateRegistrationOptions({
        rpName:"Flatline",rpID,userID:new Uint8Array(handle),userName:email,userDisplayName:company||email,
        timeout:120000,attestationType:"none",preferredAuthenticatorType:"localDevice",supportedAlgorithmIDs:[-7,-257],
        authenticatorSelection:{residentKey:"required",userVerification:"required"},
      })
    : await generateAuthenticationOptions({rpID,timeout:120000,userVerification:"required"});
  db().prepare("INSERT INTO ceremonies VALUES(?,?,?,?,?,?,?,?)")
    .run(digest(id),kind,options.challenge,handle.toString("base64url"),email,kind==="signup"&&company?company:null,verifiedAt,now()+ttl);
  return json(options,200,{"set-cookie":binding(id)});
}

async function finish(req:Request, data:Record<string,unknown>, expectedRPID:string){
  limit("passkey-verify",180);
  // Consume even a failed attempt. The cookie and WebAuthn challenge are both required.
  const row=db().prepare("DELETE FROM ceremonies WHERE id=? AND expires>? RETURNING *")
    .get(digest(cookieValue(req,nonceName())),now()) as unknown as Ceremony|undefined;
  if(!row)throw error("challenge_expired");
  const expected={expectedChallenge:row.challenge,expectedOrigin:origin(),expectedRPID,requireUserVerification:true};
  const invalid=()=>error("verification_failed",401);
  let uid:number;
  if(row.kind==="signup"){
    const response=data.credential as RegistrationResponseJSON;
    const result=await verifyRegistrationResponse({...expected,response,requireUserPresence:true,supportedAlgorithmIDs:[-7,-257]}).catch(()=>{throw invalid();});
    if(!result.verified || !result.registrationInfo.userVerified)throw invalid();
    const {credential}=result.registrationInfo;
    const inserted=db().prepare("INSERT OR IGNORE INTO users(email,email_verified_at,company,handle,credential,public_key,counter) VALUES(?,?,?,?,?,?,?)")
      .run(row.email,row.verified_at,row.company,row.handle,credential.id,credential.publicKey,credential.counter);
    if(!inserted.changes)throw error("credential_already_registered",409);
    uid=Number(inserted.lastInsertRowid);
  }else{
    const response=data.credential as AuthenticationResponseJSON;
    if(typeof response?.id!=="string" || typeof response.response?.userHandle!=="string")throw invalid();
    const user=db().prepare("SELECT id,public_key,counter FROM users WHERE credential=? AND handle=?")
      .get(response.id,response.response.userHandle);
    if(!user)throw invalid();
    const result=await verifyAuthenticationResponse({
      ...expected,response,credential:{id:response.id,publicKey:new Uint8Array(user.public_key as Uint8Array),counter:Number(user.counter)}
    }).catch(()=>{throw invalid();});
    if(!result.verified || !result.authenticationInfo.userVerified)throw invalid();
    uid=Number(user.id);
    const saved=db().prepare("UPDATE users SET counter=? WHERE id=? AND counter=?")
      .run(result.authenticationInfo.newCounter,uid,user.counter);
    if(!saved.changes)throw invalid();
  }
  return json({verified:true},200,{"set-cookie":startSession(uid)});
}

export async function passkeys(req:Request,step:string){
  try {
    const base=origin();
    if(req.headers.get("origin")!==base)throw error("invalid_origin",403);
    const rpID=new URL(base).hostname;
    const data=await read(req);
    if(step==="email")return await emailCode(req,data);
    return step==="options"?await begin(req,data,rpID):await finish(req,data,rpID);
  }catch(e){return failure(e);}
}
