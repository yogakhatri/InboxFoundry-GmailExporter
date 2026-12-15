// The side panel: the only user interface. It reads storage directly and asks the Gmail tab's script to act.
const {
  schema,
  jobMachine,
  gmailQuery,
  attachmentAnalysis,
  jobStore: store,
  exportEngine,
  exporter,
  pathSafety,
  reviewList,
  gmailAdapter,
  rfc822,
} = globalThis.InboxFoundry;

const CONSENT_KEY = "inboxFoundryPrivacyAcknowledgedV1";
const CURRENT_JOB_KEY = "inboxFoundryCurrentJobId";
const ACTIVE_EXPORT_KEY = "inboxFoundryActiveExport";
const FORM_KEY = "inboxFoundryForm";
const BATCH_COUNTER_KEY = "inboxFoundryNextBatchNumber";
const EXPORT_LOCK_TTL_MS = 10000;
const LARGE_SCAN_WARNING = 200;
const SECONDS_PER_THREAD = 3;
const CONTENT_FILES = [
  "lib/product-schema.js",
  "lib/job-machine.js",
  "lib/path-safety.js",
  "lib/gmail-date.js",
  "lib/gmail-adapter.js",
  "lib/filter-engine.js",
  "lib/gmail-original.js",
  "lib/rfc822-parser.js",
  "content.js",
];
const FORM_FIELD_IDS = [
  "scopeMode",
  "fFrom",
  "fTo",
  "fSubject",
  "fKeywords",
  "fAfter",
  "fBefore",
  "fLabel",
  "fFilename",
  "fFileType",
  "customQuery",
  "largerMb",
  "smallerMb",
  "inAnywhere",
  "incremental",
  "excludeUnsubscribe",
  "keepUnreadWhenPossible",
  "includeTerms",
  "excludeTerms",
  "includeMode",
  "matchType",
  "wholeWord",
  "caseSensitive",
  "threadMode",
  "ruleScope",
  "filenameExclude",
  "customExtensions",
  "minMb",
  "maxMb",
  "excludeClutter",
  "rootFolder",
  "folderTemplate",
  "contentMode",
  "includeRawHtml",
  "includeGmailUrls",
  "includeInternalIds",
  "redactAddresses",
  "pacingMs",
  "maxThreads",
  "maxInspected",
];
const STATE_LABELS = {
  draft: "Preparing",
  running: "Scanning",
  pausing: "Stopping",
  stopped: "Stopped",
  ready: "Ready to review",
  downloading: "Saving files",
  failed: "Needs attention",
  interrupted: "Interrupted",
};
const FILE_STATE_LABELS = {
  discovered: "not saved yet",
  skipped: "not requested",
  unavailable: "cannot download",
  pending: "queued",
  in_progress: "saving",
  complete: "saved",
  interrupted: "interrupted",
  failed: "failed",
  erased: "removed from Chrome",
};

const $ = (id) => document.getElementById(id);
const VIEW_ID =
  globalThis.crypto?.randomUUID?.() ||
  `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
let consented = false;
let currentJob = null;
let shownJobKey = "";
let missedPings = 0;
const fullTabMode = location.search.includes("view=review");
let threadsById = new Map();
let lastStage = "";
let lastTotal = null;
let hasGmailTab = true;
let threadReview = null;
let fileReview = null;
let lastStatus = null;
let exporting = false;
let remoteExport = null;
let pendingPassphrase = "";
let activeExportJobId = null;
let activeExportStage = "";
let exportHeartbeatTimer = null;

function isRemoteExportAlive(entry) {
  if (!entry || entry.ownerViewId === VIEW_ID) return false;
  const stamp = Number(entry.heartbeatAt || entry.startedAt || 0);
  return Date.now() - stamp < EXPORT_LOCK_TTL_MS;
}

function isExportBusy() {
  return (
    exporting ||
    !!(
      isRemoteExportAlive(remoteExport) &&
      (!currentJob || remoteExport.jobId === currentJob.id)
    )
  );
}

let lastExportStamp = 0;
async function writeExportLock(jobId, stage) {
  const now = Date.now();
  lastExportStamp = now;
  await chrome.storage.local
    .set({
      [ACTIVE_EXPORT_KEY]: {
        jobId,
        ownerViewId: VIEW_ID,
        stage,
        startedAt: now,
        heartbeatAt: now,
      },
    })
    .catch(() => {});
}

async function setActiveExport(jobId, stage = "") {
  if (!jobId) {
    lastExportStamp = 0;
    activeExportJobId = null;
    activeExportStage = "";
    if (exportHeartbeatTimer) {
      clearInterval(exportHeartbeatTimer);
      exportHeartbeatTimer = null;
    }
    await chrome.storage.local.remove(ACTIVE_EXPORT_KEY).catch(() => {});
    return;
  }
  activeExportJobId = jobId;
  activeExportStage = stage;
  if (!exportHeartbeatTimer) {
    exportHeartbeatTimer = setInterval(() => {
      if (exporting && activeExportJobId)
        writeExportLock(activeExportJobId, activeExportStage);
    }, 2000);
  }
  const now = Date.now();
  if (stage && now - lastExportStamp < 400) return;
  await writeExportLock(jobId, stage);
}

// ---- In-panel confirmation (never blocks side panel with native modal popups) ----

let pendingConfirmResolve = null;

function resolveConfirm(accepted) {
  const resolve = pendingConfirmResolve;
  pendingConfirmResolve = null;
  $("confirmDialog").hidden = true;
  if (resolve) resolve(accepted);
}

function askConfirm({
  title = "Please confirm",
  message,
  acceptLabel = "Continue",
  danger = false,
}) {
  if (pendingConfirmResolve) resolveConfirm(false);
  $("confirmTitle").textContent = title;
  $("confirmMessage").textContent = message;
  const accept = $("confirmAccept");
  accept.textContent = acceptLabel;
  accept.className = danger ? "danger" : "";
  $("confirmDialog").classList.toggle("is-danger", !!danger);
  $("confirmDialog").hidden = false;
  $("confirmDialog").scrollIntoView?.({ block: "nearest" });
  (danger ? $("confirmCancel") : accept).focus();
  return new Promise((resolve) => {
    pendingConfirmResolve = resolve;
  });
}

// ---- Messages: stay on screen until dismissed or replaced, so an error can't vanish unread ----

function notice(message, kind = "error") {
  $("noticeText").textContent = message || "";
  $("notice").hidden = !message;
  $("notice").classList.toggle("info", kind === "info");
}

function guarded(handler) {
  return async (event) => {
    try {
      await handler(event);
    } catch (error) {
      notice(friendlyError(error));
    }
  };
}

function friendlyError(error) {
  const text = error?.message || String(error);
  if (/quota|QuotaExceeded/i.test(text))
    return "Your disk or browser storage is full. Free some space or delete old batches, then resume.";
  return text;
}

// ---- Talking to Gmail ----

async function activeGmailTab(targetJob = currentJob) {
  // A full-tab review isn't beside Gmail, so match the job's tab or account slot first.
  if (fullTabMode) {
    const tabs = await chrome.tabs.query({ url: "https://mail.google.com/*" });
    if (targetJob?.ownerTabId != null) {
      const exact = tabs.find((tab) => tab.id === targetJob.ownerTabId);
      if (exact) return exact;
    }
    if (targetJob?.accountSlot != null) {
      const slotMatch = tabs.find((tab) =>
        tab.url?.includes(`/mail/u/${targetJob.accountSlot}/`),
      );
      if (slotMatch) return slotMatch;
    }
    return tabs.find((tab) => tab.active) || tabs[0] || null;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab?.id && tab.url?.startsWith("https://mail.google.com/")
    ? tab
    : null;
}

async function openOrFocusGmail() {
  const existing = (
    await chrome.tabs.query({ url: "https://mail.google.com/*" })
  )[0];
  if (existing?.id) {
    await chrome.tabs.update(existing.id, { active: true });
    if (existing.windowId != null)
      await chrome.windows?.update?.(existing.windowId, { focused: true }).catch(() => {});
  } else {
    await chrome.tabs.create({ url: "https://mail.google.com/" });
  }
  await tick();
}

async function requireGmailTab() {
  const tab = await activeGmailTab();
  if (!tab) throw new Error("Open Gmail in this window first, then try again.");
  return tab;
}

function askTab(tabId, type, extra = {}) {
  return chrome.tabs.sendMessage(tabId, { type, ...extra });
}

/** Loads the Gmail script only when it's needed, so InboxFoundry does nothing in Gmail until asked. */
async function ensureInjected(tabId) {
  try {
    if ((await askTab(tabId, "PING"))?.alive) return;
  } catch {
    // Not there yet: inject below.
  }
  await chrome.scripting.executeScript({
    target: { tabId },
    files: CONTENT_FILES,
  });
}

async function command(type, extra = {}, tabId = null) {
  const id = tabId ?? (await requireGmailTab()).id;
  await ensureInjected(id);
  const response = await askTab(id, type, extra);
  if (!response?.ok)
    throw new Error(
      response?.error ||
        "Gmail did not respond. Reload the Gmail tab and try again.",
    );
  return response;
}

// ---- The form ----

const selectedIntent = () =>
  document.querySelector('input[name="intent"]:checked')?.value ||
  "attachments";
const checkedValues = (id) =>
  [...$(id).querySelectorAll("input:checked")].map((input) => input.value);
const megabytes = (id) => {
  const value = Number($(id).value);
  return $(id).value !== "" && Number.isFinite(value) && value >= 0
    ? Math.round(value * 1048576)
    : null;
};

function usesSearchFields() {
  return ["current-view", "current-page"].includes($("scopeMode").value);
}

function buildQuery() {
  if (!usesSearchFields()) return "";
  const intent = selectedIntent();
  const fileTerms = schema.parseTerms($("fFilename").value);
  return gmailQuery.build({
    raw: $("customQuery").value,
    keywords: $("fKeywords").value,
    from: $("fFrom").value,
    to: $("fTo").value,
    subject: $("fSubject").value,
    label: $("fLabel").value,
    filename: intent !== "emails" && fileTerms.length === 1 ? fileTerms[0] : "",
    after: $("fAfter").value,
    before: $("fBefore").value,
    largerMb: $("largerMb").value,
    smallerMb: $("smallerMb").value,
    hasAttachment: intent === "attachments",
    inAnywhere: $("inAnywhere").checked,
  });
}

function readConfig() {
  const intent = selectedIntent();
  const fileType = $("fFileType").value;
  const filenameInclude =
    intent === "emails" ? [] : schema.parseTerms($("fFilename").value);
  const filenameExclude = schema.parseTerms($("filenameExclude").value);
  const customExtensions = schema.parseTerms($("customExtensions").value);
  const minBytes = megabytes("minMb");
  const maxBytes = megabytes("maxMb");
  const hasFileRules =
    fileType !== "all" ||
    filenameInclude.length ||
    filenameExclude.length ||
    customExtensions.length ||
    minBytes != null ||
    maxBytes != null;
  const typeGroups = fileType === "all" ? ["all"] : [fileType];
  return schema.normalizeConfig({
    source: {
      mode: $("scopeMode").value,
      gmailQuery: buildQuery(),
      incremental: $("incremental").checked,
      keepUnreadWhenPossible: $("keepUnreadWhenPossible").checked,
      pacingMs: Number($("pacingMs").value),
      maxMatchedThreads: $("maxThreads").value,
      maxInspectedThreads: $("maxInspected").value,
    },
    email: {
      includeTerms: schema.parseTerms($("includeTerms").value),
      excludeTerms: schema.parseTerms($("excludeTerms").value),
      excludeUnsubscribe: $("excludeUnsubscribe").checked,
      includeMode: $("includeMode").value,
      matchType: $("matchType").value,
      wholeWord: $("wholeWord").checked,
      caseSensitive: $("caseSensitive").checked,
      fields: checkedValues("fields"),
      threadMode: $("threadMode").value,
      ruleScope: $("ruleScope").value,
      // Gmail searches whole conversations, so a date range only trims messages locally in this mode.
      dateFrom:
        usesSearchFields() && $("threadMode").value === "matching-messages"
          ? $("fAfter").value
          : "",
      dateTo:
        usesSearchFields() && $("threadMode").value === "matching-messages"
          ? $("fBefore").value
          : "",
      requireMatchingAttachment: intent === "attachments" && !!hasFileRules,
    },
    attachments: {
      action: intent === "emails" ? "none" : hasFileRules ? "matching" : "all",
      typeGroups,
      customExtensions,
      filenameInclude,
      filenameExclude,
      excludeClutter: $("excludeClutter").checked,
      minBytes,
      maxBytes,
    },
    destination: { rootFolder: $("rootFolder").value.trim() || "InboxFoundry" },
    output: {
      formats: checkedValues("formats"),
      contentMode: $("contentMode").value,
      includeRawHtml: $("includeRawHtml").checked,
      includeGmailUrls: $("includeGmailUrls").checked,
      includeInternalIds: $("includeInternalIds").checked,
      redactAddresses: $("redactAddresses").checked,
      folderTemplate: $("folderTemplate").value.trim() || "{index} - {subject}",
    },
  });
}

function validatedConfig() {
  const config = readConfig();
  const { email, attachments } = config;
  if (
    !email.fields.length &&
    (email.includeTerms.length || email.excludeTerms.length)
  )
    throw new Error("Tick at least one place to look for your terms.");
  if (
    $("fAfter").value &&
    $("fBefore").value &&
    $("fAfter").value > $("fBefore").value
  )
    throw new Error('The "From date" is after the "To date".');
  if (
    attachments.minBytes != null &&
    attachments.maxBytes != null &&
    attachments.minBytes > attachments.maxBytes
  )
    throw new Error("The minimum file size is larger than the maximum.");
  return config;
}

const FORM_VERSION = 2;

function readForm() {
  const form = {
    formVersion: FORM_VERSION,
    intent: selectedIntent(),
    fields: checkedValues("fields"),
  };
  for (const id of FORM_FIELD_IDS) {
    const element = $(id);
    form[id] = element.type === "checkbox" ? element.checked : element.value;
  }
  return form;
}

function writeForm(saved) {
  if (!saved) return;
  const form = { ...saved };
  // Earlier versions stopped after 1,000 conversations and skipped unsubscribe mail by default.
  if ((form.formVersion || 1) < 2) {
    if (String(form.maxThreads) === "1000") form.maxThreads = "100000";
    if (String(form.maxInspected) === "5000") form.maxInspected = "100000";
    form.excludeUnsubscribe = false;
  }
  for (const id of FORM_FIELD_IDS) {
    const element = $(id);
    if (form[id] === undefined) continue;
    if (element.type === "checkbox") element.checked = !!form[id];
    else element.value = form[id];
  }
  const intent = document.querySelector(
    `input[name="intent"][value="${form.intent}"]`,
  );
  if (intent) intent.checked = true;
  if (Array.isArray(form.fields)) {
    for (const input of $("fields").querySelectorAll("input"))
      input.checked = form.fields.includes(input.value);
  }
}

function refreshFormHints() {
  const query = buildQuery();
  const scope = $("scopeMode").value;
  $("searchFields").hidden = !usesSearchFields();
  $("fileFields").hidden = selectedIntent() === "emails";
  if (!usesSearchFields()) {
    $("queryLabelText").textContent = "Will scan";
    $("queryPreview").textContent =
      scope === "selected"
        ? "the conversations you ticked in Gmail"
        : "the conversation you have open";
  } else if (query) {
    $("queryLabelText").textContent = "Gmail search";
    $("queryPreview").textContent = query;
  } else {
    $("queryLabelText").textContent = "Will scan";
    $("queryPreview").textContent = "whatever Gmail is showing now";
  }
  chrome.storage.local.set({ [FORM_KEY]: readForm() }).catch(() => {});
}

// ---- Job display ----

function formatBytes(value) {
  const size = Number(value);
  if (value == null || !Number.isFinite(size)) return "size unknown";
  if (size < 1024) return `${size} B`;
  if (size < 1048576) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1048576).toFixed(1)} MB`;
}

