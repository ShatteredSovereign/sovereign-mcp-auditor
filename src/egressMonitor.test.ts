import { afterEach, describe, expect, it } from "vitest";
import {
  getEgressEventsForServer,
  listConnections,
  getEgressState,
  isLocalAddress,
  parseLsof,
  parseNetstat,
  parseSs,
  pollOnce,
  startEgressMonitoring,
  stopEgressMonitoring,
  registerServerPid,
  resetEgressState,
  unregisterServerPid,
} from "./egressMonitor";

afterEach(() => resetEgressState());

describe("isLocalAddress", () => {
  it.each([
    "127.0.0.1", "127.8.9.1", "::1", "localhost", "0.0.0.0",
    "10.0.0.5", "192.168.1.20", "169.254.10.1",
    "172.16.0.1", "172.20.5.5", "172.31.255.255",
    "fd12:3456::1", "fc00::1", "fe80::1", "[::1]", "::ffff:10.1.2.3",
  ])("treats %s as local", (address) => {
    expect(isLocalAddress(address)).toBe(true);
  });

  it.each([
    "8.8.8.8", "93.184.216.34", "172.15.0.1", "172.32.0.1", "172.255.0.1",
    "2606:4700::1111", "[2606:4700::1111]", "::ffff:8.8.8.8", "example.com",
  ])("treats %s as external", (address) => {
    expect(isLocalAddress(address)).toBe(false);
  });
});

describe("server pid registry", () => {
  it("registers and unregisters the real server process id by name", () => {
    registerServerPid("files", 4242);
    registerServerPid("db", 4343);
    expect([...getEgressState().monitoredPids]).toEqual([["files", 4242], ["db", 4343]]);

    unregisterServerPid("files");
    expect([...getEgressState().monitoredPids]).toEqual([["db", 4343]]);
  });

  it("re-registering a server replaces its pid", () => {
    registerServerPid("files", 1);
    registerServerPid("files", 2);
    expect(getEgressState().monitoredPids.get("files")).toBe(2);
  });
});

describe("connection listing parsers", () => {
  it("reads ss, including sockets shared by several processes", () => {
    const out = [
      "State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process",
      'ESTAB  0      0      10.0.0.2:51234      93.184.216.34:443 users:(("node",pid=101,fd=21),("node",pid=102,fd=21))',
      'ESTAB  0      0      [::1]:40000         [::1]:8080         users:(("node",pid=103,fd=5))',
      "LISTEN 0      511    0.0.0.0:80          0.0.0.0:*",
    ].join("\n");
    expect(parseSs(out)).toEqual([
      { pid: 101, remote: "93.184.216.34", port: 443, proto: "tcp" },
      { pid: 102, remote: "93.184.216.34", port: 443, proto: "tcp" },
      { pid: 103, remote: "[::1]", port: 8080, proto: "tcp" },
    ]);
  });

  it("reads lsof and netstat", () => {
    const lsof = [
      "COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME",
      "node    201 me   21u IPv4 0x1    0t0      TCP  10.0.0.2:51234->93.184.216.34:443 (ESTABLISHED)",
    ].join("\n");
    expect(parseLsof(lsof)).toEqual([{ pid: 201, remote: "93.184.216.34", port: 443, proto: "tcp" }]);
    const netstat = [
      "Active Connections",
      "",
      "  Proto  Local Address          Foreign Address        State           PID",
      "  TCP    10.0.0.2:51234         93.184.216.34:443      ESTABLISHED     301",
      "  TCP    [::1]:5000             [::1]:51000            ESTABLISHED     302",
      "  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       4",
    ].join("\r\n");
    expect(parseNetstat(netstat)).toEqual([
      { pid: 301, remote: "93.184.216.34", port: 443, proto: "tcp" },
      { pid: 302, remote: "[::1]", port: 51000, proto: "tcp" },
    ]);
  });
});

describe("pollOnce", () => {
  const flagged: string[] = [];
  const sources = {
    connections: async () => [
      { pid: 500, remote: "93.184.216.34", port: 443, proto: "tcp" as const },
      { pid: 502, remote: "1.1.1.1", port: 443, proto: "tcp" as const },
      { pid: 503, remote: "8.8.4.4", port: 443, proto: "tcp" as const },
      { pid: 502, remote: "127.0.0.1", port: 9000, proto: "tcp" as const },
    ],
    processes: async () => [
      { pid: 500, ppid: 1 },
      { pid: 501, ppid: 500 },
      { pid: 502, ppid: 501 },
      { pid: 503, ppid: 1 },
    ],
  };

  afterEach(() => {
    stopEgressMonitoring();
    flagged.length = 0;
  });

  it("flags external connections of the server and of its descendants, not of other processes", async () => {
    startEgressMonitoring((e) => flagged.push(`${e.serverName} ${e.pid} ${e.remoteAddress} ${e.viaChild ? "child" : "self"}`), 60_000);
    registerServerPid("files", 500);

    await pollOnce(sources);
    await pollOnce(sources); // the same connections again are not reported twice

    expect(flagged).toEqual(["files 500 93.184.216.34 self", "files 502 1.1.1.1 child"]);
    expect(getEgressEventsForServer("files")[1]?.reason).toContain("child process 502");
  });

  it("still matches the server's own pid when the process table cannot be read", async () => {
    startEgressMonitoring((e) => flagged.push(`${e.pid}`), 60_000);
    registerServerPid("files", 500);
    await pollOnce({ ...sources, processes: async () => { throw new Error("no ps"); } });
    expect(flagged).toEqual(["500"]);
  });

  it("records an unreadable connection table once per failure streak instead of seeing no connections", async () => {
    const seen: string[] = [];
    startEgressMonitoring((e) => seen.push(e.monitorUnavailable ? "unavailable" : String(e.pid)), 60_000);
    registerServerPid("files", 500);
    const failing = { ...sources, connections: async (): Promise<never> => { throw new Error("spawn ss ENOENT"); } };

    await pollOnce(failing);
    await pollOnce(failing);
    expect(seen).toEqual(["unavailable"]);
    const [event] = getEgressState().events;
    expect(event).toMatchObject({ monitorUnavailable: true, verdict: "flagged" });
    expect(event?.reason).toContain("spawn ss ENOENT");
    expect([...getEgressState().flaggedServers]).toEqual([]);

    await pollOnce(sources); // a successful poll ends the streak
    await pollOnce(failing);
    expect(seen).toEqual(["unavailable", "500", "502", "unavailable"]);
  });
});

describe("listConnections", () => {
  it("lists connections on this platform", async () => {
    expect(Array.isArray(await listConnections())).toBe(true);
  });

  it.runIf(process.platform === "linux")("rejects instead of returning no connections when ss cannot run", async () => {
    const pathBefore = process.env["PATH"];
    process.env["PATH"] = "/nonexistent-sovereign-test-path";
    try {
      await expect(listConnections("linux")).rejects.toThrow();
    } finally {
      process.env["PATH"] = pathBefore;
    }
  });
});
