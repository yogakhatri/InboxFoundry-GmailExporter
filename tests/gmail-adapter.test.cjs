const test = require("node:test");
const assert = require("node:assert/strict");
const adapter = require("../lib/gmail-adapter.js");

test("parseView separates the list from page and open conversation", () => {
  const thread = "FMfcgzQfBZdVqKZcSVBhqwWLKWCtDdWQ";
  assert.deepEqual(adapter.parseView("#inbox"), { base: "#inbox", page: 1 });
  assert.deepEqual(adapter.parseView("#inbox/p3"), { base: "#inbox", page: 3 });
  assert.deepEqual(adapter.parseView(`#inbox/p3/${thread}`), {
    base: "#inbox",
    page: 3,
  });
  assert.deepEqual(adapter.parseView(`#inbox/${thread}`), {
    base: "#inbox",
    page: 1,
  });
  assert.deepEqual(adapter.parseView("#search/invoice"), {
    base: "#search/invoice",
    page: 1,
  });
  assert.deepEqual(adapter.parseView("#search/abcdefghijklmnopqrstuvwxyz"), {
    base: "#search/abcdefghijklmnopqrstuvwxyz",
    page: 1,
  });
  assert.deepEqual(adapter.parseView(`#search/invoice/p2/${thread}`), {
    base: "#search/invoice",
    page: 2,
  });
  assert.deepEqual(adapter.parseView("#label/Work%2FClients/p2"), {
    base: "#label/Work%2FClients",
    page: 2,
  });
  assert.deepEqual(adapter.parseView("#label/clients/important_invoices"), {
    base: "#label/clients/important_invoices",
    page: 1,
  });
  assert.deepEqual(
    adapter.parseView(`#label/clients/important_invoices/p2/${thread}`),
    {
      base: "#label/clients/important_invoices",
      page: 2,
    },
  );
  assert.deepEqual(adapter.parseView("#search/p2"), {
    base: "#search/p2",
    page: 1,
  });
  assert.deepEqual(adapter.parseView(""), { base: "#inbox", page: 1 });
});

test("comparableBase treats re-encoded searches as the same", () => {
  assert.equal(
    adapter.comparableBase("#search/from%3Aa%20has%3Aattachment"),
    adapter.comparableBase("#search/from:a+has:attachment"),
  );
  assert.equal(adapter.comparableBase("#search/%E0%A4"), "#search/%e0%a4");
});

test("sizes parse in several languages and ignore numbers in file names", () => {
  assert.equal(adapter.parseSizeBytes("24 KB"), 24576);
  assert.equal(adapter.parseSizeBytes("1,5 Mo"), 1572864);
  assert.equal(adapter.parseSizeBytes("1.5 MB"), 1572864);
  assert.equal(adapter.parseSizeBytes("2 ГБ"), 2147483648);
  assert.equal(adapter.parseSizeBytes("1,024 KB"), 1048576);
  assert.equal(adapter.parseSizeBytes("10 MB plan.pdf 300 KB"), 307200);
  assert.equal(adapter.parseSizeBytes("no size"), null);
});

test("only Gmail hosts may be downloaded from directly", () => {
  assert.equal(
    adapter.isAllowedDownloadUrl("https://mail.google.com/mail/u/0?view=att"),
    true,
  );
  assert.equal(
    adapter.isAllowedDownloadUrl(
      "https://mail-attachment.googleusercontent.com/x",
    ),
    true,
  );
  for (const bad of [
    "http://mail.google.com/x",
    "https://sites.google.com/x",
    "https://drive.google.com/uc",
    "https://evil.test/mail.google.com",
    "javascript:alert(1)",
    "",
    null,
  ]) {
    assert.equal(adapter.isAllowedDownloadUrl(bad), false, String(bad));
  }
});

