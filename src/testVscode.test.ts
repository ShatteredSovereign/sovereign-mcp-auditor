/**
 * The vscode fake is reached by production code through the `vscode` alias in
 * vitest.config.mts (`import * as vscode from "vscode"`), which the unused-export
 * scan cannot follow. Importing each member here by name records that use, and
 * checks that the alias really resolves to this fake.
 */
import { describe, expect, it } from "vitest";
import * as vscode from "vscode";
import { commands, env, languages, Uri, ViewColumn, window, workspace } from "./testVscode";

const aliased = vscode as unknown as Record<string, unknown>;

describe("vscode test fake", () => {
  it.each([
    ["commands", commands],
    ["env", env],
    ["Uri", Uri],
    ["window", window],
    ["ViewColumn", ViewColumn],
    ["workspace", workspace],
    ["languages", languages],
  ])("exposes %s through the vscode alias", (name, member) => {
    expect(aliased[name]).toBe(member);
  });
});
