# Encryption (protocol version 2)

**Status: a proposal, 2026-12-01. Nothing here is built.** It is our own
construction from standard parts, so it needs a review by someone who
designs such things before it is called safe. [PROTOCOL.md](PROTOCOL.md)
describes version 1, which is what runs today.

## 1. Goals

- **Nobody on the network reads the conversation**, or learns which agent
  you are talking to or how far you have read.
- **Everything version 1 protects stays protected:** only a holder of the
  device key can send, and replies cannot be forged or replayed.
- **No quiet fallback.** A version 2 Apple never speaks version 1.
- **It fits** (section 8), and a full reply costs about half a second more.

Not goals: forward secrecy, hiding sizes and times, hiding anything from
the card, the gateway or the relay (section 7).

## 2. What version 1 does that version 2 must change

Found while writing this. The first three were confirmed on 2026-12-01
by running the Python server (`hermes/twoegram/server.py`); the
TypeScript server's code has the same shape.

1. **One sequence number can get two different signed replies.** Replaying
   a captured request gets a signed REPLAY reply under the same number.
   If both were encrypted under that number, XORing them would cancel the
   keystream, and REPLAY's text is known. In the test this recovered the
   first 19 bytes of the real reply. *So: a REPLAY reply is never
   encrypted.*
2. **A reply's code is not signed.** The signature covers only the
   payload, so someone in the path can turn code 0 into code 5 and the
   signature still checks. *So: the code goes into the signature.*
3. **A message can be delivered twice.** The gateway gets a message; its
   reply is swapped for an unsigned NO_SESSION (which a restarted gateway
   really does send); `ses_call` says hello and sends the message again.
   The agent got `do it` twice. Agents have tools, so this matters. It
   also happens by accident, if the gateway restarts after taking a
   message. *So: each message carries an id, and the gateway keeps one.*
4. **The request line names the agent and message numbers.** *So: the
   request line goes inside the encryption.*

Items 2 and 3 are in version 1 today, for someone able to change traffic
on your LAN. Item 3 could be fixed there too, by itself.

## 3. Keys

`HMAC` is HMAC-SHA256, K the 16-byte device key, cn and sn the two
16-byte nonces, || joins. Fresh for each session:

    mk = HMAC(K, "mac2" || cn || sn)      signs
    ek = HMAC(K, "enc2" || cn || sn)      makes the keystream
    hello proof = HMAC(K, "hello2" || cn)

Version 1's labels (`hello`, `session`) differ, so nothing made for one
version is valid in the other, and devices need no new pairing. The
passphrase, the master secret and key names are unchanged.

sn comes from the gateway's secure random source and is new for every
hello, so a replayed hello gets different keys. cn comes from the card's
hardware random source. Two sessions share keys only if cn repeats *and*
an attacker replays the matching old hello reply.

## 4. The keystream

    block(dir, seq, i) = SHA-256(ek || dir || u32(seq) || u8(i))

- *dir* is one byte: `Q` a request, `R` a reply, `H` the hello's reply.
- `u32` is big-endian; *i* counts 32-byte blocks from 0. A 1,900-byte
  payload uses 60, and 256 is the limit.
- The input is always 38 bytes, one SHA-256 compression, with a fixed
  length, so length extension does not apply.
- Text is XORed with the blocks in order; the rest of the last block is
  thrown away.

It rests on SHA-256's compression function being a pseudorandom function
when its key is the first 32 bytes of the message block. HMAC leans on a
similar assumption. HMAC for each block would be the more usual choice
and would take twice the calls.

**The rule everything depends on: no (ek, dir, seq) ever encrypts two
different texts.**

- *Requests.* The Apple's seq rises by one for each request. A new
  session has a new ek. A request sent again with the same number must be
  the same bytes; only the probe's replay test does that.
- *Replies.* The gateway accepts each seq once, and sets `last_seq`
  before doing anything that can wait, so each accepted seq gets one
  encrypted reply, whatever its code. REPLAY is for a seq *not* accepted:
  signed, with an empty payload. Unsigned refusals are never encrypted.
- *Hello.* One reply for each ek, under `H`.

## 5. The messages

Signed over the encrypted bytes, and **checked before anything is
decrypted or parsed**.

### Hello

    POST /a2/hello2
    device id, 8 hex digits || cn (16 bytes) || hello proof (32 bytes)

A new path, because an old gateway answers it NO_SESSION without counting
a bad signature (tested: 30 in a row, no lockout). The same request to
`/a2/hello` would lock the Apple out after five.

The reply:

    A2 2 0 <64 hex digits>\n
    sid 3f9c01ab\n
    sn <32 hex digits>\n
    <the rest, encrypted under H, seq 0>

The first two lines are always 49 bytes, and clear, since the Apple needs
sn to make the keys. The rest is version 1's (`ver`, `time`, `agent`,
`name`, `server`). The signature is

    HMAC(mk, "H" || u8(code) || payload as sent)

A refused hello is unsigned and clear, as now.

### Every other request

    POST /a2/q
    sid (4 bytes) || u32(seq) || signature (32 bytes) || encrypted text

    signature = HMAC(mk, "Q" || u32(seq) || encrypted text)

The text, before encryption, is a line and then the message if any:

    send?a=main&id=9f27c1d04be85a13\nWhat is the weather?
    poll?a=main&after=12&w=4000\n
    hist?a=main&k=20\n

There are no `X-A2-` headers, and one path for everything.