test("waiting allows far longer in a hidden tab, where Gmail itself renders slowly", async () => {
  const stubs = {
    documentRef: {},
    locationRef: { hash: "" },
    historyRef: {},
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
  };
  const readyAfter = (ms) => {
    const start = Date.now();
    return () => (Date.now() - start >= ms ? "ready" : null);
  };
  const visible = adapter.create({ ...stubs, isHidden: () => false });
  assert.equal(await visible.waitFor(readyAfter(100), 20, 5), null);
  const hidden = adapter.create({ ...stubs, isHidden: () => true });
  assert.equal(await hidden.waitFor(readyAfter(100), 20, 5), "ready");
});

test("waiting always checks several times, even when timers are slower than the timeout", async () => {
  let checks = 0;
  const slow = adapter.create({
    documentRef: {},
    locationRef: { hash: "" },
    historyRef: {},
    sleep: () => new Promise((resolve) => setTimeout(resolve, 30)),
  });
  assert.equal(
    await slow.waitFor(
      () => {
        checks++;
        return null;
      },
      1,
      30,
    ),
    null,
  );
  assert.ok(checks >= 3);
});

test("detects draft rows by badge class, sender text, or labels", () => {
  const instance = adapter.create({
    documentRef: {},
    locationRef: { hash: "" },
    historyRef: {},
  });

  const rowWithBoq = {
    querySelector: (sel) => (sel === ".boq" ? {} : null),
    querySelectorAll: () => [],
  };
  assert.equal(instance.isDraftRow(rowWithBoq), true);

  const rowWithDraftSender = {
    querySelector: (sel) =>
      sel === ".yP, .zF" ? { innerText: "Draft" } : null,
    querySelectorAll: () => [],
  };
  assert.equal(instance.isDraftRow(rowWithDraftSender), true);

  const rowWithDraftLabel = {
    querySelector: () => null,
    querySelectorAll: (sel) =>
      sel === ".av, [data-tooltip], [title]"
        ? [
            {
              getAttribute: (attr) =>
                attr === "data-tooltip" ? "Draft" : null,
            },
          ]
        : [],
  };
  assert.equal(instance.isDraftRow(rowWithDraftLabel), true);

  const normalRow = {
    querySelector: (sel) =>
      sel === ".yP, .zF" ? { innerText: "Alice" } : null,
    querySelectorAll: () => [],
  };
  assert.equal(instance.isDraftRow(normalRow), false);
});

test("detects unsubscribe rows by subject, sender, or snippet", () => {
  const instance = adapter.create({
    documentRef: {},
    locationRef: { hash: "" },
    historyRef: {},
  });

  const unsubRow = {
    querySelector: (sel) => {
      if (sel === ".bog") return { innerText: "Unsubscribe" };
      if (sel === ".yP, .zF")
        return { innerText: "To: list-unsub@example.com" };
      return null;
    },
  };
  assert.equal(instance.isUnsubscribeRow(unsubRow), true);

  const optOutRow = {
    querySelector: (sel) => {
      if (sel === ".bog") return { innerText: "Opt-out of marketing emails" };
      return null;
    },
  };
  assert.equal(instance.isUnsubscribeRow(optOutRow), true);

  const normalRow = {
    querySelector: (sel) => {
      if (sel === ".bog") return { innerText: "Weekly Deals" };
      if (sel === ".yP, .zF") return { innerText: "Deals Store" };
      if (sel === ".y2")
        return { innerText: "Check out our sale! Click to unsubscribe" };
      return null;
    },
  };
  assert.equal(instance.isUnsubscribeRow(normalRow, false), false);
});

test("openThread detects a draft's compose window, closes it from inside, and reports it", async () => {
  let composeOpen = false;
  let composeClosed = false;
  const closeButton = {
    getClientRects: () => [{}],
    scrollIntoView: () => {},
    dispatchEvent: () => {
      composeOpen = false;
      composeClosed = true;
    },
  };
  const container = {
    querySelectorAll: (sel) =>
      sel.includes('[aria-label="Save & close"]') && composeOpen
        ? [closeButton]
        : [],
  };
  const subjectField = {
    getClientRects: () => [{}],
    closest: (sel) => (sel.includes('[role="dialog"]') ? container : null),
  };
  const mockDoc = {
    querySelectorAll: (sel) => {
      if (sel.includes('name="subjectbox"') && composeOpen)
        return [subjectField];
      return [];
    },
    defaultView: {
      MouseEvent: function () {},
      KeyboardEvent: function () {},
    },
  };
  const inst = adapter.create({
    documentRef: mockDoc,
    locationRef: { hash: "#all" },
    historyRef: {},
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
  });

  const mockRow = {
    scrollIntoView: () => {},
    dispatchEvent: () => {
      composeOpen = true;
    },
  };
  const opened = await inst.openThread(mockRow);
  assert.equal(opened, false);
  assert.equal(inst.lastOpenOutcome(), "compose");
  assert.equal(composeClosed, true);
});

