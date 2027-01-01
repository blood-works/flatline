#!/usr/bin/env bun
/** Exercise Codex MCP server registration and tool calls in an isolated CODEX_HOME. */
import { realpathSync } from "node:fs";
import { join } from "node:path";

function assert(cond: unknown, msg?: string): asserts cond {
  if (!cond) {
    throw new Error(msg ? `Assertion failed: ${msg}` : "Assertion failed");
  }
}

const codexHome = process.env.CODEX_HOME;
assert(codexHome, "CODEX_HOME must be set");
assert(
  realpathSync(codexHome) === join(process.cwd(), "codex-home"),
  "CODEX_HOME must point to ./codex-home",
);

class LineReader {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private decoder = new TextDecoder();
  private buffer = "";

  constructor(stream: ReadableStream<Uint8Array>) {
    this.reader = stream.getReader();
  }

  async readLine(): Promise<string | null> {
    while (true) {
      const nl = this.buffer.indexOf("\n");
      if (nl >= 0) {
        const line = this.buffer.slice(0, nl);
        this.buffer = this.buffer.slice(nl + 1);
        return line;
      }
      const { value, done } = await this.reader.read();
      if (done) {
        if (this.buffer.length > 0) {
          const rest = this.buffer;
          this.buffer = "";
          return rest;
        }
        return null;
      }
      this.buffer += this.decoder.decode(value, { stream: true });
    }
  }
}

const proc = Bun.spawn(["codex", "app-server"], {
  stdin: "pipe",
  stdout: "pipe",
  stderr: Bun.file("test.log"),
});

const watch = setTimeout(() => {
  try {
    proc.kill();
  } catch {
    // Already exited.
  }
}, 24_000);

const lines = new LineReader(proc.stdout);

async function request(
  method: string,
  params: Record<string, unknown>,
  id?: number,
): Promise<Record<string, unknown> | undefined> {
  const msg: Record<string, unknown> = { jsonrpc: "2.0", method, params };
  if (id !== undefined) msg.id = id;
  proc.stdin.write(JSON.stringify(msg) + "\n");
  await proc.stdin.flush();
  if (id === undefined) return undefined;
  while (true) {
    const line = await lines.readLine();
    if (line === null) break;
    const reply = JSON.parse(line) as Record<string, unknown>;
    if (reply.id === id && !("method" in reply)) {
      if ("error" in reply) {
        throw new Error(JSON.stringify(reply.error));
      }
      return reply.result as Record<string, unknown>;
    }
  }
  throw new Error("No response");
}

try {
  await request(
    "initialize",
    {
      clientInfo: { name: "probe", version: "1" },
      capabilities: { experimentalApi: true },
    },
    1,
  );
  await request("initialized", {});
  const started = (await request(
    "thread/start",
    {
      cwd: process.cwd(),
      ephemeral: true,
      approvalPolicy: "never",
      sandbox: "read-only",
    },
    2,
  )) as { thread: { id: string } };
  const tid = started.thread.id;
  const tools = (await request(
    "mcpServerStatus/list",
    { threadId: tid, serverName: "flatline" },
    3,
  )) as { data: Array<{ runtimeStatus: string; tools: Record<string, unknown> }> };
  console.log(JSON.stringify(tools).slice(0, 690));
  assert(
    tools.data[0]?.runtimeStatus === "connected" && "get_pattern" in (tools.data[0]?.tools ?? {}),
    "Expected connected flatline MCP server exposing get_pattern",
  );

  for (const [idx, key] of ["resilience.backoff", "unknown"].entries()) {
    const reqId = idx + 4;
    const call = (await request(
      "mcpServer/tool/call",
      {
        server: "flatline",
        tool: "get_pattern",
        threadId: tid,
        arguments: { id: key },
      },
      reqId,
    )) as { structuredContent?: { id?: string }; isError?: boolean };
    const rendered = JSON.stringify(call);
    console.log(rendered.slice(0, 640));
    if (reqId === 4) {
      assert(call.structuredContent?.id === "resilience.backoff");
    } else {
      assert(call.isError && rendered.includes("invalid_query_or_unknown_record"));
    }
  }
} finally {
  clearTimeout(watch);
  try {
    proc.kill("SIGTERM");
  } catch {
    // Already exited.
  }
  await Promise.race([proc.exited, Bun.sleep(6_000)]);
}
