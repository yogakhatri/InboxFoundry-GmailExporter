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

test("deferCommit keeps attachments untouched until commit() succeeds", async () => {
  const threads = [{ id: "j:a", outcome: "matched" }];
  const records = [
    {
      id: "j:a",
      record: {
        recordId: "r1",
        subject: "Keep",
        folder: "Batch 001/00001 - Keep",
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
  ];
  const attachments = [
    {
      id: "j:a:a:1:1",
      threadId: "j:a",
      fileName: "one.pdf",
      url: "https://mail.google.com/one",
      selected: true,
      state: "discovered",
      folder: "Batch 001/00001 - Keep/Message-001",
    },
  ];
  const result = await exporter.buildBundle(job, ["html"], {
    store: fakeStore(threads, records, attachments),
    deferCommit: true,
    wait: noWait,
    fetchImpl: async () => response(200, "application/pdf", "pdf-bytes"),
  });
  assert.equal(attachments[0].state, "discovered");
  const csvCheck = await result.files[0].blob.text();
  assert.ok(csvCheck.includes("attachments/00001 - Keep/Message-001/one.pdf"));
  await result.commit();
  assert.equal(attachments[0].state, "complete");
  assert.equal(
    attachments[0].finalPath,
    "attachments/00001 - Keep/Message-001/one.pdf",
  );
});

test("multi-part ZIP split omits cross-part links in emails.html", async () => {
  const threads = [{ id: "j:a", outcome: "matched" }];
  const records = [
    {
      id: "j:a",
      record: {
        recordId: "r1",
        subject: "Split",
        folder: "Batch 001/00001 - Split",
        messages: [
          {
            index: 1,
            from: "a@b.c",
            bodyTextRaw: "body",
            attachments: [
              { ordinal: 1, fileName: "first.pdf" },
              { ordinal: 2, fileName: "second.pdf" },
            ],
          },
        ],
      },
    },
  ];
  const attachments = [
    {
      id: "j:a:a:1:1",
      threadId: "j:a",
      fileName: "first.pdf",
      url: "https://mail.google.com/1",
      selected: true,
      state: "discovered",
      folder: "Batch 001/00001 - Split/Message-001",
    },
    {
      id: "j:a:a:1:2",
      threadId: "j:a",
      fileName: "second.pdf",
      url: "https://mail.google.com/2",
      selected: true,
      state: "discovered",
      folder: "Batch 001/00001 - Split/Message-001",
    },
  ];
  const result = await exporter.buildBundle(job, ["html"], {
    store: fakeStore(threads, records, attachments),
    zipPartEntries: 1,
    wait: noWait,
    fetchImpl: async () => response(200, "application/pdf", "bytes"),
  });
  assert.ok(result.files.length >= 3);
  let htmlZipBlob = null;
  for (const file of result.files) {
    if ((await file.blob.text()).includes("emails.html")) {
      htmlZipBlob = file.blob;
      break;
    }
  }
  assert.ok(htmlZipBlob, "one part holds emails.html");
  const bytes = new Uint8Array(await htmlZipBlob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  const method = view.getUint16(8, true);
  const compSize = view.getUint32(18, true);
  const nameLen = view.getUint16(26, true);
  const payload = bytes.subarray(30 + nameLen, 30 + nameLen + compSize);
  const html =
    method === 8
      ? require("node:zlib").inflateRawSync(payload).toString("utf8")
      : Buffer.from(payload).toString("utf8");
  assert.ok(html.includes("first.pdf"));
  assert.ok(!html.includes('href="attachments/'));
});

test("buildToDirectory streams cached originals, RFC 822 attachments, formats, and checksums directly to a folder", async () => {
  const rfc822Sample = [
    "From: Ana <ana@example.test>",
    "To: Me <me@example.test>",
    "Subject: Cached original",
    "Date: Sat, 29 Aug 2026 09:00:00 +0000",
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    "Original body",
    "--b1",
    'Content-Type: application/pdf; name="doc.pdf"',
    'Content-Disposition: attachment; filename="doc.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from("DOCDATA").toString("base64"),
    "--b1--",
  ].join("\r\n");

  const written = new Map();
  const mkDir = (prefix = "") => ({
    async getDirectoryHandle(name) {
      return mkDir(prefix ? `${prefix}/${name}` : name);
    },
    async getFileHandle(name) {
      const path = prefix ? `${prefix}/${name}` : name;
      return {
        async createWritable() {
          const parts = [];
          return {
            async write(chunk) {
              parts.push(Buffer.from(chunk));
            },
            async close() {
              written.set(path, Buffer.concat(parts));
            },
            async abort() {},
          };
        },
      };
    },
  });

  const threads = [{ id: "j:a", outcome: "matched" }];
  const records = [
    {
      id: "j:a",
      originalRfc822: rfc822Sample,
      record: {
        recordId: "r1",
        subject: "Cached original",
        folder: "Batch 001/00001 - Cached original",
        messages: [
          {
            index: 1,
            from: "ana@example.test",
            bodyTextRaw: "Original body",
            attachments: [{ ordinal: 1, fileName: "doc.pdf" }],
          },
        ],
      },
    },
  ];
  const attachments = [
    {
      id: "j:a:a:1:1",
      threadId: "j:a",
      fileName: "doc.pdf",
      url: null,
      fromRfc822: true,
      selected: true,
      state: "discovered",
      folder: "Batch 001/00001 - Cached original/Message-001",
    },
  ];
  const result = await exporter.buildToDirectory(
    job,
    ["original", "html", "json"],
    mkDir(),
    {
      store: fakeStore(threads, records, attachments),
      deferCommit: true,
      wait: noWait,
      fetchImpl: async () => {
        throw new Error("should not hit network for cached originalRfc822");
      },
    },
  );
  assert.equal(result.directoryName, "Batch 001");
  assert.equal(result.originals.fetched, 1);
  assert.equal(result.bundled, 1);
  assert.equal(
    written
      .get("Batch 001/attachments/00001 - Cached original/Message-001/doc.pdf")
      .toString("utf8"),
    "DOCDATA",
  );
  assert.ok(
    written.has("Batch 001/originals/00001 - Cached original/message-001.eml"),
  );
  assert.ok(written.has("Batch 001/emails.html"));
  assert.ok(written.has("Batch 001/emails.json"));
  assert.ok(written.has("Batch 001/CHECKSUMS.sha256"));
  await result.commit();
  assert.equal(attachments[0].state, "complete");
  assert.equal(attachments[0].method, "folder");
});

test("DirectoryTarget deduplicates names case-insensitively", async () => {
  const written = new Set();
  const mkDir = (prefix = "") => ({
    async getDirectoryHandle(name) {
      return mkDir(prefix ? `${prefix}/${name}` : name);
    },
    async getFileHandle(name) {
      const path = prefix ? `${prefix}/${name}` : name;
      return {
        async createWritable() {
          return {
            async write() {},
            async close() {
              written.add(path);
            },
            async abort() {},
          };
        },
      };
    },
  });
  const threads = [{ id: "j:a", outcome: "matched" }];
  const records = [
    {
      id: "j:a",
      record: {
        recordId: "r1",
        subject: "Case",
        folder: "Batch 001/00001 - Case",
        messages: [
          {
            index: 1,
            from: "a@b.c",
            bodyTextRaw: "body",
            attachments: [
              { ordinal: 1, fileName: "Report.pdf" },
              { ordinal: 2, fileName: "report.pdf" },
            ],
          },
        ],
      },
    },
  ];
  const attachments = [
    {
      id: "j:a:a:1:1",
      threadId: "j:a",
      fileName: "Report.pdf",
      url: "https://mail.google.com/1",
      selected: true,
      state: "discovered",
      folder: "Batch 001/00001 - Case/Message-001",
    },
    {
      id: "j:a:a:1:2",
      threadId: "j:a",
      fileName: "report.pdf",
      url: "https://mail.google.com/2",
      selected: true,
      state: "discovered",
      folder: "Batch 001/00001 - Case/Message-001",
    },
  ];
  await exporter.buildToDirectory(job, ["json"], mkDir(), {
    store: fakeStore(threads, records, attachments),
    wait: noWait,
    fetchImpl: async () => response(200, "application/pdf", "ok"),
  });
  assert.ok(written.has("Batch 001/attachments/00001 - Case/Message-001/Report.pdf"));
  assert.ok(
    written.has("Batch 001/attachments/00001 - Case/Message-001/report (2).pdf"),
  );
});