### Replies

    A2 2 <code> <64 hex digits, or ->\n
    <payload: encrypted, or empty for REPLAY>

    signature = HMAC(mk, "R" || u32(seq) || u8(code) || payload as sent)

The payload's lines and records are version 1's. The limits stay: 1,900
bytes of payload, 1,024 of message. A request body may be 1,280.

### Message ids

`send` carries `id`, 16 hex digits from the card's RANDOM. The Apple
keeps the id while a message has not been confirmed, through hellos and
through your pressing Return again, and makes a new one once it is
confirmed **or edited**. The gateway keeps each conversation's last 16
ids, saved with it so they outlast a restart. An id it has already seen
returns the stored message and does not reach the agent again. The relay
passes the id on.

## 6. Moving from version 1

- **The Apple (the new disk)** speaks version 2 only. A NO_SESSION answer
  to `hello2` shows `GATEWAY TOO OLD TO ENCRYPT`, and stops. It is
  unsigned, so it may be a lie, but all a liar gains is the Apple
  stopping.
- **Gateways and the relay** accept both for now. Old disks keep working
  and still say `SIGNED, NOT ENCRYPTED`. `a2 list` shows the version each
  device last used. A later release drops version 1.
- **The relay** speaks version 2 only to its gateways, so `ENCRYPTED` on
  the Apple is true of both legs.
- **Order:** both plugins, then the relay, then the disk.
- The status bar says `ENCRYPTED`. That and the manual's Chapter 6 are
  the only visible changes.

Accepting version 1 does not weaken a version 2 Apple: without K, nobody
else can use either.

## 7. What it does not do

- **No forward secrecy.** Someone who records traffic and later gets the
  device key (from the card, the gateway or a relay) can read all of it.
  A fresh X25519 exchange each session would fix this, at an estimated
  minute or two each on the 6502.
- **The relay reads everything.** Each leg is encrypted by itself.
- **Sizes and times show**, so someone watching can tell a question from
  a long answer, and when you are at the Apple.
- **The card sees everything:** the keys pass through `HASH`. It already
  does, for HMAC.
- **Denial of service** is as before: forged refusals can stop the Apple,
  and bad signatures can lock a device out.
- **Other channels to the same agent** are that channel's business.

## 8. Cost on the Apple

**Time.** Measured on the card on 2026-12-01: 600 `HASH` calls of 48
bytes in 5 s, so 8 to 10 ms each. From that:

| | Calls | Added |
|---|---|---|
| Idle poll, 45-byte request and 25-byte reply | 3 | about 30 ms, on a round trip of 250 to 350 ms |
| A 200-character message, with its line | 8 | about 80 ms, and as much for the reply |
| A 400-byte answer | 13 | about 0.13 s |
| A full reply, 1,900 bytes | 60 | 0.5 to 0.6 s |

The XOR adds an estimated 0.04 s to a full reply in assembly, at about 20
cycles a byte; in C it would be several times that, so it should be
assembly. `key_poll` already runs during card calls, so type-ahead works
through a decryption.

**Room.** `TWOEGRAM.SYSTEM` has 1,934 bytes of heap, and opening a file
needs 1,295: **639 spare**. Estimates, to be checked by `memcheck.py`:

| | Bytes |
|---|---|
| ek, and the 38-byte block input | +70 |
| Keystream and XOR code | +250 |
| Message id, kept and compared | +60 |
| `hdrs` (160) gone; `url` from 256 to about 80 | -336 |
| Hex header building gone from `ses_request` | about -150 |

So it should come out near even. The request is built in `rbuf`, which is
free until the reply arrives, so encrypting needs no second buffer and
leaves your typed text alone. Replies are decrypted in place.

**The fallback** is ChaCha20 on the Apple, if review rejects section 4:
about 1.0 s a full reply, and 3.4K this program does not have spare. A
smaller, slower, looped version would be the one to try.

## 9. Open questions

1. ~~**Are bodies binary-safe on the card?**~~ **Yes** (2026-12-01,
   firmware 1.50). `A2PROBE`'s Binary line sent 512 bytes holding every
   byte value, `$00` first, to the dev server's `/a2/echo`, and got them
   back unchanged, with the reply sent as `application/octet-stream` and
   as `text/plain`, in two runs. The server saw the bytes intact too. So
   bodies need no encoding. Not tested: a binary body near 2K, though
   version 1 already carries text replies of 1,900 bytes.
2. **Section 4's assumption**, for the reviewer, with HMAC for each block
   as the alternative, at twice the time.
3. **Should a gateway refuse version 1** from a device once it has used
   version 2? Proposed: no, so that an old disk still works. Yes would
   keep an old disk from sending in the clear by mistake.

## 10. Building it

1. ~~**The probe:** a binary echo in the dev server, and an `A2PROBE` line
   that sends and gets back all 256 byte values. On the card.~~ Passed,
   2026-12-01 (section 9).
2. **Review** of sections 3 to 5.
3. **Vectors**, from the TypeScript: keys, blocks, a hello, requests and
   replies, REPLAY. Python and the host C tests check the same bytes.
4. **Gateways:** TypeScript, then Python, then the relay. Tests that a
   replayed request never yields two ciphertexts under one number, that a
   changed code is refused, and that a repeated id is delivered once.
5. **The Apple:** `session.c` and the assembly XOR. Host tests against
   the model card, then Virtual ][, then the card.
6. **Capture a session on the LAN** and look for the plain text.
7. **Release** the disk, both plugins and the relay together.