test("Gmail's Compose button, Drafts link, and other dialogs are not an open compose window", async () => {
  // Regression: these are always on screen in Gmail. Treating them as compose made every row fail to open.
  const visible = (attrs) => ({
    getClientRects: () => [{}],
    getAttribute: (name) => attrs[name] ?? null,
    dispatchEvent: () => {
      throw new Error("must not be pressed");
    },
  });
  const chrome = [
    visible({ "aria-label": "Compose" }),
    visible({ "aria-label": "Drafts 3" }),
    visible({ role: "dialog" }),
    visible({ "aria-label": "Close" }),
  ];
  const mockDoc = {
    querySelectorAll: (sel) =>
      sel.includes('name="subjectbox"') ? [] : chrome,
    defaultView: { MouseEvent: function () {}, KeyboardEvent: function () {} },
  };
  const inst = adapter.create({
    documentRef: mockDoc,
    sleep: () => Promise.resolve(),
  });
  assert.equal(inst.isComposeOpen(), false);
  assert.equal(await inst.closeComposeWindows(), false);
});

test("only rows that are nothing but a draft are standalone drafts", () => {
  const inst = adapter.create({ documentRef: { querySelectorAll: () => [] } });
  const row = (sender) => ({
    querySelector: (sel) => (sel === ".yP, .zF" ? { innerText: sender } : null),
    querySelectorAll: () => [],
    getClientRects: () => [{}],
    matches: () => false,
    classList: { contains: () => false },
    getAttribute: () => null,
  });
  assert.equal(inst.isDraftRow(row("Draft")), true);
  assert.equal(inst.isDraftRow(row("me, Ana, Draft (4)")), true);
  assert.equal(inst.isDraftRow(row("Ana Draftsman")), false);
  const listDoc = (sender) => ({
    querySelectorAll: (sel) => (sel === "tr.zA" ? [row(sender)] : []),
  });
  const standalone = (sender) =>
    adapter.create({ documentRef: listDoc(sender) }).listRows(1)[0]
      .isStandaloneDraft;
  assert.equal(standalone("Draft"), true);
  assert.equal(standalone("Brouillon"), true);
  assert.equal(standalone("me, Ana, Draft (4)"), false);
  assert.equal(standalone("To: Ana"), false);
});

test("expandThread expands all messages in multi-message threads", async () => {
  let expandAllClicked = false;
  let stacksClicked = 0;
  let headersClicked = 0;
  let bodiesVisible = false;

  const mockStack = {
    getClientRects: () => [{}],
    closest: () => null,
    scrollIntoView: () => {},
    dispatchEvent: (event) => {
      if (!event || event.type === "click") stacksClicked++;
    },
  };

  const mockHeader = {
    getClientRects: () => [{}],
    scrollIntoView: () => {},
    dispatchEvent: (event) => {
      if (!event || event.type === "click") {
        headersClicked++;
        bodiesVisible = true;
      }
    },
  };

  const mockBlock = {
    getClientRects: () => [{}],
    closest: () => null,
    contains: () => false,
    querySelector: (sel) => (sel.includes(".gE") ? mockHeader : null),
    querySelectorAll: (sel) => {
      if (sel.includes(".a3s") && bodiesVisible) {
        return [{ getClientRects: () => [{}], contains: () => false }];
      }
      return [];
    },
  };

  const mockDoc = {
    querySelectorAll: (sel) => {
      if (sel.includes("Expand all")) {
        return [
          {
            getClientRects: () => [{}],
            closest: () => null,
            scrollIntoView: () => {},
            dispatchEvent: (event) => {
              if (!event || event.type === "click") expandAllClicked = true;
            },
          },
        ];
      }
      if (sel.includes(".adx") && stacksClicked === 0) {
        return [mockStack];
      }
      if (sel.includes('div[role="listitem"]')) {
        return [mockBlock];
      }
      return [];
    },
    defaultView: {
      MouseEvent: function (type) {
        this.type = type;
      },
    },
  };

  const inst = adapter.create({
    documentRef: mockDoc,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
  });

  await inst.expandThread(15);
  assert.equal(expandAllClicked, true);
  assert.equal(stacksClicked, 1);
  assert.equal(headersClicked, 1);
});

