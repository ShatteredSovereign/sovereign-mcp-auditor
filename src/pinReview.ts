/**
 * @file pinReview.ts
 * @description Tells the user when a server's tool definitions differ from
 * the ones they accepted, and lets them see the difference and accept it.
 *
 * Warnings only: the listing has already reached the client by the time it
 * is checked (the proxy forwards first), so this protects the next step, not
 * the first one. Each distinct changed listing is announced once per window;
 * it stays unaccepted, and is announced again in the next window, until the
 * user accepts it.
 */

import * as vscode from "vscode";
import { DefinitionPins, listingFingerprint, type PinCheck, type ToolChange } from "./definitionPins";
import type { ReadOnlyDocs } from "./readOnlyDocs";
import type { ToolListing } from "./toolCatalog";

const DEFAULT_SHORT_MAX = 60;

/** Reviews tool-definition pin changes and prompts the user in VS Code. */
export class PinReview {
  /** Fingerprints of changed listings already announced in this window, per server. */
  private readonly announced = new Map<string, string>();

  /**
   * @param endpointOf the command line or URL a server is launched with, or "" when unknown
   */
  constructor(
    private readonly pins: DefinitionPins,
    private readonly docs: ReadOnlyDocs,
    private readonly endpointOf: (server: string) => string,
    private readonly onChangeDetected?: (server: string) => void
  ) {}

  /** Check a complete listing against the pin and tell the user about a change. */
  async review(listing: ToolListing): Promise<void> {
    const endpoint = this.endpointOf(listing.server);
    const result = await this.pins.check(listing.server, endpoint, listing.tools);
    if (result.status !== "changed") {
      this.announced.delete(listing.server);
      return;
    }
    const fingerprint = listingFingerprint(endpoint, listing.tools);
    if (this.announced.get(listing.server) === fingerprint) return;
    this.announced.set(listing.server, fingerprint);
    this.onChangeDetected?.(listing.server);
    await this.announce(listing, endpoint, result);
  }

  /** Forget every accepted definition (command). */
  async forgetAll(): Promise<void> {
    await this.pins.forgetAll();
    this.announced.clear();
    void vscode.window.showInformationMessage("Sovereign MCP Auditor: accepted tool definitions forgotten. The next listing from each server is pinned as first seen.");
  }

  private async announce(listing: ToolListing, endpoint: string, change: Extract<PinCheck, { status: "changed" }>): Promise<void> {
    const message = `MCP Auditor: tool definitions from "${forDisplay(listing.server)}" changed since you accepted them (${describe(change)}). The model already sees the new text. Review it before relying on these tools.`;
    const choice = await vscode.window.showWarningMessage(message, "Show Changes", "Accept");
    if (choice === "Show Changes") {
      await this.docs.diff(`Tool definitions: ${forDisplay(listing.server)}`, change.pinnedText, change.currentText, "jsonc");
      const again = await vscode.window.showInformationMessage(`Accept the current tool definitions from "${forDisplay(listing.server)}"?`, "Accept");
      if (again !== "Accept") return;
    } else if (choice !== "Accept") {
      return;
    }
    await this.pins.accept(listing.server, endpoint, listing.tools);
    this.announced.delete(listing.server);
  }
}

/** "2 modified (add: description), 1 added, launch command changed" */
function describe(change: Extract<PinCheck, { status: "changed" }>): string {
  const count = (kind: ToolChange["kind"]) => change.changes.filter((c) => c.kind === kind);
  const parts: string[] = [];
  const modified = count("modified");
  if (modified.length > 0) {
    const shown = modified.slice(0, 3).map((c) => `${forDisplay(c.tool)}: ${c.fields.map(forDisplay).join(", ")}`).join("; ");
    parts.push(`${modified.length} modified (${shown}${modified.length > 3 ? "; …" : ""})`);
  }
  if (count("added").length > 0) parts.push(`${count("added").length} added`);
  if (count("removed").length > 0) parts.push(`${count("removed").length} removed`);
  if (change.endpointChanged) parts.push("launch command changed");
  return parts.join(", ");
}

/**
 * Server-chosen names go into notification text. Control, bidi and zero-width
 * characters are replaced so a name cannot reorder or hide the surrounding
 * words, and length is capped.
 */
function forDisplay(name: string): string {
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  const cleaned = name.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]|[\u{e0000}-\u{e007f}]/gu, "\ufffd");
  return cleaned.length > DEFAULT_SHORT_MAX ? `${cleaned.slice(0, DEFAULT_SHORT_MAX - 1)}…` : cleaned;
}
