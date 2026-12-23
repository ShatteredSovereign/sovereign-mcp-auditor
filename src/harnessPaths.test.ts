import { describe, expect, it } from "vitest";
import {
  claudeCodeManagedDir,
  claudeCodeUserConfigPath,
  devinUserConfigPath,
  grokUserConfigPath,
  hermesConfigPath,
  openClawConfigPath,
  windsurfConfigPaths,
} from "./harnessPaths";

const linux = { platform: "linux" as const, home: "/home/u" };
const mac = { platform: "darwin" as const, home: "/Users/u" };
const win = { platform: "win32" as const, home: "C:\\Users\\u", appData: "C:\\Users\\u\\AppData\\Roaming" };

describe("Claude Code paths", () => {
  it("puts ~/.claude.json in the home folder, or in CLAUDE_CONFIG_DIR when set", () => {
    expect(claudeCodeUserConfigPath(linux)).toBe("/home/u/.claude.json");
    expect(claudeCodeUserConfigPath(win)).toBe("C:\\Users\\u\\.claude.json");
    expect(claudeCodeUserConfigPath({ ...linux, env: { CLAUDE_CONFIG_DIR: "/srv/claude" } })).toBe("/srv/claude/.claude.json");
    expect(claudeCodeUserConfigPath({ ...linux, env: { CLAUDE_CONFIG_DIR: "~/alt" } })).toBe("/home/u/alt/.claude.json");
    expect(claudeCodeUserConfigPath({ ...linux, env: { CLAUDE_CONFIG_DIR: "   " } })).toBe("/home/u/.claude.json");
  });

  it("uses the documented managed system directory on each OS", () => {
    expect(claudeCodeManagedDir("linux")).toBe("/etc/claude-code");
    expect(claudeCodeManagedDir("darwin")).toBe("/Library/Application Support/ClaudeCode");
    expect(claudeCodeManagedDir("win32")).toBe("C:\\Program Files\\ClaudeCode");
  });
});

describe("Windsurf and Devin paths", () => {
  it("reads every Windsurf channel under ~/.codeium on every OS", () => {
    expect(windsurfConfigPaths(mac).map((p) => p.filePath)).toEqual([
      "/Users/u/.codeium/windsurf/mcp_config.json",
      "/Users/u/.codeium/windsurf-next/mcp_config.json",
      "/Users/u/.codeium/windsurf-insiders/mcp_config.json",
    ]);
    expect(windsurfConfigPaths(win)[0]?.filePath).toBe("C:\\Users\\u\\.codeium\\windsurf\\mcp_config.json");
  });

  it("puts Devin's user file in ~/.config/devin, or %APPDATA%\\devin on Windows", () => {
    expect(devinUserConfigPath(linux)).toBe("/home/u/.config/devin/mcp_config.json");
    expect(devinUserConfigPath(mac)).toBe("/Users/u/.config/devin/mcp_config.json");
    expect(devinUserConfigPath(win)).toBe("C:\\Users\\u\\AppData\\Roaming\\devin\\mcp_config.json");
  });
});

describe("OpenClaw path", () => {
  it("defaults to ~/.openclaw/openclaw.json", () => {
    expect(openClawConfigPath(linux)).toBe("/home/u/.openclaw/openclaw.json");
    expect(openClawConfigPath(win)).toBe("C:\\Users\\u\\.openclaw\\openclaw.json");
  });

  it("follows OPENCLAW_CONFIG_PATH, then OPENCLAW_STATE_DIR, then OPENCLAW_HOME", () => {
    const env = { OPENCLAW_CONFIG_PATH: "/etc/oc.json", OPENCLAW_STATE_DIR: "/state", OPENCLAW_HOME: "/oh" };
    expect(openClawConfigPath({ ...linux, env })).toBe("/etc/oc.json");
    expect(openClawConfigPath({ ...linux, env: { ...env, OPENCLAW_CONFIG_PATH: undefined } })).toBe("/state/openclaw.json");
    expect(openClawConfigPath({ ...linux, env: { OPENCLAW_HOME: "/oh" } })).toBe("/oh/.openclaw/openclaw.json");
  });

  it("treats blank, 'undefined' and 'null' as unset, as OpenClaw does", () => {
    expect(openClawConfigPath({ ...linux, env: { OPENCLAW_CONFIG_PATH: "undefined", OPENCLAW_STATE_DIR: "null", OPENCLAW_HOME: " " } })).toBe("/home/u/.openclaw/openclaw.json");
  });
});

describe("Hermes Agent path", () => {
  it("defaults to ~/.hermes, or %LOCALAPPDATA%\\hermes on Windows", () => {
    expect(hermesConfigPath(linux)).toBe("/home/u/.hermes/config.yaml");
    expect(hermesConfigPath(mac)).toBe("/Users/u/.hermes/config.yaml");
    expect(hermesConfigPath({ ...win, env: { LOCALAPPDATA: "D:\\Local" } })).toBe("D:\\Local\\hermes\\config.yaml");
    expect(hermesConfigPath(win)).toBe("C:\\Users\\u\\AppData\\Local\\hermes\\config.yaml");
  });

  it("follows HERMES_HOME, expanding a leading ~", () => {
    expect(hermesConfigPath({ ...linux, env: { HERMES_HOME: "/opt/hermes" } })).toBe("/opt/hermes/config.yaml");
    expect(hermesConfigPath({ ...linux, env: { HERMES_HOME: "~/.hermes/profiles/work" } })).toBe("/home/u/.hermes/profiles/work/config.yaml");
  });
});

describe("Grok Build path", () => {
  it("defaults to ~/.grok/config.toml on every OS", () => {
    expect(grokUserConfigPath(linux)).toBe("/home/u/.grok/config.toml");
    expect(grokUserConfigPath(mac)).toBe("/Users/u/.grok/config.toml");
    expect(grokUserConfigPath(win)).toBe("C:\\Users\\u\\.grok\\config.toml");
  });

  it("follows GROK_HOME, expanding a leading ~, and ignores a blank value", () => {
    expect(grokUserConfigPath({ ...linux, env: { GROK_HOME: "/opt/grok" } })).toBe("/opt/grok/config.toml");
    expect(grokUserConfigPath({ ...linux, env: { GROK_HOME: "~/alt-grok" } })).toBe("/home/u/alt-grok/config.toml");
    expect(grokUserConfigPath({ ...linux, env: { GROK_HOME: "  " } })).toBe("/home/u/.grok/config.toml");
  });
});
