import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

// Resolve through the pinned development host, not an independently installed Pi.
const mcpEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-mcp"));
const mcpRequire = createRequire(mcpEntry);
const crossSpawnRoot = dirname(mcpRequire.resolve("cross-spawn"));

test("development MCP stdio preserves literal arguments and JSON through the pinned spawn override", async () => {
  const { StdioTransport } = await import(pathToFileURL(mcpEntry).href);
  const args = ['space and 雪', '"quote" \\ tail\\', '& echo NOT_A_COMMAND | ; $(false)', '%PATH% !value! ^', 'line\r\nbreak'];
  const script = `const readline = require('node:readline');
    const lines = readline.createInterface({ input: process.stdin });
    lines.on('line', line => { const msg = JSON.parse(line);
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id,
        result: { args: process.argv.slice(1), text: msg.params.text } }) + '\\n'); });`;
  const transport = new StdioTransport({ command: process.execPath, args: ['-e', script, ...args], inheritEnv: false, env: {}, closeTimeoutMs: 1000 });
  const errors: string[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const text = 'payload \u2028 雪 \n & %PATH%';
  const response = new Promise<unknown>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("MCP fixture timed out")), 10000);
    transport.onMessage((message: unknown) => resolve(message));
    transport.onError((error: Error) => { errors.push(String(error)); reject(error); });
  });
  // Attach a rejection handler before startup, so an early fixture failure is handled.
  void response.catch(() => {});
  try {
    await transport.start();
    await transport.send({ jsonrpc: '2.0', id: 17, method: 'echo', params: { text } });
    assert.deepEqual(await response, { jsonrpc: '2.0', id: 17, result: { args, text } });
    assert.deepEqual(errors, []);
  } finally {
    clearTimeout(timer);
    await transport.close();
  }
});

test("pinned batch escaping rejects separators and neutralizes percent expansion without a Windows process", () => {
  // Pure encoder contract only: this does not establish Windows cmd.exe runtime safety.
  const escape = mcpRequire(join(crossSpawnRoot, "lib/util/escape.js"));
  for (const newline of ['\r', '\n', '\r\n']) {
    assert.throws(() => escape.batchArgument('safe' + newline + '&echo injected'), TypeError);
    assert.throws(() => escape.batchCommand('tool' + newline + '.cmd'), TypeError);
  }
  assert.equal(escape.batchArgument('%PATH% & "雪"'), '"%%cd:~,%PATH%%cd:~,% & ""雪"""');
  assert.equal(escape.batchArgument('tail\\'), '"tail\\\\"');
});
