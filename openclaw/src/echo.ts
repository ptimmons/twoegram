// The dev server's binary echo, for A2PROBE's Binary line: can the card
// carry every byte value both ways? Protocol version 2 sends binary
// bodies (docs/ENCRYPTION.md); version 1 never does. Dev server only:
// no gateway answers /a2/echo.
//
//   POST /a2/echo           reply: application/octet-stream
//   POST /a2/echo?t=text    reply: text/plain, to see whether the card
//                           treats the two differently
//
// The reply is the SHA-256 of the body as received (32 bytes), then the
// body as received. The hash shows whether the way up changed anything,
// the bytes after it whether the way down did.

import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

export const ECHO_MAX = 4096;

/** A2PROBE's pattern: 0 to 255, then 255 to 0. */
export function probePattern(): Buffer {
  const b = Buffer.alloc(512);
  for (let i = 0; i < 256; i++) {
    b[i] = i;
    b[511 - i] = i;
  }
  return b;
}

/** The reply's body for what came in. */
export function echoBody(got: Buffer): Buffer {
  return Buffer.concat([createHash("sha256").update(got).digest(), got]);
}

/** A line for the log: the length, and how it compares with the probe's pattern. */
export function describeBody(got: Buffer): string {
  const want = probePattern();
  let note: string;
  if (got.equals(want)) note = "the probe's pattern, intact";
  else {
    let i = 0;
    while (i < got.length && i < want.length && got[i] === want[i]) i++;
    note = i < got.length && i < want.length
      ? `differs from the probe's pattern at byte ${i}: ${got[i]} for ${want[i]}`
      : `the probe's pattern cut short or run long (${got.length} for ${want.length})`;
  }
  return `${got.length} bytes, ${note}`;
}

/** Handles /a2/echo; false for anything else. */
export function handleEcho(req: IncomingMessage, res: ServerResponse, log: (l: string) => void): boolean {
  const url = new URL(req.url ?? "", "http://x");
  if (url.pathname !== "/a2/echo") return false;
  if (req.method !== "POST") {
    res.writeHead(405).end();
    return true;
  }
  const text = url.searchParams.get("t") === "text";
  const chunks: Buffer[] = [];
  let n = 0;
  req.on("data", (c: Buffer) => {
    n += c.length;
    if (n <= ECHO_MAX) chunks.push(c);
  });
  req.on("end", () => {
    if (n > ECHO_MAX) {
      log(`echo: ${n} bytes, more than ${ECHO_MAX}: refused`);
      res.writeHead(413).end();
      return;
    }
    const got = Buffer.concat(chunks);
    log(`echo (${text ? "text/plain" : "octet-stream"}): ${describeBody(got)}`);
    const out = echoBody(got);
    res.writeHead(200, {
      "Content-Type": text ? "text/plain; charset=us-ascii" : "application/octet-stream",
      "Content-Length": out.length,
    });
    res.end(out);
  });
  return true;
}
