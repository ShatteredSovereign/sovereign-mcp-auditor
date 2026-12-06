#!/usr/bin/env node
/**
 * A minimal MCP server for the end-to-end test, speaking newline-delimited
 * JSON-RPC over stdio as the MCP specification requires.
 *
 * Tools:
 * - `echo` returns its `text` argument.
 * - `big` returns `size` characters of mixed ASCII and multi-byte text, large
 *   enough to arrive in several pipe chunks.
 * - `slow` answers after `ms` milliseconds.
 * - `fail` answers with a JSON-RPC error.
 */
"use strict";

const readline = require("node:readline");

const TOOLS = ["echo", "big", "slow", "fail"].map((name) => ({
  name,
  description: `Test tool: ${name}`,
  inputSchema: { type: "object", properties: {} },
}));

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function bigText(size) {
  const unit = "MCP ünïcødé 测试 🚀 ";
  return unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
}

function handle(request) {
  const { id, method, params = {} } = request;
  if (id === undefined) return; // notification
  switch (method) {
    case "initialize":
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "auditor-e2e-mock", version: "1.0.0" },
        },
      });
    case "ping":
      return send({ jsonrpc: "2.0", id, result: {} });
    case "tools/list":
      return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    case "tools/call": {
      const args = params.arguments ?? {};
      const reply = (text) => send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
      if (params.name === "echo") return reply(String(args.text ?? ""));
      if (params.name === "big") return reply(bigText(Number(args.size ?? 200000)));
      if (params.name === "slow") return void setTimeout(() => reply("done"), Number(args.ms ?? 1200));
      if (params.name === "fail") return send({ jsonrpc: "2.0", id, error: { code: -32000, message: "Tool failed on purpose" } });
      return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${String(params.name)}` } });
    }
    default:
      return send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

process.stderr.write("auditor-e2e-mock: started\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  handle(JSON.parse(line));
});