function makeRow({ name, meta, snippet, badge, problem, omitted, link }) {
  const row = document.createElement("label");
  row.className = `file-row${omitted ? " is-omitted" : ""}`;
  const main = document.createElement("span");
  const title = document.createElement("span");
  title.className = "file-name";
  title.textContent = name || "(No name)";
  const detail = document.createElement("span");
  detail.className = "file-meta";
  detail.textContent = meta || "";
  main.append(title, detail);
  if (snippet) {
    const text = document.createElement("span");
    text.className = "file-snippet";
    text.textContent = snippet;
    main.append(text);
  }
  if (link) {
    const anchor = document.createElement("a");
    anchor.href = link;
    anchor.target = "_blank";
    anchor.rel = "noopener";
    anchor.textContent = "Open in Gmail";
    anchor.setAttribute("aria-label", `Open "${name}" in Gmail`);
    main.append(anchor);
  }
  const state = document.createElement("span");
  state.className = `state${problem ? " problem" : ""}`;
  state.textContent = badge || "";
  row.append(main, state);
  return row;
}

function threadRow(thread) {
  const notes = [
    thread.fromName ? `${thread.fromName} <${thread.from}>` : thread.from,
    thread.date ? thread.date.slice(0, 10) : "date unknown",
    `${thread.messageCount || 0} message(s)`,
    `${thread.attachmentCount || 0} file(s)`,
    thread.wasUnread ? "was unread" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const incomplete = (thread.warnings || []).length > 0;
  return makeRow({
    name: thread.subject || "(No subject)",
    meta: notes,
    snippet: thread.snippet,
    badge: incomplete ? "may be incomplete" : "",
    problem: incomplete,
    omitted: thread.excluded,
    link: /^https:\/\/mail\.google\.com[:/]/.test(thread.url || "")
      ? thread.url
      : null,
  });
}

function fileChoosable(file) {
  return (
    !["skipped", "unavailable"].includes(file.state) &&
    file.state !== "in_progress"
  );
}

function fileRow(file) {
  const problem = ["failed", "interrupted", "erased", "unavailable"].includes(
    file.state,
  );
  const parent = threadsById.get(file.threadId);
  let badge = FILE_STATE_LABELS[file.state] || file.state;
  if (file.driveLink) badge = "Drive link";
  const why = (file.reasons || [])
    .filter((reason) => reason !== "attachment-rules")
    .join(", ");
  const meta = [
    formatBytes(file.sizeBytes),
    file.subject,
    why && `rule: ${why}`,
    parent?.excluded ? "its conversation is not selected" : "",
    file.error,
  ]
    .filter(Boolean)
    .join(" · ");
  return makeRow({
    name: file.fileName,
    meta,
    badge,
    problem,
    omitted: !file.selected || parent?.excluded,
  });
}

function buildReviewLists() {
  const onError = (error) => notice(friendlyError(error));
  threadReview = new reviewList.ReviewList({
    listEl: $("threadList"),
    searchEl: $("threadSearch"),
    filterEl: $("threadFilter"),
    sortEl: $("threadSort"),
    countEl: $("threadsCount"),
    tickShownEl: $("tickThreads"),
    untickShownEl: $("untickThreads"),
    undoEl: $("undoThreads"),
    showOmittedEl: $("omittedThreads"),
    emptyText: "No conversations matched.",
    searchText: (thread) =>
      [
        thread.subject,
        thread.from,
        thread.fromName,
        thread.snippet,
        thread.date,
      ].join(" "),
    isSelected: (thread) => !thread.excluded,
    isChoosable: () => true,
    setSelected: (thread, value) => {
      thread.excluded = !value;
    },
    persist: (ids, value) =>
      store.updateThreads(currentJob.id, (row) =>
        ids.has(row.id) ? { excluded: !value } : null,
      ),
    renderRow: threadRow,
    filters: {
      selected: (thread) => !thread.excluded,
      omitted: (thread) => thread.excluded,
      files: (thread) => thread.attachmentCount > 0,
      nofiles: (thread) => !thread.attachmentCount,
      unread: (thread) => thread.wasUnread,
      check: (thread) => (thread.warnings || []).length > 0,
    },
    sorts: {
      newest: (a, b) => String(b.date).localeCompare(String(a.date)),
      oldest: (a, b) => String(a.date).localeCompare(String(b.date)),
      sender: (a, b) =>
        String(a.fromName || a.from).localeCompare(
          String(b.fromName || b.from),
        ),
      subject: (a, b) => String(a.subject).localeCompare(String(b.subject)),
    },
    onChange: () => {
      fileReview.refresh();
      updateSaveLine();
    },
    onError,
  });
  const isGroup = (file, ...groups) =>
    (file.classification?.groups || []).some((group) => groups.includes(group));
  fileReview = new reviewList.ReviewList({
    listEl: $("fileList"),
    searchEl: $("fileSearch"),
    filterEl: $("fileFilter"),
    sortEl: $("fileSort"),
    countEl: $("filesCount"),
    tickShownEl: $("tickFiles"),
    untickShownEl: $("untickFiles"),
    undoEl: $("undoFiles"),
    showOmittedEl: $("omittedFiles"),
    emptyText: "No files were found.",
    searchText: (file) =>
      [
        file.fileName,
        file.subject,
        file.classification?.extension,
        ...(file.classification?.groups || []),
      ].join(" "),
    isSelected: (file) => !!file.selected,
    isChoosable: fileChoosable,
    setSelected: (file, value) => {
      file.selected = value;
    },
    persist: (ids, value) =>
      store.updateAttachments(currentJob.id, (row) =>
        ids.has(row.id) ? { selected: value } : null,
      ),
    renderRow: fileRow,
    filters: {
      selected: (file) => file.selected,
      omitted: (file) => !file.selected,
      pdf: (file) => isGroup(file, "pdf"),
      image: (file) => isGroup(file, "image"),
      office: (file) =>
        isGroup(file, "document", "spreadsheet", "presentation"),
      problem: (file) =>
        ["failed", "interrupted", "erased", "unavailable"].includes(file.state),
    },
    sorts: {
      name: (a, b) => String(a.fileName).localeCompare(String(b.fileName)),
      largest: (a, b) => (b.sizeBytes ?? -1) - (a.sizeBytes ?? -1),
      smallest: (a, b) => (a.sizeBytes ?? Infinity) - (b.sizeBytes ?? Infinity),
    },
    onChange: updateSaveLine,
    onError,
  });
}

function saveCounts() {
  const threads = threadReview.items;
  const keptThreads = threads.filter((thread) => !thread.excluded).length;
  const keptFiles = fileReview.items.filter(
    (file) =>
      file.selected &&
      fileChoosable(file) &&
      !threadsById.get(file.threadId)?.excluded,
  ).length;
  return { threads: threads.length, keptThreads, keptFiles };
}

function selectedSaveMode() {
  return (
    document.querySelector('input[name="saveMode"]:checked')?.value || "zip"
  );
}

function syncSaveModeUi() {
  const canFolder = typeof window.showDirectoryPicker === "function";
  $("saveModeFolderWrap").hidden = !canFolder;
  $("saveModeFolder").disabled = !canFolder;
  if (!canFolder && selectedSaveMode() === "folder") {
    const zipRadio = document.querySelector('input[name="saveMode"][value="zip"]');
    if (zipRadio) zipRadio.checked = true;
  }
  const mode = selectedSaveMode();
  const manifest = document.querySelector('#formats input[value="manifest"]');
  if (manifest) {
    const alwaysIncluded = mode === "zip" || mode === "folder";
    manifest.disabled = alwaysIncluded;
    if (alwaysIncluded) manifest.checked = true;
  }
  const orig = document.querySelector('#formats input[value="original"]');
  if (orig) orig.disabled = mode === "separate";
}

function updateSaveLine() {
  syncSaveModeUi();
  if (!threadReview) return;
  const { threads, keptThreads, keptFiles } = saveCounts();
  const mode = selectedSaveMode();
  const suffix =
    mode === "zip"
      ? " in one ZIP"
      : mode === "folder"
        ? " directly to a folder"
        : "";
  $("saveLine").textContent =
    `${keptThreads} of ${threads} conversation(s) and ${keptFiles} file(s) will be saved${suffix}.`;
  $("save").textContent =
    mode === "zip"
      ? "Save ZIP"
      : mode === "folder"
        ? "Choose folder & save…"
        : "Save";
  $("saveSummary").textContent =
    mode === "zip"
      ? "One ZIP with everything"
      : mode === "folder"
        ? "Direct to a chosen folder"
        : "Separate files";
}

function showView(view) {
  const review = view === "review" && !!currentJob;
  $("searchSection").hidden = review || fullTabMode;
  $("reviewSection").hidden = !review;
  $("tabSearch").toggleAttribute("aria-current", !review);
  $("tabReview").toggleAttribute("aria-current", review);
  if (review) $("tabReview").setAttribute("aria-current", "page");
  else $("tabSearch").setAttribute("aria-current", "page");
}

async function renderFailed() {
  $("failedList").replaceChildren();
  let count = 0;
  for await (const thread of store.iterateThreads(currentJob.id)) {
    if (thread.outcome !== "failed") continue;
    count++;
    if (count <= 50)
      $("failedList").append(
        makeRow({
          name: `Conversation ${thread.seq + 1}`,
          meta: thread.error,
          badge: `tried ${thread.attempts || 1}x`,
          problem: true,
        }),
      );
  }
  $("failedPanel").hidden = !count;
  $("failedCount").textContent = String(count);
}

async function renderReviewLists() {
  const [threads, files] = await Promise.all([
    store.matchedThreads(currentJob.id),
    store.allAttachments(currentJob.id),
  ]);
  threadsById = new Map(threads.map((thread) => [thread.id, thread]));
  threadReview.setItems(threads);
  fileReview.setItems(files);
  updateSaveLine();
  await renderFailed();
}

function renderWarnings(job, counts) {
  const items = [];
  for (const reason of exporter.partialReasons(job)) {
    if (reason !== "stopped" || job.status === "stopped")
      items.push(exporter.REASON_TEXT[reason] || reason);
  }
  if (job.counters.unread > 0)
    items.push(
      `${job.counters.unread} conversation(s) were unread and are now marked as read in Gmail.`,
    );
  if (counts?.unavailable)
    items.push(
      `${counts.unavailable} file(s) can't be downloaded here, such as Google Drive links. They are listed in the file list.`,
    );
  if (job.lastError) items.push(job.lastError);
  $("warnings").replaceChildren(
    ...items.map((text) => {
      const item = document.createElement("li");
      item.textContent = text;
      return item;
    }),
  );
  $("warnings").hidden = !items.length;
}

async function renderJob() {
  const job = currentJob;
  const active = jobMachine.isActive(job);
  const busyExport = isExportBusy();
  const counters = job?.counters;
  $("jobState").textContent = job
    ? STATE_LABELS[job.status] || job.status
    : "Idle";
  $("metricsGrid").hidden = !job;
  $("consentHint").hidden = consented;
  $("inspected").textContent = counters?.inspected ?? 0;
  $("matched").textContent = counters?.matched ?? 0;
  $("rejected").textContent =
    (counters?.rejected ?? 0) + (counters?.unchanged ?? 0);
  $("failedThreads").textContent = counters?.failed ?? 0;
  $("start").disabled = !consented || active || busyExport;
  $("startEverything").disabled = !consented || active || busyExport;
  $("preview").disabled = !consented || active || busyExport;
  $("stop").hidden = !active;
  $("stop").disabled = !active;
  const scanDone = !!job?.scanFinishedAt && job.phase === "download";
  const resumable =
    !!job && !active && !busyExport && !scanDone && jobMachine.isResumable(job);
  $("resume").hidden = !resumable;
  $("resume").disabled = !resumable;
  $("save").disabled = !job || active || busyExport || job.status === "draft";
  $("tabReview").disabled = !job || active;
  const showOpenGmail = !hasGmailTab && !active && !busyExport;
  const showRaiseLimit =
    !!job &&
    !active &&
    !busyExport &&
    job.status === "stopped" &&
    job.stopReason === "limit" &&
    ((job.partialReasons || []).includes("limit-matched") ||
      (job.partialReasons || []).includes("limit-inspected"));
  if (!job) {
    $("warnings").hidden = true;
    $("progressBarWrap").hidden = true;
    $("openGmail").hidden = !showOpenGmail;
    $("quickRaiseResume").hidden = true;
    $("quickRetryFiles").hidden = true;
    $("quickActions").hidden = !showOpenGmail;
    showView("search");
    return;
  }
  // Finishing a scan moves straight to review, so the results are never hidden below the search form.
  if (active) showView(fullTabMode ? "review" : "search");
  else if (
    fullTabMode ||
    (lastStatus &&
      lastStatus !== job.status &&
      lastStatus !== "draft" &&
      jobMachine.isActive({ status: lastStatus }))
  )
    showView("review");
  lastStatus = job.status;
  const counts = await store.attachmentCounts(job.id);
  $("filesDone").textContent = counts.complete;
  const problems =
    counts.failed +
    counts.interrupted +
    counts.erased +
    (active ? 0 : counts.pending);
  $("filesProblem").textContent = problems;
  $("retryFailed").disabled = active || busyExport || !problems;
  $("deleteBatch").disabled = active || busyExport;
  const showRetryFiles = !active && !busyExport && problems > 0;
  $("openGmail").hidden = !showOpenGmail;
  $("quickRaiseResume").hidden = !showRaiseLimit;
  $("quickRetryFiles").hidden = !showRetryFiles;
  if (showRetryFiles)
    $("quickRetryFiles").textContent = `Retry ${problems} pending/failed file(s)`;
  $("quickActions").hidden = !(showOpenGmail || showRaiseLimit || showRetryFiles);
  if (active && job.phase === "scan" && lastTotal > 0) {
    const pct = Math.min(
      100,
      Math.max(2, Math.round(((counters?.inspected || 0) / lastTotal) * 100)),
    );
    $("progressBar").style.width = `${pct}%`;
    $("progressBarWrap").hidden = false;
  } else {
    $("progressBarWrap").hidden = true;
  }
  $("reviewTitle").textContent = job.name;
  $("reviewSummary").textContent =
    `${counters.matched} conversation(s) matched from ${counters.inspected} opened.${job.savedAt ? ` Last saved ${new Date(job.savedAt).toLocaleString()}.` : ""}`;
  renderWarnings(job, counts);
  // Rebuild the lists only when the job's shape changes, so ticking a box is never undone by the refresh.
  const key = active
    ? `${job.id}|active`
    : `${job.id}|${job.status}|${counters.matched}|${counters.failed}|${counts.complete}|${problems}`;
  if (key !== shownJobKey && !active) {
    shownJobKey = key;
    await renderReviewLists();
  }
}

async function setCurrentJob(jobId) {
  currentJob = jobId ? await store.getJob(jobId) : null;
  shownJobKey = "";
  if (!currentJob) {
    threadsById.clear();
    threadReview?.setItems([]);
    fileReview?.setItems([]);
    $("failedList").replaceChildren();
    $("failedPanel").hidden = true;
    $("previewResult").hidden = true;
    lastStatus = null;
  }
  await chrome.storage.local.set({ [CURRENT_JOB_KEY]: currentJob?.id || null });
}

async function checkActiveJob() {
  const job = currentJob;
  if (!jobMachine.isActive(job)) return;
  let status = null;
  try {
    if (job.ownerTabId != null)
      status = await chrome.tabs.sendMessage(job.ownerTabId, {
        type: "GET_STATUS",
      });
  } catch {
    status = null;
  }
  if (status?.ok && status.running && status.jobId === job.id) {
    missedPings = 0;
    lastStage = status.stage;
    if (status.total) lastTotal = status.total;
    if (status.hidden)
      lastStage +=
        " (this Gmail tab is in the background, so it may run slowly)";
    return;
  }
  // Allow for a moment between the job row being written and the script reporting it.
  missedPings++;
  if (missedPings >= 4) {
    missedPings = 0;
    await store.patchJob(job.id, {
      status: "interrupted",
      leaseExpiresAt: null,
      lastError:
        "The Gmail tab was reloaded or closed. Everything captured so far is kept. Resume to continue.",
    });
    currentJob = await store.getJob(job.id);
  }
}

async function tick() {
  hasGmailTab = !!(await activeGmailTab().catch(() => null));
  if (remoteExport && !isRemoteExportAlive(remoteExport)) {
    remoteExport = null;
    await chrome.storage.local.remove(ACTIVE_EXPORT_KEY).catch(() => {});
  }
  if (currentJob) {
    await checkActiveJob();
    currentJob = await store.getJob(currentJob.id);
    if (!currentJob) shownJobKey = "";
  }
  const busyExport = isExportBusy();
  if (currentJob) {
    const active = jobMachine.isActive(currentJob);
    if (active) {
      const { inspected = 0 } = currentJob.counters;
      const started = Date.parse(currentJob.startedAt || currentJob.createdAt);
      const minutes = Math.max(1 / 60, (Date.now() - started) / 60000);
      const perMin = inspected / minutes;
      let rateText = `${perMin.toFixed(1)} conversations a minute`;
      if (lastTotal > 0 && inspected > 0 && perMin > 0) {
        const remaining = Math.max(0, lastTotal - inspected);
        const eta = Math.ceil(remaining / perMin);
        rateText = `${inspected} of ~${lastTotal} · ${perMin.toFixed(1)}/min${eta ? ` · ~${eta} min left` : ""}`;
      }
      $("rate").textContent = currentJob.phase === "scan" ? rateText : "";
    } else {
      lastTotal = null;
      $("rate").textContent = "";
    }
    if (!exporting) {
      $("status").textContent = active
        ? lastStage || "Working…"
        : remoteExport && remoteExport.jobId === currentJob.id
          ? remoteExport.stage || "Saving in another window…"
          : statusSentence(currentJob);
    }
    if (!active && currentJob.pendingExport && !busyExport)
      await continueExport();
  } else if (!exporting) {
    $("status").textContent = hasGmailTab
      ? "Ready"
      : "Open Gmail in this window to begin";
    $("rate").textContent = "";
  }
  await renderJob();
}

function statusSentence(job) {
  switch (job.status) {
    case "ready":
      return job.savedAt
        ? "Saved. You can save again or start a new search."
        : "Scan finished. Review the results, then save.";
    case "stopped":
      return job.stopReason === "limit"
        ? "Stopped at your safety limit. Raise it and resume to continue."
        : "Stopped safely. Everything captured so far is kept.";
    case "interrupted":
      return "Interrupted. Everything captured so far is kept.";
    case "failed":
      return "This job needs attention.";
    default:
      return STATE_LABELS[job.status] || job.status;
  }
}

// ---- Scan actions ----

async function confirmLargeScan(tabId, config) {
  if (config.source.mode !== "current-view" || config.source.gmailQuery)
    return true;
  const view = await command("VIEW_INFO", {}, tabId);
  if (!view.total || view.total < LARGE_SCAN_WARNING) return true;
  const minutes = Math.ceil((view.total * SECONDS_PER_THREAD) / 60);
  return askConfirm({
    title: "Large Gmail scan",
    message: `Gmail shows about ${view.total} conversations here. InboxFoundry will open each one (marking them as read), which could take ${minutes} minutes or more. Continue?`,
    acceptLabel: "Start scan",
  });
}

/** A readable name for a Gmail list, such as "All Mail" for #all. */
function viewName(base) {
  const names = {
    "#all": "All Mail",
    "#inbox": "Inbox",
    "#sent": "Sent",
    "#starred": "Starred",
    "#imp": "Important",
    "#spam": "Spam",
    "#trash": "Trash",
    "#drafts": "Drafts",
    "#snoozed": "Snoozed",
    "#scheduled": "Scheduled",
  };
  const value = String(base || "");
  if (names[value]) return names[value];
  const [kind, ...rest] = value.replace(/^#/, "").split("/");
  let detail = rest.join("/");
  try {
    detail = decodeURIComponent(detail.replace(/\+/g, " "));
  } catch {
    // Keep it as it is.
  }
  if (kind === "label") return `the label "${detail}"`;
  if (kind === "search") return `the search "${detail}"`;
  if (kind === "category") return `the ${detail} category`;
  return value || "this view";
}

/** Everything Gmail shows in the current view: no search, no rules, every message and every file. */
function everythingConfig() {
  const base = readConfig();
  return schema.normalizeConfig({
    source: {
      ...base.source,
      mode: "current-view",
      gmailQuery: "",
      maxMatchedThreads: Math.max(100000, base.source.maxMatchedThreads),
      maxInspectedThreads: Math.max(100000, base.source.maxInspectedThreads),
    },
    email: {
      includeTerms: [],
      excludeTerms: [],
      excludeUnsubscribe: false,
      threadMode: "whole-thread",
      ruleScope: "single-message",
      dateFrom: "",
      dateTo: "",
      requireMatchingAttachment: false,
    },
    attachments: { action: "all", typeGroups: ["all"], excludeClutter: false },
    destination: base.destination,
    output: { ...base.output, contentMode: "full" },
  });
}

async function startEverything() {
  notice("");
  const tab = await requireGmailTab();
  const view = await command("VIEW_INFO", {}, tab.id);
  const size = view.total
    ? `about ${view.total} conversations`
    : "every conversation";
  const minutes = view.total
    ? ` This may take ${Math.ceil((view.total * SECONDS_PER_THREAD) / 60)} minutes or more; you can stop and resume at any time.`
    : "";
  const ok = await askConfirm({
    title: "Save everything in this Gmail view",
    message: `Save ${size} in ${viewName(view.base)}, every message and attachment? Each conversation is opened, which marks it as read.${minutes}`,
    acceptLabel: "Start export scan",
  });
  if (!ok) return;
  await beginScan(tab, everythingConfig());
}

async function startScan() {
  notice("");
  const config = validatedConfig();
  const tab = await requireGmailTab();
  if (!(await confirmLargeScan(tab.id, config))) return;
  await beginScan(tab, config);
}

async function beginScan(tab, config) {
  const response = await command("START_SCAN", { config }, tab.id);
  lastStage = "Starting…";
  missedPings = 0;
  $("previewResult").hidden = true;
  await setCurrentJob(response.jobId);
  await loadBatches();
  await tick();
}

async function resumeScan() {
  notice("");
  const overrides = {
    maxMatchedThreads: $("maxThreads").value,
    maxInspectedThreads: $("maxInspected").value,
  };
  if (
    currentJob.stopReason === "limit" &&
    Number(overrides.maxMatchedThreads) <=
      currentJob.config.source.maxMatchedThreads &&
    currentJob.partialReasons.includes("limit-matched")
  ) {
    throw new Error(
      'This batch stopped at its limit. Raise "Stop after matching" under More options, then resume.',
    );
  }
  if (
    currentJob.stopReason === "limit" &&
    Number(overrides.maxInspectedThreads) <=
      currentJob.config.source.maxInspectedThreads &&
    currentJob.partialReasons.includes("limit-inspected")
  ) {
    throw new Error(
      'This batch stopped at its limit. Raise "Stop after opening" under More options, then resume.',
    );
  }
  const tab = await requireGmailTab();
  await command("RESUME_SCAN", { jobId: currentJob.id, overrides }, tab.id);
  lastStage = "Resuming…";
  missedPings = 0;
  await tick();
}

async function quickRaiseAndResume() {
  if (!currentJob) return;
  const source = currentJob.config?.source || {};
  if (currentJob.partialReasons?.includes("limit-matched")) {
    const base = Number(source.maxMatchedThreads) || 1000;
    $("maxThreads").value = String(base + (base >= 100000 ? 100000 : 1000));
  }
  if (currentJob.partialReasons?.includes("limit-inspected")) {
    const base = Number(source.maxInspectedThreads) || 1000;
    $("maxInspected").value = String(base + (base >= 100000 ? 100000 : 1000));
  }
  refreshFormHints();
  await resumeScan();
}

function resetSearchForm(includeAllDefaults = false) {
  for (const id of [
    "fFrom",
    "fTo",
    "fSubject",
    "fKeywords",
    "fAfter",
    "fBefore",
    "fLabel",
    "fFilename",
    "customQuery",
    "largerMb",
    "smallerMb",
    "includeTerms",
    "excludeTerms",
    "filenameExclude",
    "customExtensions",
    "minMb",
    "maxMb",
  ]) {
    $(id).value = "";
  }
  $("fFileType").value = "all";
  $("scopeMode").value = "current-view";
  $("includeMode").value = "any";
  $("matchType").value = "contains";
  $("threadMode").value = "whole-thread";
  $("ruleScope").value = "single-message";
  for (const id of [
    "inAnywhere",
    "incremental",
    "excludeUnsubscribe",
    "keepUnreadWhenPossible",
    "wholeWord",
    "caseSensitive",
  ]) {
    $(id).checked = false;
  }
  const both = document.querySelector('input[name="intent"][value="both"]');
  if (both) both.checked = true;
  if (includeAllDefaults) {
    $("excludeClutter").checked = true;
    $("rootFolder").value = "InboxFoundry";
    $("folderTemplate").value = "{index} - {subject}";
    $("contentMode").value = "full";
    $("includeRawHtml").checked = true;
    $("includeGmailUrls").checked = true;
    $("includeInternalIds").checked = true;
    $("redactAddresses").checked = false;
    $("pacingMs").value = "300";
    $("maxThreads").value = "100000";
    $("maxInspected").value = "100000";
    $("presetName").value = "";
    const defaultFields = new Set([
      "subject",
      "body",
      "sender",
      "recipients",
      "attachmentNames",
    ]);
    for (const input of $("fields").querySelectorAll("input"))
      input.checked = defaultFields.has(input.value);
  }
  $("previewResult").hidden = true;
  refreshFormHints();
}

function clearFilters() {
  resetSearchForm(false);
  notice("Search filters cleared.", "info");
}

async function stopJob() {
  if (currentJob?.ownerTabId == null) return;
  await command("STOP", {}, currentJob.ownerTabId);
  lastStage = "Stopping after the current item…";
}

async function previewThread() {
  if (!consented)
    throw new Error(
      "Please read and accept the notice in the InboxFoundry panel first.",
    );
  const result = await command("PREVIEW_THREAD", { config: validatedConfig() });
  const box = $("previewResult");
  const heading = document.createElement("h3");
  heading.textContent = result.matched
    ? "This conversation matches"
    : "This conversation does not match";
  const summary = document.createElement("p");
  summary.className = "micro";
  summary.textContent = `${result.subject || "(No subject)"} · ${result.messageCount} message(s) · ${result.reasons.join(", ")}`;
  const list = document.createElement("ul");
  for (const file of result.attachments) {
    const item = document.createElement("li");
    item.textContent = `${file.fileName}: ${file.matched ? "included" : `left out (${file.reasons.join(", ")})`}`;
    list.append(item);
  }
  box.replaceChildren(heading, summary, list);
  box.hidden = false;
}

// ---- Save ----

function saveBlob(job, file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file.blob);
    const finish = (callback, value) => {
      chrome.downloads.onChanged.removeListener(watch);
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      callback(value);
    };
    let downloadId = null;
    const watch = (delta) => {
      if (delta.id !== downloadId) return;
      if (delta.state?.current === "complete") finish(resolve, file.name);
      if (delta.state?.current === "interrupted")
        finish(
          reject,
          new Error(
            `Could not save ${file.name}: ${delta.error?.current || "the download was interrupted"}.`,
          ),
        );
    };
    chrome.downloads.onChanged.addListener(watch);
    chrome.downloads.download(
      {
        url,
        filename: file.path || exporter.downloadPathFor(job, file.name),
        conflictAction: "uniquify",
        saveAs: false,
      },
      (id) => {
        if (chrome.runtime.lastError || !id)
          finish(
            reject,
            new Error(
              chrome.runtime.lastError?.message ||
                `Could not save ${file.name}.`,
            ),
          );
        else downloadId = id;
      },
    );
  });
}

