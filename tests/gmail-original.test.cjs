const test = require("node:test");
const assert = require("node:assert/strict");
const original = require("../lib/gmail-original.js");

test("message IDs convert between Gmail's hex and msg-f forms", () => {
  assert.deepEqual(original.messageIdForms("18c2f3a1b2c3d4e5"), {
    hex: "18c2f3a1b2c3d4e5",
    decimal: "1784256278206600421",
  });
  assert.deepEqual(original.messageIdForms("#msg-f:1784256278206600421"), {
    hex: "18c2f3a1b2c3d4e5",
    decimal: "1784256278206600421",
  });
  assert.equal(original.messageIdForms(""), null);
  assert.equal(original.messageIdForms("not-an-id"), null);
  assert.equal(original.messageIdForms("#msg-a:r123456789"), null);
});

test("original-message links stay on Gmail, in the right account, and use the key when known", () => {
  const withKey = original.originalUrls("18c2f3a1b2c3d4e5", {
    accountSlot: "2",
    ik: "abc123def0",
  });
  assert.equal(withKey.length, 4);
  for (const url of withKey) {
    assert.ok(url.startsWith("https://mail.google.com/mail/u/2/?"));
    assert.ok(original.isOriginalUrl(url), url);
  }
  assert.match(withKey[0], /ik=abc123def0&view=att&th=18c2f3a1b2c3d4e5/);
  const noKey = original.originalUrls("18c2f3a1b2c3d4e5", {
    accountSlot: "../evil",
    ik: "x&y=1",
  });
  assert.equal(noKey.length, 2);
  assert.ok(
    noKey.every((url) => url.includes("/mail/u/0/") && !url.includes("ik=")),
  );
  assert.deepEqual(original.originalUrls(null), []);
  assert.equal(
    original.isOriginalUrl("https://evil.test/mail/u/0/?view=om"),
    false,
  );
  assert.equal(
    original.isOriginalUrl("https://mail.google.com/mail/u/0/?view=cv"),
    false,
  );
});

test("only real RFC 822 text counts as an original message", () => {
  assert.equal(
    original.looksLikeRfc822(
      "Received: by x\r\n\tfor <a@b>\r\nFrom: A <a@b>\r\nSubject: hi\r\n\r\nBody",
    ),
    true,
  );
  assert.equal(original.looksLikeRfc822("From: a@b\n\nbody"), true);
  assert.equal(
    original.looksLikeRfc822("<!doctype html><html>Sign in</html>"),
    false,
  );
  assert.equal(original.looksLikeRfc822("X-Only: header\n\nno sender"), false);
  assert.equal(
    original.looksLikeRfc822("From: a@b\nnot a header\n\nbody"),
    false,
  );
  assert.equal(original.looksLikeRfc822(""), false);
});

test("the Show original page is unwrapped and its entities decoded", () => {
  const page =
    '<html><body><pre class="raw_message_text" id="raw_message_text">From: Ana &lt;ana@x.test&gt;\nSubject: caf&#233; &amp; more &#x1F600;\n\nHi</pre></body></html>';
  const raw = original.rawFromShowOriginalPage(page);
  assert.equal(raw, "From: Ana <ana@x.test>\nSubject: café & more 😀\n\nHi");
  assert.equal(
    original.rawFromShowOriginalPage("<html>no message</html>"),
    null,
  );
  assert.equal(original.toCrlf("a\nb\r\nc"), "a\r\nb\r\nc");
});

test("the session key is found in attachment links or Gmail's page globals", () => {
  const doc = (elements, scripts = []) => ({
    querySelectorAll: (sel) =>
      sel.startsWith("script")
        ? scripts.map((text) => ({ textContent: text }))
        : elements.map((attrs) => ({
            getAttribute: (name) => attrs[name] ?? null,
          })),
  });
  assert.equal(
    original.findIk(
      doc([
        {
          download_url:
            "application/pdf:a.pdf:https://mail.google.com/mail/u/0?ui=2&ik=0a1b2c3d4e&view=att",
        },
      ]),
    ),
    "0a1b2c3d4e",
  );
  const globals = `var GLOBALS=[null,null,1,"x",null,null,null,"y",null,"f00ba4c0de",[1,"]"]];`;
  assert.equal(original.findIk(doc([], [globals])), "f00ba4c0de");
  assert.equal(original.findIk(doc([], ["var other=1"])), "");
  assert.equal(original.findIk(null), "");
});
