const test = require("node:test");
const assert = require("node:assert/strict");
const exporter = require("../lib/exporter.js");

const file = {
  fileName: "a.pdf",
  url: "https://mail.google.com/mail/u/0?view=att&attid=1",
};
const response = (status, type, body = "bytes") =>
  new Response(body, { status, headers: { "content-type": type } });
const noWait = async () => {};

test("fetches with the Gmail session", async () => {
  let seen;
  const blob = await exporter.fetchAttachment(file, {
    wait: noWait,
    fetchImpl: async (url, init) => {
      seen = init;
      return response(200, "application/pdf");
    },
  });
  assert.equal(await blob.text(), "bytes");
  assert.equal(seen.credentials, "include");
});

test("retries temporary failures but gives up on the others", async () => {
  let calls = 0;
  const flaky = await exporter.fetchAttachment(file, {
    wait: noWait,
    fetchImpl: async () =>
      ++calls < 3
        ? response(503, "text/plain")
        : response(200, "application/pdf"),
  });
  assert.equal(await flaky.text(), "bytes");
  calls = 0;
  await assert.rejects(
    exporter.fetchAttachment(file, {
      wait: noWait,
      fetchImpl: async () => {
        calls++;
        return response(404, "text/plain");
      },
    }),
    /404/,
  );
  assert.equal(calls, 1);
  await assert.rejects(
    exporter.fetchAttachment(file, {
      wait: noWait,
      fetchImpl: async () => {
        throw new Error("offline");
      },
    }),
    /offline/,
  );
});

test("a web page standing in for a file is refused, unless the file really is HTML", async () => {
  const page = async () =>
    response(200, "text/html; charset=utf-8", "<html>sign in</html>");
  await assert.rejects(
    exporter.fetchAttachment(file, { wait: noWait, fetchImpl: page }),
    /web page/,
  );
  const real = await exporter.fetchAttachment(
    { ...file, fileName: "page.html" },
    { wait: noWait, fetchImpl: page },
  );
  assert.match(await real.text(), /sign in/);
});

test("never fetches anything but Gmail hosts", async () => {
  let called = false;
  await assert.rejects(
    exporter.fetchAttachment(
      { fileName: "x", url: "https://evil.test/x" },
      {
        fetchImpl: async () => {
          called = true;
        },
      },
    ),
    /no direct Gmail link/,
  );
  assert.equal(called, false);
});

function fakeStore(threads, records, attachments) {
  const iterate = (list) =>
    async function* iterator() {
      yield* list;
    };
  return {
    iterateThreads: iterate(threads),
    iterateRecords: iterate(records),
    iterateAttachments: iterate(attachments),
    patchAttachment: async (id, patch) =>
      Object.assign(
        attachments.find((item) => item.id === id),
        patch,
      ),
  };
}
const job = {
  id: "j",
  name: "Batch 001",
  status: "ready",
  scanFinishedAt: "x",
  schemaVersion: 2,
  partialReasons: [],
  counters: { matched: 2 },
  sourceUrl: "u",
  config: {
    source: { mode: "current-view", selectedThreadKeys: [] },
    output: { includeGmailUrls: true },
    email: {},
    destination: { rootFolder: "InboxFoundry" },
  },
};

test("one ZIP: selected files only, failures queued separately, nothing lost", async () => {
  const threads = [
    { id: "j:a", outcome: "matched" },
    { id: "j:b", outcome: "matched", excluded: true },
  ];
  const records = [
    {
      id: "j:a",
      record: {
        recordId: "r1",
        subject: "Keep",
        messages: [
          {
            index: 1,
            from: "a@b.c",
            bodyTextRaw: "kept",
            attachments: [{ ordinal: 1, fileName: "one.pdf" }],
          },
        ],
      },
    },
    {
      id: "j:b",
      record: {
        recordId: "r2",
        subject: "Omit",
        messages: [{ index: 1, from: "a@b.c", bodyTextRaw: "omitted body" }],
      },
    },
  ];
  const base = {
    selected: true,
    state: "discovered",
    folder: "Batch 001/00001 - Keep/Message-001",
  };
  const attachments = [
    {
      ...base,
      id: "j:a:a:1:1",
      threadId: "j:a",
      fileName: "one.pdf",
      url: "https://mail.google.com/one",
    },
    {
      ...base,
      id: "j:a:a:1:2",
      threadId: "j:a",
      fileName: "unticked.pdf",
      url: "https://mail.google.com/x",
      selected: false,
    },
    {
      ...base,
      id: "j:b:a:1:1",
      threadId: "j:b",
      fileName: "of-omitted.pdf",
      url: "https://mail.google.com/y",
    },
    {
      ...base,
      id: "j:a:a:1:3",
      threadId: "j:a",
      fileName: "broken.pdf",
      url: "https://mail.google.com/broken",
    },
    {
      ...base,
      id: "j:a:a:1:4",
      threadId: "j:a",
      fileName: "nolink.pdf",
      url: null,
    },
  ];
  const requested = [];
  const result = await exporter.buildBundle(job, ["json", "html"], {
    store: fakeStore(threads, records, attachments),
    wait: noWait,
    fetchImpl: async (url) => {
      requested.push(url);
      return url.endsWith("broken")
        ? response(404, "text/plain")
        : response(200, "application/pdf");
    },
  });
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].name, "Batch 001.zip");
  assert.deepEqual(requested.sort(), [
    "https://mail.google.com/broken",
    "https://mail.google.com/one",
  ]);
  assert.equal(result.bundled, 1);
  assert.deepEqual([...result.queued].sort(), ["j:a:a:1:3", "j:a:a:1:4"]);
  assert.equal(attachments[0].state, "complete");
  assert.equal(
    attachments[0].finalPath,
    "attachments/00001 - Keep/Message-001/one.pdf",
  );
  assert.equal(attachments[3].state, "pending");
  assert.match(attachments[3].error, /Saved separately/);
  assert.equal(attachments[1].state, "discovered");
});