async function refreshDownloadStates(jobId) {
  for await (const file of store.iterateAttachments(jobId)) {
    if (!Number.isInteger(file.downloadId)) continue;
    const [item] = await chrome.downloads.search({ id: file.downloadId });
    if (!item) {
      if (file.state === "in_progress")
        await store.patchAttachment(file.id, {
          state: "interrupted",
          error: "Chrome no longer lists this download.",
        });
      continue;
    }
    await store.patchAttachment(file.id, {
      state: item.state,
      finalPath: item.filename || file.finalPath,
      error: item.error || null,
    });
  }
}

async function recordExportedMail(job) {
  const scope = schema.ledgerScope(job);
  const savedAt = new Date().toISOString();
  let afterSeq = -1;
  for (;;) {
    const rows = await store.matchedThreadPage(job.id, afterSeq, 500);
    if (!rows.length) return;
    const entries = [];
    for (const thread of rows) {
      if (thread.excluded) continue;
      const entry = {
        scope,
        lastMessageId: thread.lastMessageId || null,
        messageCount: thread.messageCount,
        savedAt,
      };
      entries.push({
        ...entry,
        id: `${scope}|${thread.threadKey}`,
        threadKey: thread.threadKey,
      });
      if (thread.permId && thread.permId !== thread.threadKey)
        entries.push({
          ...entry,
          id: `${scope}|${thread.permId}`,
          threadKey: thread.permId,
        });
    }
    await store.putLedgerEntries(entries);
    afterSeq = rows.at(-1).seq;
  }
}

