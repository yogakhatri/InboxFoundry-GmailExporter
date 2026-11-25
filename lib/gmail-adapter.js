(function initGmailAdapter(root, factory) {
  const api = factory();
  root.InboxFoundry = { ...(root.InboxFoundry || {}), gmailAdapter: api };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis, function createGmailAdapterModule() {
  "use strict";

  /** Every Gmail-specific selector lives here. When Gmail changes its page, this is the table to update. */
  const SELECTORS = Object.freeze({
    listRows: "tr.zA",
    rowIdentity: "[data-legacy-thread-id], [data-thread-id]",
    rowLastMessage: "[data-legacy-last-message-id]",
    rowSender: ".yP, .zF",
    rowSubject: ".bog",
    rowDate: ".xW",
    rowCount: ".bx0",
    rowSnippet: ".y2",
    draftBadge: ".boq",
    labelBadge: ".av, [data-tooltip], [title]",
    // A compose window is recognised by its subject field. Gmail's Compose button and Drafts link are always on
    // screen, so matching on labels such as "Compose" or "Draft" would make every conversation look like a draft.
    composeField: 'input[name="subjectbox"], textarea[name="subjectbox"]',
    composeContainer: '[role="dialog"], .M9, .AD, .nH.Hd, .aaZ',
    composeClose:
      '[aria-label="Save & close"], [aria-label="Save and close"], [data-tooltip="Save & close"], [data-tooltip="Save and close"], img.Ha, .Ha',
    threadScope: '[role="main"]',
    rowSelected:
      'input[type="checkbox"]:checked, [role="checkbox"][aria-checked="true"]',
    buttons: '[role="button"], button',
    backButton:
      '.ar6, .lS, [act="19"], [act="20"], [aria-label*="Back to"], [data-tooltip*="Back to"], [title*="Back to"], [aria-label="Back"], [data-tooltip="Back"], [title="Back"], [aria-label^="Retour"], [aria-label^="Zurück"], [aria-label^="Volver"], [aria-label^="Voltar"], [aria-label^="Indietro"], [aria-label^="Назад"], [aria-label^="戻る"], [aria-label^="返回"], [aria-label^="뒤로"], [aria-label^="वापस"]',
    sidebarLinks:
      'a[href*="#"], [role="navigation"] a, [role="navigation"] [role="link"], .TO a',
    paginationPair: '.h0 [role="button"]',
    paginationRange: ".Dj, .ts",
    subject: "h2.hP",
    threadPermId: "[data-thread-perm-id]",
    messageBlocks: 'div[role="listitem"], .adn, .kv, .h7',
    body: ".a3s",
    collapsedStack: ".kQ, .adx, .adj",
    collapsedHeader:
      ".gE, .gF, .kv, .bkK, .bkH, [role='button'][aria-expanded='false']",
    trimmed: ".ajR",
    // Gmail shows only the start of very long messages, with a "View entire message" link.
    clippedLink: 'a[href*="view=lg"]',
    expandAll:
      '[aria-label="Expand all"], [data-tooltip="Expand all"], [title="Expand all"], [aria-label*="Expand all"], [data-tooltip*="Expand all"], [aria-label="Tout développer"], [aria-label="Expandir todo"], [aria-label="Alle maximieren"], [aria-label="Espandi tutto"], [aria-label="Expandir tudo"], [aria-label="Развернуть все"], [aria-label="すべて展開"], [aria-label="全部展开"]',
    attachmentLeaf: ".aZo, [download_url], [data-attachment-id]",
    attachmentContainer: ".aQH",
    attachmentName: "[data-attachment-name], .aV3",
    attachmentSize: ".SaH2Ve",
    attachmentLink: 'a[href*="view=att"], a[download][href]',
    driveLink: 'a[href*="drive.google.com"], a[href*="docs.google.com"]',
    attachmentControl: '[role="button"], button, a',
    sender: ".gD[email]",
    recipients: ".hb [email], .g2[email]",
    anyAddress: "[email]",
    date: ".g3[title], .g3",
    header: ".gE, .gF, .iw",
  });

  const DRAFT_WORDS = new Set([
    "draft",
    "drafts",
    "brouillon",
    "brouillons",
    "borrador",
    "borradores",
    "entwurf",
    "entwürfe",
    "bozza",
    "bozze",
    "rascunho",
    "rascunhos",
    "черновик",
    "черновики",
    "ड्राफ़्ट",
    "下書き",
    "草稿",
    "concept",
    "concepten",
    "utkast",
    "wersja robocza",
    "wersje robocze",
    "taslak",
    "taslaklar",
    "مسودة",
    "مسودات",
  ]);

  const UNSUBSCRIBE_SUBJECT_PATTERN =
    /^(\s*(?:re|fwd?)\s*:\s*)?\s*(?:unsubscribe|opt[\s-]?out|please\s+unsubscribe|unsubscription)\b/i;

  // Exact labels only: substring matching would also catch words like "folder" or "shareholder".
  const OLDER_LABELS = new Set([
    "older",
    "ältere",
    "plus anciens",
    "plus anciennes",
    "anteriores",
    "más antiguos",
    "más antiguas",
    "antigos",
    "mais antigos",
    "più vecchi",
    "meno recenti",
    "precedenti",
    "ouder",
    "äldre",
    "ældre",
    "eldre",
    "vanhemmat",
    "starsze",
    "starší",
    "régebbi",
    "mai vechi",
    "starije",
    "starejše",
    "παλαιότερα",
    "по-стари",
    "старые",
    "старіші",
    "daha eski",
    "lebih lama",
    "cũ hơn",
    "पुराने",
    "পুরনো",
    "पुराना",
    "பழையவை",
    "పాతవి",
    "เก่ากว่า",
    "ישנים יותר",
    "أقدم",
    "قدیمی‌تر",
    "古い順",
    "古い",
    "以前",
    "更早",
    "较早",
    "較舊",
    "이전",
  ]);
  const DOWNLOAD_WORDS = [
    "download",
    "herunterladen",
    "télécharger",
    "descargar",
    "scaricare",
    "baixar",
    "transferir",
    "downloaden",
    "ladda ned",
    "hämta",
    "hent",
    "lataa",
    "pobierz",
    "stáhnout",
    "stiahnuť",
    "letöltés",
    "descărca",
    "preuzmi",
    "prenesi",
    "λήψη",
    "изтегляне",
    "скачать",
    "завантажити",
    "indir",
    "unduh",
    "tải xuống",
    "डाउनलोड",
    "ডাউনলোড",
    "பதிவிறக்கு",
    "డౌన్‌లోడ్",
    "ดาวน์โหลด",
    "הורדה",
    "تنزيل",
    "دانلود",
    "ダウンロード",
    "下载",
    "下載",
    "다운로드",
  ];
  const BACK_WORDS = [
    "back",
    "retour",
    "zurück",
    "volver",
    "voltar",
    "indietro",
    "terug",
    "tillbaka",
    "tilbage",
    "takaisin",
    "powrót",
    "zpět",
    "vissza",
    "înapoi",
    "nazad",
    "назад",
    "geri",
    "kembali",
    "quay lại",
    "वापस",
    "戻る",
    "返回",
    "뒤로",
  ];
  const ALLOWED_DOWNLOAD_HOST =
    /^(?:mail\.google\.com|[a-z0-9-]+\.googleusercontent\.com)$/i;
  const THREAD_SEGMENT =
    /^(?:FMfcg[A-Za-z0-9_-]{11,}|[0-9a-f]{16}|thread-[af]:\d+|(?=.*[a-z])(?=.*[A-Z])(?=.*\d)[A-Za-z0-9]{24,})$/;
  // Chrome runs a long-hidden page's timers about once a minute, so Gmail itself renders slowly there.
  const HIDDEN_TAB_TIMEOUT_MS = 150000;
  const SIZE_FACTORS = {
    "": 1,
    k: 1024,
    m: 1024 ** 2,
    g: 1024 ** 3,
    к: 1024,
    м: 1024 ** 2,
    г: 1024 ** 3,
  };

  /** Splits a Gmail URL hash into the list it belongs to and its page, ignoring any open conversation. */
  function parseView(hash) {
    const segments = String(hash ?? "")
      .replace(/^#/, "")
      .split("/")
      .filter(Boolean);
    let page = 1;
    const queryView = [
      "search",
      "label",
      "category",
      "advanced-search",
      "create-filter",
    ].includes(segments[0]);
    const minimum = queryView ? 2 : 1;
    if (segments.length > minimum && THREAD_SEGMENT.test(segments.at(-1)))
      segments.pop();
    const pageMatch =
      segments.length > minimum ? segments.at(-1).match(/^p(\d+)$/) : null;
    if (pageMatch) {
      page = Number(pageMatch[1]);
      segments.pop();
    }
    return { base: `#${segments.join("/") || "inbox"}`, page };
  }

  /** A form of a list hash that stays equal when Gmail re-encodes the same search. */
  function comparableBase(base) {
    let text = String(base ?? "").replace(/\+/g, " ");
    try {
      text = decodeURIComponent(text);
    } catch {
      // Keep the raw hash if it is not valid percent-encoding.
    }
    return text.replace(/\s+/g, " ").trim().toLocaleLowerCase();
  }

  function parseSizeBytes(text) {
    const matches = [
      ...String(text ?? "").matchAll(
        /(\d[\d.,  ]*)\s*([kmgкмг]?)(?:b|o|б|bytes?|байт)(?![\p{L}])/giu,
      ),
    ];
    const match = matches.at(-1);
    if (!match) return null;
    let digits = match[1].replace(/[  ]/g, "");
    if (/^\d{1,3}(,\d{3})+$/.test(digits)) digits = digits.replace(/,/g, "");
    else if (/^\d{1,3}(\.\d{3})+$/.test(digits))
      digits = digits.replace(/\./g, "");
    else digits = digits.replace(/,/g, ".");
    const amount = Number(digits);
    const factor = SIZE_FACTORS[match[2].toLocaleLowerCase()];
    return Number.isFinite(amount) && factor
      ? Math.round(amount * factor)
      : null;
  }

  function isAllowedDownloadUrl(value) {
    try {
      const url = new URL(String(value ?? ""));
      return (
        url.protocol === "https:" && ALLOWED_DOWNLOAD_HOST.test(url.hostname)
      );
    } catch {
      return false;
    }
  }

  function create(options = {}) {
    const documentRef = options.documentRef || globalThis.document;
    const locationRef = options.locationRef || globalThis.location;
    const historyRef = options.historyRef || globalThis.history;
    const sleep =
      options.sleep ||
      ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const resolveDate =
      options.resolveDate || (() => ({ iso: null, source: "unknown" }));
    const onStage = options.onStage || (() => {});
    const isHidden = options.isHidden || (() => false);

    const all = (selector, scope = documentRef) =>
      scope?.querySelectorAll ? [...scope.querySelectorAll(selector)] : [];
    const text = (element) =>
      (element?.innerText || element?.textContent || "").trim();
    const squeeze = (value) =>
      String(value ?? "")
        .replace(/\s+/g, " ")
        .trim();
    const inBody = (element) => !!element.closest?.(SELECTORS.body);

    function isVisible(element) {
      return !!element && element.getClientRects().length > 0;
    }

    /** Gmail buttons often respond to mouse down and up rather than a bare click, so send the full gesture. */
    function press(element) {
      element.scrollIntoView?.({ block: "center" });
      const view = documentRef.defaultView;
      for (const type of ["mouseover", "mousedown", "mouseup", "click"]) {
        element.dispatchEvent(
          new view.MouseEvent(type, { bubbles: true, cancelable: true, view }),
        );
      }
    }

    /** Polls without ever spinning. A hidden tab's slow timers can't time it out before it has looked a few times. */
    async function waitFor(
      predicate,
      timeout = 12000,
      interval = 160,
      options = {},
    ) {
      const startedAt = Date.now();
      let checks = 0;
      for (;;) {
        const value = predicate();
        if (value) return value;
        checks++;
        const limit =
          isHidden() && !options.fixedTimeout
            ? Math.max(timeout, HIDDEN_TAB_TIMEOUT_MS)
            : timeout;
        if (Date.now() - startedAt >= limit && checks >= 3) return null;
        await sleep(interval);
      }
    }

    function visibleRows() {
      return all(SELECTORS.listRows).filter(isVisible);
    }

    function rowIdentity(row) {
      const holder = row.matches?.(SELECTORS.rowIdentity)
        ? row
        : row.querySelector(SELECTORS.rowIdentity);
      return (
        holder?.getAttribute("data-legacy-thread-id") ||
        holder?.getAttribute("data-thread-id") ||
        null
      );
    }

    function rowComposite(row) {
      return [SELECTORS.rowSender, SELECTORS.rowSubject, SELECTORS.rowDate]
        .map((selector) => squeeze(text(row.querySelector(selector))))
        .join("|");
    }

    function composeFields() {
      return all(SELECTORS.composeField).filter(isVisible);
    }

    /** Only a real compose window counts: one with a subject field. Replies typed inside a conversation have none. */
    function isComposeOpen() {
      return composeFields().length > 0;
    }

    function composeContainerOf(field) {
      const container = field.closest?.(SELECTORS.composeContainer);
      if (container) return container;
      // Climb a few levels to find the window holding both the field and its close control.
      let node = field.parentElement;
      for (let depth = 0; node && depth < 12; depth++) {
        if (all(SELECTORS.composeClose, node).some(isVisible)) return node;
        node = node.parentElement;
      }
      return null;
    }

    /** Closes compose windows using only controls inside them. Gmail keeps the draft, so nothing is lost. */
    async function closeComposeWindows() {
      const fields = composeFields();
      if (!fields.length) return false;
      for (const field of fields) {
        const container = composeContainerOf(field);
        const closeBtn = container
          ? all(SELECTORS.composeClose, container).find(isVisible)
          : null;
        if (closeBtn) {
          press(closeBtn);
          continue;
        }
        const view = documentRef.defaultView;
        if (view?.KeyboardEvent)
          field.dispatchEvent(
            new view.KeyboardEvent("keydown", {
              key: "Escape",
              code: "Escape",
              keyCode: 27,
              which: 27,
              bubbles: true,
              cancelable: true,
              view,
            }),
          );
      }
      await waitFor(() => (isComposeOpen() ? null : true), 1500, 100, {
        fixedTimeout: true,
      });
      return true;
    }

    /** The sender column without Gmail's message count, e.g. "me, Ana (3)" becomes "me, Ana". */
    function rowSenderText(row) {
      const senderEl = row.querySelector?.(SELECTORS.rowSender);
      return squeeze(text(senderEl))
        .replace(/\s*\(\d+\)\s*$/, "")
        .toLocaleLowerCase();
    }

    /** True when the row shows a draft anywhere: alone, or as a reply waiting in a conversation. */
    function isDraftRow(row) {
      if (row.querySelector?.(SELECTORS.draftBadge)) return true;
      const senderText = rowSenderText(row);
      if (senderText) {
        const names = senderText.split(/\s*,\s*/);
        if (names.some((name) => DRAFT_WORDS.has(name))) return true;
      }
      for (const badge of all(SELECTORS.labelBadge, row)) {
        const badgeText = (
          badge.getAttribute?.("data-tooltip") ||
          badge.getAttribute?.("title") ||
          badge.textContent ||
          ""
        )
          .trim()
          .toLowerCase();
        if (DRAFT_WORDS.has(badgeText)) return true;
      }
      return false;
    }

    /**
     * A row that is only a draft, with no sent or received message. Opening it opens a compose window,
     * not a conversation. A conversation with a draft reply lists other names too, and is still read.
     */
    function isStandaloneDraftRow(row) {
      const senderText = rowSenderText(row);
      if (!senderText) return false;
      const names = senderText.split(/\s*,\s*/).filter(Boolean);
      return names.length > 0 && names.every((name) => DRAFT_WORDS.has(name));
    }

    function isUnsubscribeRow(row, isDraft = false) {
      const subjectText = squeeze(
        text(row.querySelector?.(SELECTORS.rowSubject)),
      );
      if (UNSUBSCRIBE_SUBJECT_PATTERN.test(subjectText)) return true;
      const senderText = squeeze(
        text(row.querySelector?.(SELECTORS.rowSender)),
      );
      const snippetText = squeeze(
        text(row.querySelector?.(SELECTORS.rowSnippet)),
      );
      const isOutgoing = /^(?:to:|me\b)/i.test(senderText) || isDraft;
      if (
        /to:\s*[^@\s]*unsubscribe/i.test(senderText) ||
        /to:\s*[^@\s]*opt[\s-]?out/i.test(senderText)
      ) {
        return true;
      }
      if (/\bunsubscribe\b/i.test(subjectText) && isOutgoing) {
        return true;
      }
      if (/^(?:please\s+)?unsubscribe\b/i.test(snippetText) && isOutgoing) {
        return true;
      }
      return false;
    }

    /** Rows with no Gmail ID get a page-specific key; opening them then reveals the real ID, so duplicates can't hide mail. */
    function listRows(page = 1) {
      const occurrences = new Map();
      return visibleRows().map((element) => {
        const id = rowIdentity(element);
        let key = id;
        if (!key) {
          const composite = rowComposite(element);
          const occurrence = (occurrences.get(composite) || 0) + 1;
          occurrences.set(composite, occurrence);
          key = `weak:p${page}:${composite}#${occurrence}`;
        }
        const lastHolder = element.matches?.(SELECTORS.rowLastMessage)
          ? element
          : element.querySelector(SELECTORS.rowLastMessage);
        const count = Number(
          text(element.querySelector(SELECTORS.rowCount)).replace(/\D/g, ""),
        );
        const countHint = Number.isFinite(count) && count > 0 ? count : null;
        const draft = isDraftRow(element);
        const unsubscribe = isUnsubscribeRow(element, draft);
        return {
          element,
          key,
          strong: !!id,
          lastMessageId:
            lastHolder?.getAttribute("data-legacy-last-message-id") || null,
          unread: !!element.classList?.contains("zE"),
          countHint,
          isDraft: draft,
          isStandaloneDraft: draft && isStandaloneDraftRow(element),
          isUnsubscribe: unsubscribe,
          subject: squeeze(text(element.querySelector(SELECTORS.rowSubject))),
          sender: squeeze(text(element.querySelector(SELECTORS.rowSender))),
          selected:
            !!element.querySelector(SELECTORS.rowSelected) ||
            element.getAttribute("aria-selected") === "true" ||
            !!element.classList?.contains("x7"),
        };
      });
    }

    function listSignature() {
      return visibleRows()
        .slice(0, 5)
        .map((row) => rowIdentity(row) || rowComposite(row))
        .join("||");
    }

    function isThreadOpen() {
      return all(SELECTORS.subject).some(isVisible);
    }

    function threadIdentity() {
      if (!isThreadOpen()) return null;
      const subject = all(SELECTORS.subject).find(isVisible);
      const permanent = all(SELECTORS.threadPermId).find(isVisible);
      const id =
        permanent?.getAttribute("data-thread-perm-id") ||
        subject?.getAttribute("data-thread-perm-id") ||
        subject?.getAttribute("data-legacy-thread-id");
      return id || `${locationRef.hash}|${squeeze(text(subject))}`;
    }

    function realThreadId() {
      const subject = all(SELECTORS.subject).find(isVisible);
      const permanent = all(SELECTORS.threadPermId).find(isVisible);
      return (
        permanent?.getAttribute("data-thread-perm-id") ||
        subject?.getAttribute("data-thread-perm-id") ||
        subject?.getAttribute("data-legacy-thread-id") ||
        null
      );
    }

    /**
     * The part of the page holding the open conversation. Searching only here means expanding a long
     * conversation can never press the sidebar, the list's Older button, or a compose window.
     */
    function threadRoot() {
      const subject = all(SELECTORS.subject).find(isVisible);
      return subject?.closest?.(SELECTORS.threadScope) || documentRef;
    }

    function messageBlocks() {
      const blocks = all(SELECTORS.messageBlocks, threadRoot()).filter(
        (block) =>
          isVisible(block) &&
          !inBody(block) &&
          !block.querySelector?.(SELECTORS.composeField),
      );
      // Keep only outermost message containers, since Gmail nests .adn inside role=listitem.
      return blocks.filter(
        (block) =>
          !blocks.some((other) => other !== block && other.contains(block)),
      );
    }

    function collapsedStacks() {
      return all(SELECTORS.collapsedStack, threadRoot()).filter(
        (item) => isVisible(item) && !inBody(item),
      );
    }

    function bodiesOf(block) {
      const bodies = all(SELECTORS.body, block).filter(isVisible);
      return bodies.filter(
        (body) =>
          !bodies.some((other) => other !== body && other.contains(body)),
      );
    }

    let lastOpen = "none";

    /** Opens a list row. Returns true for a conversation. A row that opens a compose window is a draft. */
    async function openThread(row) {
      const previous = threadIdentity();
      await closeComposeWindows();
      const composeBefore = isComposeOpen();
      press(row);
      const opened = await waitFor(
        () => {
          if (!composeBefore && isComposeOpen()) return "compose";
          const identity = threadIdentity();
          return identity && identity !== previous ? identity : null;
        },
        12000,
        120,
      );
      if (opened === "compose") {
        lastOpen = "compose";
        await closeComposeWindows();
        return false;
      }
      if (!opened) {
        lastOpen = isComposeOpen() ? "compose" : "timeout";
        if (lastOpen === "compose") await closeComposeWindows();
        return false;
      }
      lastOpen = "thread";
      await waitFor(() => messageBlocks().length > 0, 6000, 120);
      return true;
    }

    /** Why the last openThread call ended: 'thread', 'compose' (a draft), or 'timeout'. */
    function lastOpenOutcome() {
      return lastOpen;
    }

    /** True when every message shows its body and nothing is folded away. */
    function fullyExpanded(countHint) {
      const blocks = messageBlocks();
      if (!blocks.length) return false;
      if (collapsedStacks().length) return false;
      if (countHint && blocks.length < countHint) return false;
      return blocks.every((block) => bodiesOf(block).length > 0);
    }

    /**
     * Opens every message of a long conversation: "Expand all", the "N older messages" stack, each
     * collapsed message, and trimmed text. Gmail loads bodies over the network, so it waits for them.
     */
    async function expandThread(countHint = null) {
      const root = threadRoot();
      const pressed = new WeakSet();

      const expandAllBtn = all(SELECTORS.expandAll, root)
        .concat(all(SELECTORS.expandAll))
        .find((item) => isVisible(item) && !inBody(item));
      if (expandAllBtn && !fullyExpanded(countHint)) {
        pressed.add(expandAllBtn);
        press(expandAllBtn);
        await sleep(350);
      }

      let emptyPasses = 0;
      for (let pass = 0; pass < 60; pass++) {
        let clicked = 0;

        for (const stack of collapsedStacks()) {
          // A stack that is still there after a click may just be slow, so it may be pressed again later.
          if (pressed.has(stack) && emptyPasses < 2) continue;
          pressed.add(stack);
          press(stack);
          clicked++;
        }

        for (const block of messageBlocks()) {
          if (bodiesOf(block).length) continue;
          const header =
            block.querySelector(SELECTORS.collapsedHeader) || block;
          if (pressed.has(header)) continue;
          pressed.add(header);
          press(header);
          clicked++;
          if (clicked % 4 === 0) await sleep(40);
        }

        for (const control of all(SELECTORS.trimmed, root).filter(
          (item) => isVisible(item) && !pressed.has(item),
        )) {
          pressed.add(control);
          press(control);
          clicked++;
        }

        if (clicked > 0) {
          emptyPasses = 0;
          await sleep(300);
          continue;
        }
        if (fullyExpanded(countHint)) break;
        emptyPasses++;
        if (emptyPasses >= 5) break;
        await sleep(500);
      }

      // Give messages that were just opened time to arrive. Stop early once nothing has changed for a while,
      // because Gmail's count can include messages it won't show here, such as ones in Trash.
      const blockCount = Math.max(messageBlocks().length, countHint || 0);
      const limit = Math.min(30000, 6000 + blockCount * 250);
      const startedAt = Date.now();
      let lastProgress = -1;
      let lastChangeAt = Date.now();
      await waitFor(
        () => {
          if (fullyExpanded(countHint)) return true;
          const blocks = messageBlocks();
          const progress =
            blocks.length * 1000 +
            blocks.filter((block) => bodiesOf(block).length).length;
          if (progress !== lastProgress) {
            lastProgress = progress;
            lastChangeAt = Date.now();
          }
          const stalled =
            Date.now() - lastChangeAt > (isHidden() ? 20000 : 4000) &&
            blocks.length > 0 &&
            blocks.every((block) => bodiesOf(block).length > 0);
          return stalled || Date.now() - startedAt > limit ? true : null;
        },
        limit,
        150,
      );
    }

    function attachmentCards(block) {
      const leaves = all(SELECTORS.attachmentLeaf, block).filter(
        (card) => !inBody(card),
      );
      const cards = leaves.filter(
        (card) =>
          !leaves.some((other) => other !== card && card.contains(other)),
      );
      if (cards.length) return cards;
      return all(SELECTORS.attachmentContainer, block).filter(
        (card) =>
          !inBody(card) &&
          (card.querySelector(SELECTORS.attachmentName) || text(card)),
      );
    }

    function parseDownloadUrlAttribute(card) {
      const value =
        card.getAttribute?.("download_url") ||
        card.querySelector?.("[download_url]")?.getAttribute("download_url");
      if (!value) return { name: null, url: null };
      const match = value.match(/^[^:]*:(.*?):(https?:\/\/.*)$/i);
      return match
        ? { name: match[1], url: match[2] }
        : { name: null, url: null };
    }

    function downloadControl(card) {
      return (
        all(SELECTORS.attachmentControl, card).find((element) => {
          const label = [
            element.getAttribute("aria-label"),
            element.getAttribute("data-tooltip"),
            element.getAttribute("title"),
          ]
            .filter(Boolean)
            .join(" ")
            .toLocaleLowerCase();
          return DOWNLOAD_WORDS.some((word) => label.includes(word));
        }) || null
      );
    }

    function describeAttachment(card, ordinal) {
      const parsed = parseDownloadUrlAttribute(card);
      const named = card.querySelector(SELECTORS.attachmentName);
      const link = card.matches?.(SELECTORS.attachmentLink)
        ? card
        : card.querySelector(SELECTORS.attachmentLink);
      const fileName =
        named?.getAttribute("data-attachment-name") ||
        text(named) ||
        parsed.name ||
        link?.getAttribute("download") ||
        `attachment-${ordinal}`;
      const url = [parsed.url, link?.href].find(isAllowedDownloadUrl) || null;
      const sizeText =
        text(card.querySelector(SELECTORS.attachmentSize)) ||
        text(card).replace(fileName, " ");
      const control = downloadControl(card);
      const drive = !url && !!card.querySelector(SELECTORS.driveLink);
      return {
        ordinal,
        fileName,
        sizeBytes: parseSizeBytes(sizeText),
        url,
        canClick: !!control,
        driveLink: drive,
      };
    }

    function extractThread() {
      const locales = [
        documentRef.documentElement?.lang,
        globalThis.navigator?.language,
      ];
      const blocks = messageBlocks();
      const captured = blocks.filter((block) => bodiesOf(block).length > 0);
      const messages = captured.map((block, position) => {
        const bodies = bodiesOf(block);
        const sender =
          all(SELECTORS.sender, block).find((element) => !inBody(element)) ||
          all(SELECTORS.anyAddress, block).find((element) => !inBody(element));
        const from = squeeze(sender?.getAttribute("email"));
        const addresses = [
          ...all(SELECTORS.recipients, block),
          ...all(SELECTORS.anyAddress, block),
        ]
          .filter((element) => !inBody(element))
          .map((element) => squeeze(element.getAttribute("email")))
          .filter(Boolean);
        const dateElement = block.querySelector(SELECTORS.date);
        const dateText =
          dateElement?.getAttribute("title") || text(dateElement);
        const idHolder =
          block.hasAttribute?.("data-legacy-message-id") ||
          block.hasAttribute?.("data-message-id")
            ? block
            : block.querySelector(
                "[data-legacy-message-id], [data-message-id]",
              );
        const messageId =
          idHolder?.getAttribute("data-legacy-message-id") ||
          idHolder?.getAttribute("data-message-id") ||
          null;
        const resolved = resolveDate(dateText, messageId, locales);
        return {
          index: position + 1,
          messageId,
          from,
          fromName: squeeze(sender?.getAttribute("name")) || null,
          recipients: [
            ...new Set(addresses.filter((address) => address !== from)),
          ],
          date: squeeze(dateText),
          dateIso: resolved.iso,
          dateSource: resolved.source,
          rawHeaderText: text(block.querySelector(SELECTORS.header)),
          bodyTextRaw: bodies
            .map((body) => body.innerText || body.textContent || "")
            .join("\n"),
          bodyHtmlRaw: bodies.map((body) => body.innerHTML || "").join("\n"),
          attachments: attachmentCards(block).map((card, offset) =>
            describeAttachment(card, offset + 1),
          ),
          clipped: !!block.querySelector?.(SELECTORS.clippedLink),
        };
      });
      const subject = all(SELECTORS.subject).find(isVisible);
      return {
        threadId: realThreadId(),
        subject:
          squeeze(text(subject)) ||
          squeeze(
            documentRef.title
              .replace(/\s+-\s+[^\s@]+@[^\s@]+(?:\s+-\s+.*)?$/i, "")
              .replace(/\s+-\s+(?:Gmail|Google Mail).*$/i, ""),
          ),
        url: locationRef.href,
        messages,
        messagesNotExpanded: blocks.length - captured.length,
      };
    }

    /** Finds a download control again for the rare attachment with no direct URL. Only ever inside its own card. */
    function attachmentControlFor(messageIndex, ordinal) {
      const block = messageBlocks().filter((item) => bodiesOf(item).length > 0)[
        messageIndex - 1
      ];
      const card = block ? attachmentCards(block)[ordinal - 1] : null;
      return card ? downloadControl(card) : null;
    }

    function olderControl() {
      const visible = all(SELECTORS.buttons).filter(isVisible);
      const labelled = visible.find((element) => {
        const labels = [
          element.getAttribute("aria-label"),
          element.getAttribute("data-tooltip"),
          element.getAttribute("title"),
        ];
        return labels.some(
          (label) =>
            label && OLDER_LABELS.has(label.trim().toLocaleLowerCase()),
        );
      });
      if (labelled) return { element: labelled, method: "label" };
      const pair = all(SELECTORS.paginationPair).filter(isVisible);
      return pair.length >= 2
        ? { element: pair.at(-1), method: "position" }
        : null;
    }

    function isDisabled(element) {
      return (
        element.getAttribute("aria-disabled") === "true" ||
        element.hasAttribute("disabled")
      );
    }

    function paginationRange() {
      for (const element of all(SELECTORS.paginationRange).filter(isVisible)) {
        const numbers = text(element)
          .replace(/[  ]/g, " ")
          .match(/\d[\d.,]*/g)
          ?.map((value) => Number(value.replace(/[.,]/g, "")));
        if (numbers?.length >= 2)
          return {
            start: numbers[0],
            end: numbers[1],
            total: numbers.length >= 3 ? numbers[2] : null,
          };
      }
      return null;
    }

    function pageHash(base, page) {
      return page > 1 ? `${base}/p${page}` : base;
    }

    /**
     * Moves to the next page of results, confirming it really changed. The result separates a proven last
     * page ('end') from not being able to tell ('unconfirmed'), so a job never claims completeness it can't show.
     */
    async function nextPage() {
      const { base, page } = parseView(locationRef.hash);
      const previous = listSignature();
      const changed = (timeout) =>
        waitFor(
          () => {
            const signature = listSignature();
            return signature && signature !== previous && !isThreadOpen()
              ? true
              : null;
          },
          timeout,
          150,
        );

      const control = olderControl();
      if (control && isDisabled(control.element))
        return { status: "end", method: `${control.method}-disabled` };
      const range = paginationRange();
      if (range?.total && range.end >= range.total)
        return { status: "end", method: "range" };

      if (control) {
        press(control.element);
        if (await changed(7000))
          return { status: "advanced", method: control.method };
      }
      // Language-independent fallback: Gmail addresses list pages directly in the URL.
      const target = pageHash(base, page + 1);
      if (locationRef.hash !== target) locationRef.hash = target;
      if (await changed(9000)) return { status: "advanced", method: "url" };
      // An empty list may only be slow to draw, so give it longer before calling it the end.
      if (!(await waitFor(() => visibleRows().length > 0, 8000, 200))) {
        locationRef.hash = pageHash(base, page);
        return { status: "end", method: "empty-page" };
      }
      return { status: "unconfirmed", method: "none" };
    }

    function isBackElement(element) {
      if (!isVisible(element) || inBody(element)) return false;
      if (
        element.matches?.(".ar6, .lS, [act='19'], [act='20']") ||
        element.querySelector?.(".ar6, .lS, [act='19'], [act='20']")
      ) {
        return true;
      }
      const label = [
        element.getAttribute?.("aria-label"),
        element.getAttribute?.("data-tooltip"),
        element.getAttribute?.("title"),
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase();
      if (!label) return false;
      return (
        label.startsWith("back") ||
        label.includes("back to") ||
        BACK_WORDS.some(
          (word) =>
            label === word ||
            label.startsWith(`${word} `) ||
            label.includes(` ${word}`),
        )
      );
    }

    function backControl() {
      const dedicated = all(SELECTORS.backButton).filter(
        (element) => isVisible(element) && !inBody(element),
      );
      if (dedicated.length) return dedicated[0];
      return (
        all(SELECTORS.buttons)
          .filter((element) => isVisible(element) && !inBody(element))
          .find(isBackElement) || null
      );
    }

    const SIDEBAR_LABELS = {
      "#all": [
        "all mail",
        "tous les messages",
        "alle e-mails",
        "todos",
        "tutti i messaggi",
        "вся почта",
        "सभी मेल",
        "すべてのメール",
      ],
      "#inbox": [
        "inbox",
        "boîte de réception",
        "posteingang",
        "recibidos",
        "posta in arrivo",
        "входящие",
        "इनबॉक्स",
        "受信トレイ",
      ],
      "#sent": [
        "sent",
        "messages envoyés",
        "gesendet",
        "enviados",
        "inviati",
        "отправленные",
        "भेजे गए",
        "送信済み",
      ],
      "#spam": ["spam", "courrier indésirable", "спам", "स्पैम", "迷惑メール"],
      "#trash": [
        "trash",
        "bin",
        "corbeille",
        "papierkorb",
        "papelera",
        "cestino",
        "корзина",
        "ट्रैश",
        "ゴミ箱",
      ],
    };

    function sidebarControl(targetBase) {
      const cleanBase = String(targetBase || "")
        .trim()
        .toLocaleLowerCase();
      if (!cleanBase || cleanBase === "#") return null;
      const links = all(SELECTORS.sidebarLinks).filter(
        (element) => isVisible(element) && !inBody(element),
      );
      const exact = links.find((element) => {
        const href = (element.getAttribute?.("href") || "").toLocaleLowerCase();
        return href.endsWith(cleanBase) || href.includes(`${cleanBase}/`);
      });
      if (exact) return exact;

      const labelWords = SIDEBAR_LABELS[cleanBase];
      if (labelWords) {
        const matched = links.find((element) => {
          const textAndTooltip = [
            element.textContent,
            element.getAttribute?.("data-tooltip"),
            element.getAttribute?.("aria-label"),
            element.getAttribute?.("title"),
          ]
            .filter(Boolean)
            .join(" ")
            .toLocaleLowerCase();
          return labelWords.some((word) => textAndTooltip.includes(word));
        });
        if (matched) return matched;
      }
      return null;
    }

    function accountEmail() {
      const titleMatch = String(documentRef.title || "").match(
        /[\w.+%-]+@[\w.-]+\.[a-z]{2,}/i,
      );
      if (titleMatch) return titleMatch[0].toLowerCase();
      const candidates = all(
        'a[aria-label*="@"], button[aria-label*="@"], [data-hovercard-id*="@"], [data-email*="@"]',
      );
      for (const element of candidates) {
        if (inBody(element)) continue;
        const raw = [
          element.getAttribute?.("data-email"),
          element.getAttribute?.("data-hovercard-id"),
          element.getAttribute?.("aria-label"),
        ]
          .filter(Boolean)
          .join(" ");
        const match = raw.match(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/i);
        if (match) return match[0].toLowerCase();
      }
      return "";
    }

    /** Returns to a list. Succeeds once no conversation fills the view, because a list may legitimately be empty now. */
    async function returnToList(listHash) {
      onStage("Returning to the list…");
      await closeComposeWindows();
      const settled = (timeout) =>
        waitFor(
          () => !isThreadOpen() || visibleRows().length > 0,
          timeout,
          120,
        );

      if (!isThreadOpen() && visibleRows().length > 0) {
        return true;
      }

      const back = backControl();
      if (back) {
        press(back);
        if (await settled(4000)) {
          await closeComposeWindows();
          return true;
        }
      }

      if (visibleRows().length > 0 && locationRef.hash === listHash) {
        return true;
      }

      if (isThreadOpen() && locationRef.hash !== listHash) {
        historyRef.back();
        if (await settled(3000)) {
          await closeComposeWindows();
          return true;
        }
      }

      const targetBase = parseView(listHash).base;
      const sidebar = sidebarControl(targetBase);
      if (sidebar) {
        press(sidebar);
        if (await settled(5000)) {
          await closeComposeWindows();
          return true;
        }
      }

      if (locationRef.hash !== listHash) {
        locationRef.hash = listHash;
      }
      if (await settled(6000)) {
        await closeComposeWindows();
        return true;
      }

      if (!isThreadOpen()) {
        await closeComposeWindows();
        return true;
      }

      await closeComposeWindows();
      throw new Error(
        "Could not return to the Gmail list. Go back to the list and resume.",
      );
    }

    function waitForRows(timeout = 8000) {
      return waitFor(() => (visibleRows().length ? true : null), timeout, 150);
    }

    function search(query) {
      const value = String(query ?? "").trim();
      if (!value) throw new Error("Enter at least one Gmail search filter.");
      const target = `#search/${encodeURIComponent(value)}`;
      if (locationRef.hash !== target) locationRef.hash = target;
      return target;
    }

    /** Read-only and content-free: counts and yes/no answers that can be shared safely in a bug report. */
    function compatibilityReport() {
      const rows = visibleRows();
      const report = {
        language: documentRef.documentElement?.lang || null,
        view: isThreadOpen() ? "conversation" : "list",
        list: {
          rowsVisible: rows.length,
          rowsWithGmailId: rows.filter(rowIdentity).length,
          rowsWithSender: rows.filter((row) =>
            row.querySelector(SELECTORS.rowSender),
          ).length,
          rowsWithSubject: rows.filter((row) =>
            row.querySelector(SELECTORS.rowSubject),
          ).length,
          olderControl: olderControl()?.method || "not found",
          rangeReadable: !!paginationRange(),
        },
      };
      if (isThreadOpen()) {
        const thread = extractThread();
        const attachments = thread.messages.flatMap(
          (message) => message.attachments,
        );
        report.conversation = {
          threadIdFound: !!thread.threadId,
          messageBlocks: messageBlocks().length,
          messagesWithBody: thread.messages.length,
          messagesNotExpanded: thread.messagesNotExpanded,
          sendersFound: thread.messages.filter((message) => message.from)
            .length,
          recipientsFound: thread.messages.filter(
            (message) => message.recipients.length,
          ).length,
          messageIdsFound: thread.messages.filter(
            (message) => message.messageId,
          ).length,
          datesDisplayed: thread.messages.filter(
            (message) => message.dateSource === "displayed",
          ).length,
          datesFromMessageId: thread.messages.filter(
            (message) => message.dateSource === "message-id",
          ).length,
          datesUnknown: thread.messages.filter(
            (message) => message.dateSource === "unknown",
          ).length,
          attachments: attachments.length,
          attachmentsWithDirectUrl: attachments.filter((item) => item.url)
            .length,
          attachmentsWithControl: attachments.filter((item) => item.canClick)
            .length,
          attachmentsWithSize: attachments.filter(
            (item) => item.sizeBytes != null,
          ).length,
          driveLinks: attachments.filter((item) => item.driveLink).length,
        };
      }
      return report;
    }

    return {
      listRows,
      listSignature,
      isThreadOpen,
      openThread,
      expandThread,
      extractThread,
      attachmentControlFor,
      press,
      nextPage,
      paginationRange,
      returnToList,
      waitForRows,
      waitFor,
      search,
      compatibilityReport,
      isComposeOpen,
      closeComposeWindows,
      isDraftRow,
      isUnsubscribeRow,
      lastOpenOutcome,
      accountEmail,
    };
  }

  return {
    parseView,
    comparableBase,
    parseSizeBytes,
    isAllowedDownloadUrl,
    create,
    SELECTORS,
    DRAFT_WORDS,
    UNSUBSCRIBE_SUBJECT_PATTERN,
  };
});
