// Test SMTP sink. Never relay. The recipient and code must be synthetic.
import { createServer } from "node:net";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export async function mailbox(dir){
  const server=createServer(socket=>{
    socket.setEncoding("utf8");
    socket.setTimeout(10000,()=>socket.destroy());
    let input="",recipient="",body=null;
    socket.write("220 localhost ESMTP test\r\n");
    socket.on("error",()=>socket.destroy());
    socket.on("data",chunk=>{
      input+=chunk;
      if(input.length>65536)return socket.destroy();
      while(input.includes("\r\n")){
        const line=input.slice(0,input.indexOf("\r\n"));
        input=input.slice(line.length+2);
        if(body!==null){
          if(line!=="."){
            body+=line+"\n";
            if(body.length>65536)return socket.destroy();
            continue;
          }
          const code=body.match(/verification code is (\d{8})/)?.[1];
          if(!code||!recipient)return socket.end("550 Invalid message\r\n");
          writeFileSync(join(dir,recipient),code,{mode:0o600});
          body=null;
        }else if(line.startsWith("RCPT TO:")){
          recipient=line.match(/<([a-z0-9]+@example\.invalid)>/)?.[1];
          if(!recipient)return socket.end("550 Invalid test recipient\r\n");
        }else if(line==="DATA"){
          body="";
          socket.write("354 Send message\r\n");
          continue;
        }else if(line==="QUIT")return socket.end("221 Bye\r\n");
        socket.write("250 OK\r\n");
      }
    });
  }).listen(0,"127.0.0.1");
  await once(server,"listening");
  return server;
}