async function runExports(job, formats, passphrase) {
  exporting = true;
  await setActiveExport(job.id, "Preparing your files…");
  try {
    $("status").textContent = "Preparing your files…";
    await renderJob();
    await refreshDownloadStates(job.id);
    const fresh = await store.getJob(job.id);
    const { files, isPartial } = await exporter.buildFiles(fresh, formats, {
      store,
      version: chrome.runtime.getManifest().version,
      onProgress: (text) => {
        $("status").textContent = text;
        setActiveExport(job.id, text);
      },
    });
    const output = passphrase
      ? await exporter.encryptFiles(files, passphrase)
      : files;
    for (const file of output) {
      $("status").textContent = `Saving ${file.name}…`;
      await setActiveExport(job.id, `Saving ${file.name}…`);
      await saveBlob(fresh, file);
    }
    await recordExportedMail(fresh);
    await store.patchJob(job.id, {
      savedAt: new Date().toISOString(),
      pendingExport: null,
    });
    const where = exporter.downloadPathFor(fresh, "").replace(/\/[^/]*$/, "");
    const counts = await store.attachmentCounts(job.id);
    const parts = [`Saved to Downloads/${where}.`];
    if (isPartial)
      parts.push(
        "This batch is marked partial; the reasons are listed above and in the files.",
      );
    if (counts.failed + counts.interrupted)
      parts.push(
        `${counts.failed + counts.interrupted} file(s) failed. Use "Retry failed files".`,
      );
    if (counts.pending)
      parts.push(
        `${counts.pending} file(s) are still waiting. Press "Save selected" with Gmail open to continue.`,
      );
    notice(
      parts.join(" "),
      isPartial || counts.failed + counts.interrupted + counts.pending
        ? "error"
        : "info",
    );
  } finally {
    exporting = false;
    await setActiveExport(null);
    currentJob = await store.getJob(job.id);
  }
}

