const test = require("node:test");
const assert = require("node:assert/strict");
const rfc822 = require("../lib/rfc822-parser.js");

test("parses multipart RFC 822 message with encoded headers, quoted-printable text, HTML, and base64 attachment", () => {
  const sample = [
    "From: =?UTF-8?B?Wm/Dqw==?= <zoe@example.test>",
    "To: Alice <alice@example.test>",
    "Cc: Bob <bob@example.test>",
    "Subject: =?UTF-8?Q?Invoice_=E2=82=AC100?=",
    "Date: Sat, 29 Aug 2026 09:00:00 +0000",
    "Message-ID: <msg-1@example.test>",
    'Content-Type: multipart/mixed; boundary="mix-1"',
    "",
    "--mix-1",
    'Content-Type: multipart/alternative; boundary="alt-1"',
    "",
    "--alt-1",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: quoted-printable",
    "",
    "Hello=20world=0D=0ASee attached.",
    "--alt-1",
    "Content-Type: text/html; charset=UTF-8",
    "",
    "<p>Hello <b>world</b></p>",
    "--alt-1--",
    "--mix-1",
    "Content-Type: application/pdf",
    'Content-Disposition: attachment; filename="invoice.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("PDF-BYTES").toString("base64"),
    "--mix-1--",
  ].join("\r\n");

  const parsed = rfc822.parseMessage(sample, { includeBytes: true });
  assert.equal(parsed.from, "zoe@example.test");
  assert.equal(parsed.fromName, "Zoë");
  assert.deepEqual(parsed.recipients, ["alice@example.test", "bob@example.test"]);
  assert.equal(parsed.subject, "Invoice €100");
  assert.equal(parsed.dateIso, "2026-08-29T09:00:00.000Z");
  assert.equal(parsed.dateSource, "displayed");
  assert.equal(parsed.rfcMessageId, "<msg-1@example.test>");
  assert.match(parsed.bodyTextRaw, /Hello world/);
  assert.match(parsed.bodyHtmlRaw, /<b>world<\/b>/);
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].fileName, "invoice.pdf");
  assert.equal(
    Buffer.from(parsed.attachments[0].bytes).toString("utf8"),
    "PDF-BYTES",
  );
});

test("derives plain text from HTML-only message and preserves non-attachment metadata flag", () => {
  const htmlOnly = [
    "From: sender@example.test",
    "Subject: HTML only",
    "Content-Type: text/html; charset=UTF-8",
    "",
    "<div>Line one</div><div>Line two</div>",
  ].join("\r\n");
  const parsed = rfc822.parseMessage(htmlOnly);
  assert.match(parsed.bodyTextRaw, /Line one/);
  assert.match(parsed.bodyTextRaw, /Line two/);
  assert.equal(parsed.dateIso, null);
  assert.equal(parsed.dateSource, "unknown");
});

test("handles RFC 2231 multi-segment filenames and whitespace-padded boundaries", () => {
  const sample = [
    "From: sender@example.test",
    "Subject: RFC 2231",
    'Content-Type: multipart/mixed; boundary="b2231"',
    "",
    "--b2231   ",
    "Content-Type: application/pdf",
    "Content-Disposition: attachment;",
    " filename*0*=utf-8''Quarterly%20;",
    " filename*1*=Report%202026.pdf",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("DATA").toString("base64"),
    "--b2231--  ",
  ].join("\r\n");
  const parsed = rfc822.parseMessage(sample, { includeBytes: true });
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].fileName, "Quarterly Report 2026.pdf");
});
