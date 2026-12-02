// The dev server's binary echo (src/echo.ts), over real HTTP.

import { createHash } from "node:crypto";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ECHO_MAX, describeBody, handleEcho, probePattern } from "../src/echo.ts";

let http: Server;
let base: string;
let logs: string[];

beforeEach(async () => {
  logs = [];
  http = createServer((req, res) => {
    if (!handleEcho(req, res, (l) => logs.push(l))) res.writeHead(404).end();
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});

afterEach(() => new Promise<void>((r) => http.close(() => r())));

function post(target: string, body: Buffer, method = "POST"): Promise<{ status: number; type?: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const r = request(`${base}${target}`, { method, headers: { "Content-Length": body.length } }, (res) => {
      const c: Buffer[] = [];
      res.on("data", (d: Buffer) => c.push(d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: res.headers["content-type"], body: Buffer.concat(c) }));
    });
    r.on("error", reject);
    r.end(body);
  });
}

describe("/a2/echo", () => {
  it("sends back the hash of the body, then the body", async () => {
    const p = probePattern();
    const r = await post("/a2/echo", p);
    expect(r.status).toBe(200);
    expect(r.type).toBe("application/octet-stream");
    expect(r.body.length).toBe(32 + 512);
    expect(r.body.subarray(0, 32)).toEqual(createHash("sha256").update(p).digest());
    expect(r.body.subarray(32)).toEqual(p);
    expect(logs[0]).toContain("512 bytes, the probe's pattern, intact");
  });

  it("matches the hash A2PROBE carries", () => {
    // a2probe.c's bin_want
    expect(createHash("sha256").update(probePattern()).digest("hex")).toBe(
      "1c7454fdb5783a77693d566de1ea54b3f3ba558f48aae8f782c199c84e355143",
    );
  });

  it("answers as text/plain when asked", async () => {
    const r = await post("/a2/echo?t=text", probePattern());
    expect(r.type).toBe("text/plain; charset=us-ascii");
    expect(r.body.subarray(32)).toEqual(probePattern());
  });

  it("logs where a body differs from the pattern", async () => {
    const p = probePattern();
    p[13] = 10;
    await post("/a2/echo", p);
    expect(logs[0]).toContain("at byte 13: 10 for 13");
    await post("/a2/echo", probePattern().subarray(0, 500));
    expect(logs[1]).toContain("cut short");
  });

  it("refuses GET and big bodies, and leaves other paths alone", async () => {
    expect((await post("/a2/echo", Buffer.alloc(0), "GET")).status).toBe(405);
    expect((await post("/a2/echo", Buffer.alloc(ECHO_MAX + 1))).status).toBe(413);
    expect((await post("/a2/hello", Buffer.alloc(0))).status).toBe(404);
  });

  it("describes an empty body", () => {
    expect(describeBody(Buffer.alloc(0))).toContain("0 bytes");
  });
});