/**
 * How to fetch original messages: the Gmail session key, and a fallback that asks the Gmail tab to fetch,
 * which uses the page's own session if this panel's request isn't accepted.
 */
async function originalFetchOptions(job) {
  const tab = await activeGmailTab().catch(() => null);
  let ik = job.gmailIk || "";
  if (!tab) return { ik };
  try {
    await ensureInjected(tab.id);
    if (!ik) ik = (await askTab(tab.id, "SESSION_KEY"))?.ik || "";
  } catch {
    return { ik };
  }
  return {
    ik,
    fetchViaTab: async (url) => {
      const response = await askTab(tab.id, "FETCH_ORIGINAL", { url });
      return response?.ok ? response : null;
    },
  };
}

/** The default save: everything selected, in one file. */
async function runBundle(job, formats, passphrase) {
  exporting = true;
  await setActiveExport(job.id, "Preparing your ZIP…");
  let queued = [];
  let tabForQueue = null;
  try {
    $("status").textContent = "Preparing your ZIP…";
    await renderJob();
    const fresh = await store.getJob(job.id);
    const originalOptions = formats.includes("original")
      ? await originalFetchOptions(fresh)
      : {};
    const result = await exporter.buildBundle(fresh, formats, {
      ...originalOptions,
      store,
      deferCommit: true,
      version: chrome.runtime.getManifest().version,
      onProgress: (text) => {
        $("status").textContent = text;
        setActiveExport(job.id, text);
      },
    });
    queued = result.queued;
    const output = passphrase
      ? await exporter.encryptZips(result.files, passphrase)
      : result.files;
    for (const file of output) {
      $("status").textContent = `Saving ${file.name}…`;
      await setActiveExport(job.id, `Saving ${file.name}…`);
      await saveBlob(fresh, {
        ...file,
        path: exporter.bundlePathFor(fresh, file.name),
      });
    }
    await result.commit?.();
    await recordExportedMail(fresh);
    await store.patchJob(job.id, {
      savedAt: new Date().toISOString(),
      pendingExport: null,
    });
    if (queued.length) tabForQueue = await activeGmailTab();
    const where = exporter.bundlePathFor(fresh, output[0].name);
    const parts = [
      `Saved to Downloads/${where}${output.length > 1 ? ` and ${output.length - 1} more part(s)` : ""}.`,
    ];
    if (result.isPartial)
      parts.push(
        "This batch is marked partial; the reasons are listed above and in the files.",
      );
    if (result.originals?.total) {
      const { fetched, rebuilt, total } = result.originals;
      parts.push(
        rebuilt
          ? `${fetched} of ${total} original emails were saved exactly as Gmail stores them; ${rebuilt} were rebuilt from the page instead${fetched ? "" : " (keep the Gmail tab open while saving to allow originals)"}.`
          : `All ${total} original emails were saved, with their attachments inside.`,
      );
    }
    if (queued.length) {
      parts.push(
        tabForQueue
          ? `${queued.length} file(s) couldn't go in the ZIP, so they're being saved separately. They're listed in attachments.csv.`
          : `${queued.length} file(s) couldn't go in the ZIP. Open Gmail and click Retry to save them separately.`,
      );
    }
    notice(
      parts.join(" "),
      result.isPartial || queued.length ? "error" : "info",
    );
  } finally {
    exporting = false;
    await setActiveExport(null);
    currentJob = await store.getJob(job.id);
    shownJobKey = "";
  }
  if (queued.length && tabForQueue) {
    await command("START_DOWNLOADS", { jobId: job.id }, tabForQueue.id);
    lastStage = "Saving the remaining files…";
    missedPings = 0;
    currentJob = await store.getJob(job.id);
  }
}

