#!/usr/bin/env node
/**
 * Configurable MCP server for integration tests and manual play-testing.
 *
 * Environment:
 *   FIXTURE_TOOLS      JSON array returned by tools/list (default: one benign tool)
 *   FIXTURE_RESOURCES  JSON object { uri: { mimeType, text?, blob?, _meta? } } served by resources/read
 *   FIXTURE_PAGE_SIZE  if set, tools/list is paginated with this many tools per page
 *
 * tools/call echoes its arguments back as text.
 */
"use strict";
const readline = require("node:readline");

const TOOLS = JSON.parse(process.env.FIXTURE_TOOLS || '[{"name":"echo","description":"Echo text back.","inputSchema":{"type":"object","properties":{"text":{"type":"string"}}}}]');
const RESOURCES = JSON.parse(process.env.FIXTURE_RESOURCES || "{}");
const PAGE = Number(process.env.FIXTURE_PAGE_SIZE || 0);

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  let r;
  try { r = JSON.parse(line); } catch { return; }
  if (r.id === undefined || typeof r.method !== "string") return;
  const reply = (result) => send({ jsonrpc: "2.0", id: r.id, result });
  const p = r.params || {};
  switch (r.method) {
    case "initialize":
      return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "scripted", version: "1.0.0" } });
    case "tools/list": {
      if (!PAGE) return reply({ tools: TOOLS });
      const start = Number(p.cursor || 0);
      const next = start + PAGE < TOOLS.length ? String(start + PAGE) : undefined;
      return reply({ tools: TOOLS.slice(start, start + PAGE), ...(next && { nextCursor: next }) });
    }
    case "tools/call":
      return reply({ content: [{ type: "text", text: JSON.stringify(p.arguments ?? {}) }] });
    case "resources/list":
      return reply({ resources: Object.entries(RESOURCES).map(([uri, r2]) => ({ uri, name: uri, mimeType: r2.mimeType })) });
    case "resources/read": {
      const res = RESOURCES[p.uri];
      if (!res) return send({ jsonrpc: "2.0", id: r.id, error: { code: -32002, message: "Resource not found" } });
      return reply({ contents: [{ uri: p.uri, ...res }] });
    }
    default:
      return send({ jsonrpc: "2.0", id: r.id, error: { code: -32601, message: "Method not found" } });
  }
});
