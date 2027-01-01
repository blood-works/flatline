import { createHash, randomBytes, randomInt } from "node:crypto";
import { createTransport } from "nodemailer";
import { cookieValue, db, error, field, json, limit, origin, prune } from "./access.server";

const hash=(text:string)=>createHash("sha256").update(text).digest("base64url");
const secure=()=>origin().startsWith("https:");
const cookieName=()=>secure()?"__Host-fl_mail":"fl_local_mail";
const now=()=>Math.floor(Date.now()/1000);
const mailbox=/^[a-z0-9_+%'-]+(?:\.[a-z0-9_+%'-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

async function send(email:string,code:string){
  const env=process.env;
  // Only the isolated loopback suite uses an unauthenticated SMTP sink.
  const fixture=!secure() && !!env.FLATLINE_TEST_SMTP_PORT && email.endsWith("@example.invalid");
  const host=fixture?"127.0.0.1":env.FLATLINE_SMTP_HOST;
  const port=Number(fixture?env.FLATLINE_TEST_SMTP_PORT:env.FLATLINE_SMTP_PORT||465);
  const user=env.FLATLINE_SMTP_USER, pass=env.FLATLINE_SMTP_PASSWORD;
  const from=fixture?"accounts@example.invalid":env.FLATLINE_SMTP_FROM;
  if(!host || !from || !mailbox.test(from) || !Number.isInteger(port) || port<1 || port>65535 ||
      (!fixture && (!user||!pass)))throw error("email_unavailable",503);
  const transport=createTransport({
    host,port,secure:!fixture && port===465,requireTLS:!fixture,ignoreTLS:fixture,
    auth:fixture?undefined:{user,pass},tls:{minVersion:"TLSv1.2",rejectUnauthorized:true},
    connectionTimeout:8000,greetingTimeout:8000,socketTimeout:12000,
    disableFileAccess:true,disableUrlAccess:true,
  });
  try{
    await transport.sendMail({from,to:email,subject:"Verify your Flatline email",
      text:`Your Flatline verification code is ${code}.\n\nEnter it in the signup tab at ${origin()} within ten minutes. Never share it. This code cannot sign you in or recover an account.\n\nIf you did not start signup, ignore this message.`});
  }finally{transport.close();}
}

export async function emailCode(req:Request,data:Record<string,unknown>){
  const email=field(data,"email").trim().toLowerCase();
  if(email.length>254 || email.split("@")[0].length>64 || !mailbox.test(email))throw error("invalid_email");
  limit("mail-global",60);
  limit("mail:"+email,3,600);
  prune();
  const binding=randomBytes(32).toString("base64url");
  const code=String(randomInt(100000000)).padStart(8,"0");
  const previous=hash(cookieValue(req,cookieName()));
  await send(email,code);
  db().prepare("DELETE FROM email_codes WHERE id=?").run(previous);
  db().prepare("INSERT INTO email_codes(id,email,digest,expires) VALUES(?,?,?,?)")
    .run(hash(binding),email,hash(binding+"."+code),now()+600);
  return json({sent:true},200,{"set-cookie":cookieName()+"="+binding+
    "; Path=/; HttpOnly; SameSite=Strict; Max-Age=600"+(secure()?"; Secure":"")});
}

export function verifiedEmail(req:Request,data:Record<string,unknown>){
  const binding=cookieValue(req,cookieName());
  const code=field(data,"code").trim();
  const id=hash(binding);
  const attempt=db().prepare("UPDATE email_codes SET attempts=attempts+1 WHERE id=? AND expires>? AND attempts<5 RETURNING digest,email")
    .get(id,now());
  if(!attempt || attempt.digest!==hash(binding+"."+code) || !/^\d{8}$/.test(code))throw error("invalid_code");
  if(!db().prepare("DELETE FROM email_codes WHERE id=?").run(id).changes)throw error("invalid_code");
  const email=String(attempt.email);
  if(db().prepare("SELECT 1 FROM users WHERE email=?").get(email))throw error("already_registered",409);
  return email;
}