async function runDirectoryExport(job, formats) {
  if (typeof window.showDirectoryPicker !== "function") {
    throw new Error(
      "Saving directly to a folder is not supported in this browser. Choose One ZIP instead.",
    );
  }
  let dirHandle;
  try {
    dirHandle = await window.showDirectoryPicker({ mode: "readwrite" });
  } catch (error) {
    if (error?.name === "AbortError") return;
    throw error;
  }
  exporting = true;
  await setActiveExport(job.id, "Preparing folder export…");
  let queued = [];
  let tabForQueue = null;
  try {
    $("status").textContent = "Writing files directly to folder…";
    await renderJob();
    const fresh = await store.getJob(job.id);
    const originalOptions = formats.includes("original")
      ? await originalFetchOptions(fresh)
      : {};
    const result = await exporter.buildToDirectory(fresh, formats, dirHandle, {
      ...originalOptions,
      store,
      deferCommit: true,
      version: chrome.runtime.getManifest().version,
      onProgress: (text) => {
        $("status").textContent = text;
        setActiveExport(job.id, text);
      },
    });
    queued = result.queued;
    await result.commit?.();
    await recordExportedMail(fresh);
    await store.patchJob(job.id, {
      savedAt: new Date().toISOString(),
      pendingExport: null,
    });
    if (queued.length) tabForQueue = await activeGmailTab();
    const parts = [`Saved to folder "${result.directoryName}".`];
    if (result.isPartial)
      parts.push(
        "This batch is marked partial; the reasons are listed above and in the files.",
      );
    if (result.originals?.total) {
      const { fetched, rebuilt, total } = result.originals;
      parts.push(
        rebuilt
          ? `${fetched} of ${total} original emails were saved as stored by Gmail; ${rebuilt} were rebuilt from the page.`
          : `All ${total} original emails were saved.`,
      );
    }
    if (queued.length) {
      parts.push(
        tabForQueue
          ? `${queued.length} file(s) couldn't stream directly, so they're being saved to Downloads.`
          : `${queued.length} file(s) couldn't stream directly. Open Gmail and click Retry to save them.`,
      );
    }
    notice(
      parts.join(" "),
      result.isPartial || queued.length ? "error" : "info",
    );
  } finally {
    exporting = false;
    await setActiveExport(null);
    currentJob = await store.getJob(job.id);
    shownJobKey = "";
  }
  if (queued.length && tabForQueue) {
    await command("START_DOWNLOADS", { jobId: job.id }, tabForQueue.id);
    lastStage = "Saving the remaining files…";
    missedPings = 0;
    currentJob = await store.getJob(job.id);
  }
}

async function continueExport() {
  const job = currentJob;
  const formats = job.pendingExport.formats || [];
  if (job.pendingExport.encrypted && !pendingPassphrase) {
    await store.patchJob(job.id, { pendingExport: null });
    notice(
      "Attachments finished. Enter your passphrase again and press Save to write the encrypted export.",
    );
    return;
  }
  const passphrase = pendingPassphrase;
  pendingPassphrase = "";
  if (!formats.length) {
    await recordExportedMail(job);
    await store.patchJob(job.id, {
      savedAt: new Date().toISOString(),
      pendingExport: null,
    });
    const counts = await store.attachmentCounts(job.id);
    const problems = counts.failed + counts.interrupted + counts.pending;
    notice(
      problems
        ? `${counts.complete} file(s) saved, ${problems} not saved. Use "Retry failed files" or "Save selected".`
        : `${counts.complete} file(s) saved to Downloads.`,
      problems ? "error" : "info",
    );
    return;
  }
  await runExports(job, formats, passphrase);
  $("encryptionPassphrase").value = "";
}

async function save() {
  notice("");
  const job = currentJob;
  const formats = checkedValues("formats");
  const encrypted = $("encryptExport").checked;
  const passphrase = encrypted ? $("encryptionPassphrase").value : "";
  if (encrypted && passphrase.length < 10)
    throw new Error("Use an encryption passphrase of at least 10 characters.");
  const mode = selectedSaveMode();
  if (mode === "folder") {
    if (encrypted)
      throw new Error(
        "Folder export writes unencrypted files. Choose One ZIP to encrypt, or untick Encrypt.",
      );
    const { keptThreads, keptFiles } = saveCounts();
    if (
      !keptFiles &&
      (!keptThreads ||
        !formats.filter((format) => format !== "manifest").length)
    )
      throw new Error("Nothing to save: tick some conversations or files.");
    await store.updateAttachments(job.id, (file) =>
      file.state === "pending" && !file.selected
        ? { state: "discovered" }
        : null,
    );
    await runDirectoryExport(job, formats);
    await tick();
    return;
  }
  if (mode === "zip") {
    const { keptThreads, keptFiles } = saveCounts();
    if (
      !keptFiles &&
      (!keptThreads ||
        !formats.filter((format) => format !== "manifest").length)
    )
      throw new Error("Nothing to save: tick some conversations or files.");
    await store.updateAttachments(job.id, (file) =>
      file.state === "pending" && !file.selected
        ? { state: "discovered" }
        : null,
    );
    await runBundle(job, formats, passphrase);
    $("encryptionPassphrase").value = "";
    await tick();
    return;
  }
  if (encrypted && !formats.length)
    throw new Error("Choose at least one format to encrypt.");

  const excluded = new Set();
  for await (const thread of store.iterateThreads(job.id))
    if (thread.excluded) excluded.add(thread.id);
  await store.updateAttachments(job.id, (file) => {
    const wanted = file.selected && !excluded.has(file.threadId);
    if (
      ["discovered", "failed", "interrupted", "erased"].includes(file.state) &&
      wanted
    )
      return { state: "pending", error: null };
    if (file.state === "pending" && !wanted) return { state: "discovered" };
    return null;
  });
  let counts = await store.attachmentCounts(job.id);
  if (!counts.pending && !formats.length)
    throw new Error(
      "Nothing to save: tick some files or choose an email format.",
    );

  if (counts.pending) {
    const embeddedSaved = await saveEmbeddedPendingAttachments(job);
    counts = await store.attachmentCounts(job.id);
    if (counts.pending) {
      const tab = await requireGmailTab();
      pendingPassphrase = passphrase;
      await store.patchJob(job.id, { pendingExport: { formats, encrypted } });
      await command("START_DOWNLOADS", { jobId: job.id }, tab.id);
      lastStage = "Saving files…";
      missedPings = 0;
      currentJob = await store.getJob(job.id);
      await tick();
      return;
    }
    if (!formats.length) {
      if (embeddedSaved) await recordExportedMail(job);
      await store.patchJob(job.id, {
        savedAt: new Date().toISOString(),
        pendingExport: null,
      });
      const problems =
        counts.failed + counts.interrupted + counts.erased + counts.pending;
      notice(
        problems
          ? `${counts.complete} file(s) saved, ${problems} not saved. Use "Retry failed files".`
          : `${counts.complete} file(s) saved to Downloads.`,
        problems ? "error" : "info",
      );
      shownJobKey = "";
      await tick();
      return;
    }
  }
  await runExports(job, formats, passphrase);
  $("encryptionPassphrase").value = "";
}

