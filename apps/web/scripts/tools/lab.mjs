// Scriptable local counterpart to the browser. No portal or provider needed.
import { readFileSync } from "node:fs";
import { entry } from "../../src/catalogue/library.ts";
import { model, verify, play } from "../../src/features/lab/model.ts";
import { compile } from "../../src/server/compiler.server.ts";

const [id, file, ...events] = process.argv.slice(2);
try {
  const item = entry(id);
  if (!item) throw Error("Expected a catalogue ID, then --source or a Blood file and optional event names.");
  const m = model(item);
  if (file === "--source") process.stdout.write(m.source);
  else {
    const source = file ? readFileSync(file === "-" ? 0 : file,"utf8") : m.source;
    // A cold Linux toolchain can take longer than the interactive job limit.
    const {version,wasm} = await compile(m,source,{timeout:240_000});
    const result = await verify(m,Buffer.from(wasm,"base64"));
    const trace = play(m,result.table,events);
    console.log(JSON.stringify({id,version,scope:m.scope,...result,trace},null,2));
    if (!result.matches) process.exitCode=1;
  }
} catch (error) {
  console.error(JSON.stringify({id,error:error.message,line:error.line}));
  process.exitCode=2;
}