test("expandThread works repeatedly across sequential threads without stale pressed WeakSet", async () => {
  let expandAllClicks = 0;
  let expanded = false;
  const mockExpandBtn = {
    getClientRects: () => [{}],
    closest: () => null,
    scrollIntoView: () => {},
    dispatchEvent: (event) => {
      if (!event || event.type === "click") {
        expandAllClicks++;
        expanded = true;
      }
    },
  };
  const mockBlock = {
    getClientRects: () => [{}],
    closest: () => null,
    contains: () => false,
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel.includes(".a3s") && expanded)
        return [{ getClientRects: () => [{}], contains: () => false }];
      return [];
    },
  };
  const mockDoc = {
    querySelectorAll: (sel) => {
      if (sel.includes("Expand all")) return [mockExpandBtn];
      if (sel.includes('div[role="listitem"]')) return [mockBlock];
      return [];
    },
    defaultView: {
      MouseEvent: function (type) {
        this.type = type;
      },
    },
  };
  const inst = adapter.create({
    documentRef: mockDoc,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 2)),
  });

  await inst.expandThread();
  assert.equal(expandAllClicks, 1);

  // The next conversation starts collapsed again, and its button must still be pressed.
  expanded = false;
  await inst.expandThread();
  assert.equal(expandAllClicks, 2);

  // A conversation that is already fully open is left alone.
  await inst.expandThread();
  assert.equal(expandAllClicks, 2);
});

test("returnToList uses toolbar back button first without hanging", async () => {
  let backClicked = false;
  let threadOpen = true;
  let rowsVisible = false;

  const mockBack = {
    getClientRects: () => [{}],
    closest: () => null,
    matches: (sel) => sel.includes(".ar6"),
    getAttribute: (name) => (name === "aria-label" ? "Back to All Mail" : null),
    scrollIntoView: () => {},
    dispatchEvent: (event) => {
      if (!event || event.type === "click") {
        backClicked = true;
        threadOpen = false;
        rowsVisible = true;
      }
    },
  };

  const mockDoc = {
    querySelectorAll: (sel) => {
      if (sel.includes(".ar6") || sel.includes('[role="button"]')) {
        return [mockBack];
      }
      if (sel.includes("h2.hP") && threadOpen) {
        return [{ getClientRects: () => [{}] }];
      }
      if (sel.includes("tr.zA") && rowsVisible) {
        return [
          {
            getClientRects: () => [{}],
            matches: () => false,
            querySelector: () => null,
            querySelectorAll: () => [],
          },
        ];
      }
      return [];
    },
    defaultView: {
      MouseEvent: function (type) {
        this.type = type;
      },
    },
  };

  const locationRef = { hash: "#all/FMfcgzQfBZdVqKZcSVBhqwWLKWCtDdWQ" };
  const historyRef = {
    back: () => {},
  };

  const inst = adapter.create({
    documentRef: mockDoc,
    locationRef,
    historyRef,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
  });

  const returned = await inst.returnToList("#all");
  assert.equal(returned, true);
  assert.equal(backClicked, true);
});