async function saveEmbeddedPendingAttachments(job) {
  if (!rfc822) return 0;
  const pendingEmbedded = [];
  for await (const file of store.iterateAttachments(job.id)) {
    if (file.state === "pending" && !file.url && file.fromRfc822)
      pendingEmbedded.push(file);
  }
  if (!pendingEmbedded.length) return 0;
  const neededThreads = new Set(pendingEmbedded.map((file) => file.threadId));
  const blobsById = new Map();
  for await (const row of store.iterateRecords(job.id)) {
    if (!neededThreads.has(row.id) || !row.originalRfc822) continue;
    const parsed = rfc822.parseMessage(row.originalRfc822, {
      includeBytes: true,
    });
    for (const part of parsed.attachments || []) {
      blobsById.set(
        `${row.id}:a:1:${part.ordinal}`,
        new Blob([part.bytes], {
          type: part.contentType || "application/octet-stream",
        }),
      );
    }
  }
  let saved = 0;
  for (const file of pendingEmbedded) {
    const blob = blobsById.get(file.id);
    blobsById.delete(file.id);
    if (!blob) continue;
    const path = pathSafety.relativeDownloadPath(
      file.rootFolder,
      file.folder,
      file.fileName,
    );
    try {
      await saveBlob(job, { name: file.fileName, path, blob });
      await store.patchAttachment(file.id, {
        state: "complete",
        method: "rfc822",
        finalPath: path,
        error: null,
        finishedAt: new Date().toISOString(),
      });
      saved++;
    } catch (error) {
      await store.patchAttachment(file.id, {
        state: "failed",
        error: friendlyError(error),
        finishedAt: new Date().toISOString(),
      });
    }
  }
  return saved;
}

async function retryFailed() {
  notice("");
  const job = currentJob;
  const rows = [];
  for await (const file of store.iterateAttachments(job.id))
    if (["failed", "interrupted", "erased", "pending"].includes(file.state))
      rows.push(file);
  let resumed = 0;
  for (const file of rows) {
    if (file.state === "interrupted" && Number.isInteger(file.downloadId)) {
      const [item] = await chrome.downloads.search({ id: file.downloadId });
      if (item?.state === "interrupted" && item.canResume) {
        try {
          await chrome.downloads.resume(file.downloadId);
          await store.patchAttachment(file.id, {
            state: "in_progress",
            error: null,
          });
          resumed++;
          continue;
        } catch {
          // Fall through and download it again.
        }
      }
    }
    await store.patchAttachment(file.id, {
      state: "pending",
      error: null,
      downloadId: null,
    });
  }
  const embeddedSaved = await saveEmbeddedPendingAttachments(job);
  const counts = await store.attachmentCounts(job.id);
  if (counts.pending) {
    await command("START_DOWNLOADS", { jobId: job.id });
    lastStage = "Retrying files…";
    missedPings = 0;
  } else if (resumed || embeddedSaved) {
    notice(
      `Resumed/saved ${resumed + embeddedSaved} download(s).`,
      "info",
    );
  }
  currentJob = await store.getJob(job.id);
  shownJobKey = "";
  await tick();
}

function deselectDuplicates() {
  const chosen = fileReview.items.filter(
    (file) => file.selected && fileChoosable(file),
  );
  const ids = new Set(attachmentAnalysis.likelyDuplicateIds(chosen));
  fileReview.applyTo(
    fileReview.items.filter((file) => ids.has(file.id)),
    false,
  );
  notice(
    `Unticked ${ids.size} file(s) with the same name and size as another. Compared by name and size only, not by content. Use Undo to reverse this.`,
    "info",
  );
}

// ---- Batches, presets and tools ----

async function loadBatches() {
  const jobs = await store.listJobs();
  jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const options = [new Option("Choose a batch…", "")];
  for (const job of jobs)
    options.push(
      new Option(
        `${job.name} · ${job.counters.matched} matched · ${STATE_LABELS[job.status] || job.status}`,
        job.id,
      ),
    );
  $("jobs").replaceChildren(...options);
  const estimate = await navigator.storage?.estimate?.();
  $("storageUsage").textContent =
    estimate?.usage == null
      ? ""
      : `${(estimate.usage / 1048576).toFixed(1)} MB of captured mail is stored in this browser. Batches stay until you delete them.`;
}

async function deleteBatch() {
  const ok = await askConfirm({
    title: "Delete this batch?",
    message: `Delete ${currentJob.name} from this browser? Files already saved to disk stay.`,
    acceptLabel: "Delete batch",
    danger: true,
  });
  if (!ok) return;
  await store.deleteJob(currentJob.id);
  await setCurrentJob(null);
  await loadBatches();
  notice("Batch deleted.", "info");
  await tick();
}

async function resetAllData() {
  if (jobMachine.isActive(currentJob) || isExportBusy())
    throw new Error("Stop the running job or export first.");
  const ok = await askConfirm({
    title: "Reset all local data?",
    message:
      "Delete every captured batch, saved search, repeat-export history, search form value, and first-run consent from this browser? Files already saved to disk stay.",
    acceptLabel: "Reset everything",
    danger: true,
  });
  if (!ok) return;
  await store.clearAllData();
  await setCurrentJob(null);
  await chrome.storage.local
    .remove([
      CONSENT_KEY,
      CURRENT_JOB_KEY,
      ACTIVE_EXPORT_KEY,
      FORM_KEY,
      BATCH_COUNTER_KEY,
    ])
    .catch(() => {});
  consented = false;
  remoteExport = null;
  pendingPassphrase = "";
  $("consent").hidden = false;
  resetSearchForm(true);
  await Promise.all([loadPresets(), loadBatches()]);
  $("compatReport").hidden = true;
  $("compatReport").textContent = "";
  notice("All local InboxFoundry data cleared.", "info");
  await tick();
}

function applyFormatPreset(mode, selectedFormats, label) {
  const radio = document.querySelector(
    `input[name="saveMode"][value="${mode}"]`,
  );
  if (radio && !radio.disabled) radio.checked = true;
  const wanted = new Set(selectedFormats);
  for (const input of document.querySelectorAll("#formats input")) {
    input.checked = wanted.has(input.value);
  }
  updateSaveLine();
  notice(`Applied "${label}" save preset.`, "info");
}

async function loadPresets() {
  const presets = await store.listPresets();
  const options = [new Option("Choose a saved search…", "")];
  for (const preset of presets.sort((a, b) => a.name.localeCompare(b.name)))
    options.push(new Option(preset.name, preset.id));
  $("presets").replaceChildren(...options);
}

async function savePreset() {
  const name = $("presetName").value.trim();
  if (!name) throw new Error("Type a name for this search first.");
  const now = new Date().toISOString();
  const existing = (await store.listPresets()).find(
    (preset) => preset.name === name,
  );
  await store.putPreset({
    id: existing?.id || `preset-${crypto.randomUUID()}`,
    name,
    form: readForm(),
    updatedAt: now,
  });
  $("presetName").value = "";
  await loadPresets();
  notice(`Saved "${name}".`, "info");
}

async function diagnosticsText() {
  const job = currentJob;
  const events = job ? await store.getEvents(job.id) : [];
  const counts = job ? await store.attachmentCounts(job.id) : null;
  const report = {
    extensionVersion: chrome.runtime.getManifest().version,
    browser: navigator.userAgent.replace(/\([^)]*\)/g, "(platform hidden)"),
    job: job && {
      status: job.status,
      phase: job.phase,
      counters: job.counters,
      partialReasons: job.partialReasons,
      stopReason: job.stopReason,
      scope: job.config.source.mode,
      formats: job.config.output.formats,
      pacingMs: job.config.source.pacingMs,
    },
    files: counts,
    events: events.map((event) => ({
      at: event.createdAt,
      type: event.type,
      detail: event.detail,
    })),
  };
  return JSON.stringify(report, null, 2);
}

/** Tests whether a file can go in the ZIP. Stops after the headers, saves nothing, and reports no link or name. */
async function probeAttachmentFetch(url) {
  if (!gmailAdapter.isAllowedDownloadUrl(url)) return "no direct link to test";
  const controller = new AbortController();
  try {
    const response = await fetch(url, {
      credentials: "include",
      redirect: "follow",
      signal: controller.signal,
    });
    const type = (response.headers.get("content-type") || "unknown").split(
      ";",
    )[0];
    controller.abort();
    return response.ok && !/text\/html/i.test(type)
      ? `ok (${type})`
      : `failed (status ${response.status}, ${type})`;
  } catch (error) {
    return `failed (${error.name})`;
  }
}

/** Tries to fetch one original message. Reports only whether it worked, never the content. */
async function probeOriginalFetch(response) {
  if (!response.probeMessageId) return "no message ID to test";
  const tab = await activeGmailTab();
  const memo = {};
  const blob = await exporter
    .fetchOriginal(
      response.probeMessageId,
      {
        accountSlot: response.accountSlot,
        gmailIk: response.ik,
        sourceUrl: response.sourceUrl,
      },
      {
        fetchViaTab: tab
          ? async (url) => {
              const reply = await askTab(tab.id, "FETCH_ORIGINAL", { url });
              return reply?.ok ? reply : null;
            }
          : undefined,
      },
      memo,
    )
    .catch(() => null);
  if (!blob) return "failed (originals will be rebuilt from the page)";
  return `ok (link ${memo.preferred + 1}${memo.panelBroken ? ", through the Gmail tab" : ""}${response.ik ? "" : ", no session key"})`;
}

