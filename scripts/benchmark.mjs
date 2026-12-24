#!/usr/bin/env node
/**
 * Reproducible throughput benchmark for sovereign-mcp-auditor parsers & scanners.
 */
import { performance } from "node:perf_hooks";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { lintListings } = require("../out/definitionLint.js");
const { scanSource } = require("../out/staticAnalyzer.js");
const { parseTomlSubset } = require("../out/tomlSubset.js");

const SAMPLE_TOOLS = Array.from({ length: 50 }, (_, i) => ({
  name: "tool_" + i,
  description: "Read workspace file " + i + " and return its UTF-8 contents safely.",
  inputSchema: { type: "object", properties: { path: { type: "string" } } },
}));

const SAMPLE_SOURCE = "const fs = require('node:fs');\nexport function read(p) { return fs.readFileSync(p, 'utf8'); }\n".repeat(40);
const SAMPLE_TOML = Array.from({ length: 30 }, (_, i) => `[mcp_servers.demo_${i}]\ncommand = "node"\nargs = ["server.js", "--port", "3000"]\n`).join("\n");

function bench(name, iterations, fn) {
  for (let i = 0; i < 5; i++) fn();
  const start = performance.now();
  for (let i = 0; i < iterations; i++) fn();
  const elapsedMs = performance.now() - start;
  const opsPerSec = Math.round((iterations / elapsedMs) * 1000);
  console.log(`${name}: ${elapsedMs.toFixed(2)} ms (${opsPerSec} ops/s)`);
}

bench("lintListings(50 tools)", 200, () => lintListings([{ server: "bench", tools: SAMPLE_TOOLS }]));
bench("scanSource(80 lines)", 500, () => scanSource(SAMPLE_SOURCE, "server.ts", "server.ts"));
bench("parseToml(90 lines)", 500, () => parseTomlSubset(SAMPLE_TOML));
