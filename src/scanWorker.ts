/**
 * @file scanWorker.ts
 * @description Worker-thread entry point for static analysis (see
 * sourceScanner.ts). It scans one server's source per message and replies with
 * the result, so a slow or huge source never blocks the editor's extension
 * host or the CLI's event loop, and a stuck scan can be stopped from outside.
 */

import { parentPort } from "worker_threads";
import { analyzeServerSource } from "./staticAnalyzer";
import type { ScanReply, ScanRequest } from "./sourceScanner";

const port = parentPort;
if (port) {
  port.on("message", (request: ScanRequest) => {
    let reply: ScanReply;
    try {
      reply = { id: request.id, result: analyzeServerSource(request.serverName, request.sourcePath) };
    } catch (err) {
      reply = { id: request.id, error: err instanceof Error ? err.message : String(err) };
    }
    port.postMessage(reply);
  });
}