async function checkCompatibility() {
  const response = await command("CHECK_COMPAT");
  if (response.report.conversation) {
    response.report.conversation.attachmentFetch = await probeAttachmentFetch(
      response.probeUrl,
    );
    response.report.conversation.originalFetch =
      await probeOriginalFetch(response);
  }
  $("compatReport").textContent = JSON.stringify(response.report, null, 2);
  $("compatReport").hidden = false;
}

async function decrypt() {
  const file = $("decryptFile").files?.[0];
  if (!file) return;
  try {
    const result = await exportEngine.decryptBlob(
      file,
      $("decryptPassphrase").value,
    );
    const name = pathSafety.sanitizeFileName(
      result.contentName,
      "inboxfoundry-export.zip",
    );
    const rootFolder = pathSafety.sanitizePart(
      $("rootFolder").value.trim(),
      "InboxFoundry",
      40,
    );
    const path = `${rootFolder}/decrypted/${name}`;
    await saveBlob(null, { name, path, blob: result.blob });
    notice(`Decrypted to Downloads/${path}.`, "info");
  } catch {
    notice(
      "Could not decrypt this file. Check the passphrase and that the file is complete.",
    );
  } finally {
    $("decryptFile").value = "";
    $("decryptPassphrase").value = "";
  }
}

// ---- Wiring ----

function wire() {
  $("noticeClose").addEventListener("click", () => notice(""));
  $("confirmAccept").addEventListener("click", () => resolveConfirm(true));
  $("confirmCancel").addEventListener("click", () => resolveConfirm(false));
  $("confirmDialog").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      resolveConfirm(false);
    }
  });
  $("acknowledge").addEventListener(
    "click",
    guarded(async () => {
      consented = true;
      await chrome.storage.local.set({ [CONSENT_KEY]: true });
      $("consent").hidden = true;
      await tick();
    }),
  );
  $("start").addEventListener("click", guarded(startScan));
  $("startEverything").addEventListener("click", guarded(startEverything));
  $("resume").addEventListener("click", guarded(resumeScan));
  $("stop").addEventListener("click", guarded(stopJob));
  $("preview").addEventListener("click", guarded(previewThread));
  $("clearFilters").addEventListener("click", guarded(clearFilters));
  $("openGmail").addEventListener("click", guarded(openOrFocusGmail));
  $("quickRaiseResume").addEventListener("click", guarded(quickRaiseAndResume));
  $("quickRetryFiles").addEventListener("click", guarded(retryFailed));
  $("save").addEventListener("click", guarded(save));
  $("retryFailed").addEventListener("click", guarded(retryFailed));
  $("deleteBatch").addEventListener("click", guarded(deleteBatch));
  $("deselectDuplicates").addEventListener(
    "click",
    guarded(deselectDuplicates),
  );
  $("tabSearch").addEventListener("click", () => showView("search"));
  $("tabReview").addEventListener("click", () => showView("review"));
  $("newSearchFromReview").addEventListener("click", () => showView("search"));
  $("presetEveryday").addEventListener("click", () =>
    applyFormatPreset("zip", ["html", "manifest"], "Everyday archive"),
  );
  $("presetComplete").addEventListener("click", () =>
    applyFormatPreset(
      "zip",
      ["original", "html", "csv", "json", "mbox", "manifest"],
      "Complete backup",
    ),
  );
  $("presetFilesOnly").addEventListener("click", () =>
    applyFormatPreset("zip", ["manifest"], "Files only"),
  );
  $("openFullTab").addEventListener(
    "click",
    guarded(() =>
      chrome.tabs.create({
        url: chrome.runtime.getURL("sidepanel.html?view=review"),
      }),
    ),
  );
  document
    .querySelectorAll('input[name="saveMode"]')
    .forEach((input) => input.addEventListener("change", updateSaveLine));
  // Another view of the batch may have changed the ticks.
  window.addEventListener(
    "focus",
    guarded(async () => {
      if (currentJob && !jobMachine.isActive(currentJob))
        await renderReviewLists();
    }),
  );
  window.addEventListener("pagehide", () => {
    if (exporting) chrome.storage.local.remove(ACTIVE_EXPORT_KEY).catch(() => {});
  });
  $("encryptExport").addEventListener("change", () => {
    $("encryptFields").hidden = !$("encryptExport").checked;
  });
  $("searchSection").addEventListener("input", refreshFormHints);
  $("searchSection").addEventListener("change", refreshFormHints);
  $("savePreset").addEventListener("click", guarded(savePreset));
  $("loadPreset").addEventListener(
    "click",
    guarded(async () => {
      const preset = (await store.listPresets()).find(
        (item) => item.id === $("presets").value,
      );
      if (!preset) throw new Error("Choose a saved search first.");
      writeForm(preset.form);
      refreshFormHints();
    }),
  );
  $("deletePreset").addEventListener(
    "click",
    guarded(async () => {
      if (!$("presets").value) throw new Error("Choose a saved search first.");
      await store.deletePreset($("presets").value);
      await loadPresets();
    }),
  );
  $("openBatch").addEventListener(
    "click",
    guarded(async () => {
      if (!$("jobs").value) throw new Error("Choose a batch first.");
      await setCurrentJob($("jobs").value);
      await tick();
      showView("review");
    }),
  );
  $("clearJobs").addEventListener(
    "click",
    guarded(async () => {
      if (jobMachine.isActive(currentJob) || isExportBusy())
        throw new Error("Stop the running job or export first.");
      const ok = await askConfirm({
        title: "Delete all batches?",
        message:
          "Delete every batch from this browser? Files already saved to disk stay.",
        acceptLabel: "Delete all batches",
        danger: true,
      });
      if (!ok) return;
      await store.clearJobs();
      await setCurrentJob(null);
      await loadBatches();
      notice("All batches deleted.", "info");
      await tick();
    }),
  );
  $("forgetHistory").addEventListener(
    "click",
    guarded(async () => {
      const ok = await askConfirm({
        title: "Forget saved-mail history?",
        message:
          "Forget which mail was already saved? The next repeat export will include it again.",
        acceptLabel: "Forget history",
        danger: true,
      });
      if (!ok) return;
      await store.clearLedger();
      notice("Saved-mail history cleared.", "info");
    }),
  );
  $("resetAllData").addEventListener("click", guarded(resetAllData));
  $("checkCompat").addEventListener("click", guarded(checkCompatibility));
  $("copyDiagnostics").addEventListener(
    "click",
    guarded(async () => {
      const text = await diagnosticsText();
      $("compatReport").textContent = text;
      $("compatReport").hidden = false;
      await navigator.clipboard?.writeText(text).catch(() => {});
      notice(
        "Diagnostics are shown below and copied if the browser allowed it. They contain no mail content.",
        "info",
      );
    }),
  );
  $("decryptFile").addEventListener("change", guarded(decrypt));
  chrome.tabs?.onActivated?.addListener?.(() => {
    tick().catch(() => {});
  });
  chrome.tabs?.onUpdated?.addListener?.((_tabId, changeInfo) => {
    if (changeInfo.url || changeInfo.status === "complete") {
      tick().catch(() => {});
    }
  });
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (CONSENT_KEY in changes) {
      consented = changes[CONSENT_KEY].newValue === true;
      $("consent").hidden = consented;
      renderJob().catch(() => {});
    }
    if (ACTIVE_EXPORT_KEY in changes) {
      const next = changes[ACTIVE_EXPORT_KEY].newValue;
      const wasRemote = isRemoteExportAlive(remoteExport);
      remoteExport = isRemoteExportAlive(next) ? next : null;
      if (wasRemote && !remoteExport && currentJob) {
        shownJobKey = "";
        tick().catch(() => {});
      } else {
        renderJob().catch(() => {});
      }
    }
    if (CURRENT_JOB_KEY in changes) {
      const nextId = changes[CURRENT_JOB_KEY].newValue || null;
      if (nextId !== (currentJob?.id || null) && !exporting) {
        if (!nextId) {
          setCurrentJob(null).then(() => tick().catch(() => {}));
        } else {
          store.getJob(nextId).then((job) => {
            currentJob = job || null;
            shownJobKey = "";
            tick().catch(() => {});
          });
        }
      }
    }
  });
}

async function init() {
  $("version").textContent = `v${chrome.runtime.getManifest().version}`;
  buildReviewLists();
  wire();
  syncSaveModeUi();
  if (fullTabMode) document.body.classList.add("full-tab");
  const stored = await chrome.storage.local.get([
    CONSENT_KEY,
    CURRENT_JOB_KEY,
    ACTIVE_EXPORT_KEY,
    FORM_KEY,
  ]);
  const activeExport = stored[ACTIVE_EXPORT_KEY];
  if (isRemoteExportAlive(activeExport)) {
    remoteExport = activeExport;
  } else if (activeExport) {
    await chrome.storage.local.remove(ACTIVE_EXPORT_KEY).catch(() => {});
  }
  consented = stored[CONSENT_KEY] === true;
  $("consent").hidden = consented;
  writeForm(stored[FORM_KEY]);
  refreshFormHints();
  await Promise.all([loadPresets(), loadBatches()]);
  if (stored[CURRENT_JOB_KEY]) await setCurrentJob(stored[CURRENT_JOB_KEY]);
  await tick();
  let busy = false;
  let lastIdlePoll = 0;
  setInterval(async () => {
    if (busy) return;
    const fast = jobMachine.isActive(currentJob) || isExportBusy();
    const now = Date.now();
    if (!fast && now - lastIdlePoll < 3600) return;
    lastIdlePoll = now;
    busy = true;
    try {
      await tick();
    } catch (error) {
      console.error("[InboxFoundry]", error);
    } finally {
      busy = false;
    }
  }, 1200);
}

init().catch((error) => notice(friendlyError(error)));