test("original emails go in the ZIP, and any that can't be fetched are rebuilt rather than lost", async () => {
  const threads = [{ id: "j:a", outcome: "matched" }];
  const records = [
    {
      id: "j:a",
      sourceMessageIds: ["18c2f3a1b2c3d4e5", "18c2f3a1b2c3d4e6", null],
      record: {
        recordId: "r1",
        subject: "Long chat",
        folder: "Batch 001/00001 - Long chat",
        messages: [1, 2, 3].map((index) => ({
          index,
          from: "a@b.c",
          bodyTextRaw: `message ${index}`,
          attachments: [],
        })),
      },
    },
  ];
  const requested = [];
  const raw = "From: A <a@b.c>\r\nSubject: Long chat\r\n\r\nhello";
  const result = await exporter.buildBundle(
    { ...job, accountSlot: "0", gmailIk: "abc123def0" },
    ["original", "html"],
    {
      store: fakeStore(threads, records, []),
      wait: noWait,
      fetchImpl: async (url) => {
        requested.push(url);
        if (url.includes("d4e5") && url.includes("view=att"))
          return response(200, "message/rfc822", raw);
        if (url.includes("view=om"))
          return response(200, "text/html", "<html>Sign in</html>");
        return response(404, "text/plain");
      },
    },
  );
  assert.deepEqual(result.originals, {
    fetched: 1,
    rebuilt: 2,
    total: 3,
    gaveUp: false,
  });
  // The link that worked is tried first next time, and nothing outside Gmail is ever requested.
  assert.ok(
    requested.every((url) =>
      url.startsWith("https://mail.google.com/mail/u/0/"),
    ),
  );
  const zip = await result.files[0].blob.text();
  assert.ok(zip.includes("originals/00001 - Long chat/message-001.eml"));
  assert.ok(
    zip.includes(
      "originals/00001 - Long chat/message-002 (rebuilt from page).eml",
    ),
  );
  assert.ok(
    zip.includes(
      "originals/00001 - Long chat/message-003 (rebuilt from page).eml",
    ),
  );
});

test("original emails fall back to the Gmail tab when the panel's request isn't accepted", async () => {
  const memo = {};
  const viaTab = [];
  const blob = await exporter.fetchOriginal(
    "18c2f3a1b2c3d4e5",
    { accountSlot: "1", gmailIk: "" },
    {
      wait: noWait,
      fetchImpl: async () => response(200, "text/html", "<html>Sign in</html>"),
      fetchViaTab: async (url) => {
        viaTab.push(url);
        return {
          contentType: "text/html",
          text: '<pre id="raw_message_text">From: a@b.c\nDate: Mon\n\nhi</pre>',
        };
      },
    },
    memo,
  );
  assert.equal(await blob.text(), "From: a@b.c\r\nDate: Mon\r\n\r\nhi");
  assert.equal(viaTab.length, 1);
  assert.equal(memo.panelBroken, true);
});

test("original emails stop being requested when every link keeps failing", async () => {
  const memo = {};
  let calls = 0;
  for (let index = 0; index < 10; index++) {
    const blob = await exporter.fetchOriginal(
      "18c2f3a1b2c3d4e5",
      { accountSlot: "0" },
      {
        wait: noWait,
        fetchImpl: async () => {
          calls++;
          return response(404, "text/plain");
        },
      },
      memo,
    );
    assert.equal(blob, null);
  }
  assert.equal(memo.disabled, true);
  assert.equal(calls, 12);
});