test("returnToList uses history.back() when toolbar back button is not present", async () => {
  let historyBackCalled = false;
  let threadOpen = true;
  let rowsVisible = false;

  const mockDoc = {
    querySelectorAll: (sel) => {
      if (sel.includes("h2.hP") && threadOpen) {
        return [{ getClientRects: () => [{}] }];
      }
      if (sel.includes("tr.zA") && rowsVisible) {
        return [
          {
            getClientRects: () => [{}],
            matches: () => false,
            querySelector: () => null,
            querySelectorAll: () => [],
          },
        ];
      }
      return [];
    },
    defaultView: {
      MouseEvent: function (type) {
        this.type = type;
      },
    },
  };

  const locationRef = { hash: "#all/12345" };
  const historyRef = {
    back: () => {
      historyBackCalled = true;
      threadOpen = false;
      rowsVisible = true;
    },
  };

  const inst = adapter.create({
    documentRef: mockDoc,
    locationRef,
    historyRef,
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
  });

  const returned = await inst.returnToList("#all");
  assert.equal(returned, true);
  assert.equal(historyBackCalled, true);
});

test("returnToList falls back to sidebar link when back button is not available", async () => {
  let sidebarClicked = false;
  let threadOpen = true;
  let rowsVisible = false;

  const mockSidebarLink = {
    getClientRects: () => [{}],
    closest: () => null,
    getAttribute: (name) => {
      if (name === "href") return "https://mail.google.com/mail/u/0/#all";
      if (name === "title") return "All Mail";
      return null;
    },
    textContent: "All Mail",
    scrollIntoView: () => {},
    dispatchEvent: (event) => {
      if (!event || event.type === "click") {
        sidebarClicked = true;
        threadOpen = false;
        rowsVisible = true;
      }
    },
  };

  const mockDoc = {
    querySelectorAll: (sel) => {
      if (sel.includes('a[href*="#"]') || sel.includes(".TO a")) {
        return [mockSidebarLink];
      }
      if (sel.includes("h2.hP") && threadOpen) {
        return [{ getClientRects: () => [{}] }];
      }
      if (sel.includes("tr.zA") && rowsVisible) {
        return [
          {
            getClientRects: () => [{}],
            matches: () => false,
            querySelector: () => null,
            querySelectorAll: () => [],
          },
        ];
      }
      return [];
    },
    defaultView: {
      MouseEvent: function (type) {
        this.type = type;
      },
    },
  };

  const locationRef = { hash: "#all/12345" };
  const historyRef = {
    back: () => {},
  };

  const origNow = Date.now;
  let timeOffset = 0;
  Date.now = () => origNow() + timeOffset;

  const inst = adapter.create({
    documentRef: mockDoc,
    locationRef,
    historyRef,
    sleep: () => {
      timeOffset += 1000;
      return new Promise((resolve) => setTimeout(resolve, 5));
    },
  });

  try {
    const returned = await inst.returnToList("#all");
    assert.equal(returned, true);
    assert.equal(sidebarClicked, true);
  } finally {
    Date.now = origNow;
  }
});

test("accountEmail reads title or non-body DOM, and Reading Pane stays put when hash matches list", async () => {
  let historyCalled = false;
  const mockDoc = {
    title: "Inbox (2) - Gmail",
    querySelectorAll: (sel) => {
      if (sel.includes("a[aria-label")) {
        return [
          {
            closest: () => ({}),
            getAttribute: (n) =>
              n === "aria-label" ? "Evil <attacker@evil.test>" : null,
          },
          {
            closest: () => null,
            getAttribute: (n) =>
              n === "aria-label" ? "Google Account: User (real@company.test)" : null,
          },
        ];
      }
      if (sel.includes("h2.hP")) return [{ getClientRects: () => [{}] }];
      if (sel.includes("tr.zA"))
        return [
          {
            getClientRects: () => [{}],
            matches: () => false,
            querySelector: () => null,
            querySelectorAll: () => [],
          },
        ];
      return [];
    },
  };
  const inst = adapter.create({
    documentRef: mockDoc,
    locationRef: { hash: "#inbox" },
    historyRef: {
      back: () => {
        historyCalled = true;
      },
    },
    sleep: () => Promise.resolve(),
  });
  assert.equal(inst.accountEmail(), "real@company.test");
  assert.equal(await inst.returnToList("#inbox"), true);
  assert.equal(historyCalled, false);
});
