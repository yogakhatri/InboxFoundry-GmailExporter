(function initExporter(root, factory) {
  const api = factory();
  root.InboxFoundry = { ...(root.InboxFoundry || {}), exporter: api };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis, function createExporter() {
  "use strict";

  const load = (name, file) =>
    globalThis.InboxFoundry?.[name] ||
    (typeof require === "function" ? require(file) : null);
  const engine = load("exportEngine", "./export-engine.js");
  const paths = load("pathSafety", "./path-safety.js");
  const gmail = load("gmailAdapter", "./gmail-adapter.js");
  const original = load("gmailOriginal", "./gmail-original.js");

  const ZIP_PART_LIMIT = 2 * 1024 * 1024 * 1024;
  const ZIP_PART_ENTRIES = 60000;
  const FETCH_ATTEMPTS = 3;
  const FETCH_CONCURRENCY = 3;

  const REASON_TEXT = Object.freeze({
    "threads-failed": "Some conversations could not be read.",
    "threads-incomplete": "Some conversations may be missing messages.",
    "rows-opened-same-conversation":
      "Some list rows opened a conversation that was already captured, so their own conversations may be missing.",
    "limit-matched": "The matched-conversation safety limit was reached.",
    "limit-inspected": "The inspected-conversation safety limit was reached.",
    "pagination-end-unconfirmed":
      "InboxFoundry could not confirm it reached the last page.",
    "no-rows-found": "No conversations were found in this view.",
    stopped: "The scan was stopped before it finished.",
  });

  function partialReasons(job) {
    const reasons = [...(job.partialReasons || [])];
    if (
      job.status !== "ready" &&
      !reasons.includes("stopped") &&
      job.scanFinishedAt == null
    )
      reasons.push("stopped");
    return reasons;
  }

  function sanitizedConfig(config) {
    const copy = JSON.parse(JSON.stringify(config));
    delete copy.source.selectedThreadKeys;
    if (copy.output.redactAddresses) {
      copy.source.gmailQuery = "[redacted]";
      copy.email.includeTerms = copy.email.includeTerms.map(() => "[redacted]");
      copy.email.excludeTerms = copy.email.excludeTerms.map(() => "[redacted]");
    }
    return copy;
  }

  function buildEnvelope(job, exportedAt, version) {
    const reasons = partialReasons(job);
    const output = job.config.output;
    const hideUrl = !output.includeGmailUrls || output.redactAddresses;
    return {
      formatVersion: 3,
      schemaVersion: job.schemaVersion,
      generator: { name: "InboxFoundry", version },
      job: {
        id: job.id,
        name: job.name,
        status: job.status,
        isPartial: reasons.length > 0,
        partialReasons: reasons,
        partialExplanations: reasons.map(
          (reason) => REASON_TEXT[reason] || reason,
        ),
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        scanFinishedAt: job.scanFinishedAt,
      },
      exportedAt,
      source: {
        mode: job.config.source.mode,
        url: hideUrl ? undefined : job.sourceUrl,
      },
      config: sanitizedConfig(job.config),
      totals: { ...job.counters, matchedThreads: job.counters.matched },
    };
  }

  const README = (job, isPartial, extra) =>
    `InboxFoundry export\n\nBatch: ${job.name}\nPartial: ${isPartial ? "yes" : "no"}\n\n${extra}\n\nCHECKSUMS.sha256 detects accidental corruption of the files in this package. It does not prove authenticity. emails.html, .csv, .json, and .mbox are copies read from the Gmail web page. When included, originals/ holds each message as Google stores it.\n`;

  /** Everything the writers need: selected conversations only, read from storage in small pages. */
  async function exportContext(job, options) {
    const { store, version = "", onProgress = () => {} } = options;
    const exportedAt = new Date().toISOString();
    const envelope = buildEnvelope(job, exportedAt, version);
    const excluded = new Set();
    let kept = 0;
    for await (const thread of store.iterateThreads(job.id)) {
      if (thread.outcome !== "matched") continue;
      if (thread.excluded) excluded.add(thread.id);
      else kept++;
    }
    envelope.totals.matchedThreads = kept;
    envelope.totals.excludedInReview = excluded.size;
    const rowIds = new WeakMap();
    const sourceIds = new WeakMap();
    const records = async function* records() {
      let done = 0;
      for await (const row of store.iterateRecords(job.id)) {
        if (excluded.has(row.id)) continue;
        done++;
        if (done % 25 === 0)
          onProgress(`Writing conversation ${done} of ${kept}…`);
        rowIds.set(row.record, row.id);
        sourceIds.set(row.record, row.sourceMessageIds || []);
        yield row.record;
      }
    };
    return {
      envelope,
      excluded,
      records,
      rowIds,
      sourceIds,
      store,
      onProgress,
      attachments: () => store.iterateAttachments(job.id),
      mailContext: { exportedAt, jobId: job.id },
      isPartial: envelope.job.isPartial,
    };
  }

  // ---- Attachment bytes ----

  /** Fetches a file using the Gmail session. Refuses an HTML page standing in for a file, such as a sign-in or warning page. */
  async function fetchAttachment(attachment, options = {}) {
    const fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
    const wait =
      options.wait || ((ms) => new Promise((done) => setTimeout(done, ms)));
    if (!gmail.isAllowedDownloadUrl(attachment.url))
      throw new Error("This file has no direct Gmail link.");
    let lastError;
    for (let attempt = 1; attempt <= FETCH_ATTEMPTS; attempt++) {
      let retryable = true;
      try {
        const response = await fetchImpl(attachment.url, {
          credentials: "include",
          redirect: "follow",
        });
        if (!response.ok) {
          retryable = response.status === 429 || response.status >= 500;
          throw new Error(`Gmail answered ${response.status}.`);
        }
        const type = response.headers.get("content-type") || "";
        if (
          /text\/html/i.test(type) &&
          !/\.html?$/i.test(attachment.fileName)
        ) {
          retryable = false;
          throw new Error(
            "Gmail returned a web page instead of this file. It may be blocked by a virus warning, or you may be signed out.",
          );
        }
        return await response.blob();
      } catch (error) {
        lastError = error;
        if (!retryable) break;
        if (attempt < FETCH_ATTEMPTS) await wait(1000 * attempt);
      }
    }
    throw lastError;
  }

  /** Starts a new part when one fills up, so a very large batch becomes several ZIPs rather than failing. */
  class Bundle {
    constructor(job, isPartial) {
      this.readme = README(
        job,
        isPartial,
        "Open emails.html to read and search, follow links to attachments, or print to save as PDF. emails.json is the most complete record, emails.csv opens in a spreadsheet, and emails.mbox opens in many mail programs. attachments.csv lists every file found and what happened to it.",
      );
      this.done = [];
      this.zip = new engine.ZipBuilder();
    }

    async seal() {
      await this.zip.add("README.txt", this.readme);
      await this.zip.addChecksums();
      this.done.push(this.zip.finish());
      this.zip = new engine.ZipBuilder();
    }

    async room() {
      if (
        this.zip.size >= ZIP_PART_LIMIT ||
        this.zip.entryCount >= ZIP_PART_ENTRIES
      )
        await this.seal();
    }

    async add(name, source) {
      await this.room();
      return this.zip.add(name, source);
    }

    async addBlob(name, blob) {
      await this.room();
      return this.zip.addBlob(name, blob);
    }

    async finish() {
      await this.seal();
      return this.done;
    }
  }

  function bundlePath(attachment) {
    const inner = String(attachment.folder ?? "")
      .split("/")
      .slice(1)
      .join("/");
    return paths.relativeDownloadPath(
      "attachments",
      inner,
      attachment.fileName,
    );
  }

  /** Adds every selected file. Ones that can't be added are queued to save separately, so none is lost. */
  async function addAttachments(bundle, job, context, options) {
    const { store, excluded, onProgress } = context;
    const wanted = [];
    for await (const file of store.iterateAttachments(job.id)) {
      if (
        !file.selected ||
        excluded.has(file.threadId) ||
        ["skipped", "unavailable"].includes(file.state)
      )
        continue;
      wanted.push(file);
    }
    const links = new Map();
    const queued = [];
    const separately = async (file, reason) => {
      queued.push(file.id);
      await store.patchAttachment(file.id, {
        state: "pending",
        method: null,
        downloadId: null,
        finalPath: null,
        error: `Saved separately: ${reason}`,
      });
    };
    const inFlight = [];
    const settle = async () => {
      const { file, result } = await inFlight.shift();
      onProgress(
        `Adding file ${links.size + queued.length + 1} of ${wanted.length} to the ZIP…`,
      );
      if (result.error) {
        await separately(file, result.error.message);
        return;
      }
      const entry = await bundle.addBlob(bundlePath(file), result.blob);
      links.set(file.id, entry);
      await store.patchAttachment(file.id, {
        state: "complete",
        method: "zip",
        downloadId: null,
        finalPath: entry,
        error: null,
        finishedAt: new Date().toISOString(),
      });
    };
    for (const file of wanted) {
      if (!file.url) {
        await separately(file, "Gmail offers no direct link for this file.");
        continue;
      }
      const request = fetchAttachment(file, options).then(
        (blob) => ({ blob }),
        (error) => ({ error }),
      );
      inFlight.push(request.then((result) => ({ file, result })));
      if (inFlight.length >= FETCH_CONCURRENCY) await settle();
    }
    while (inFlight.length) await settle();
    return { links, queued, total: wanted.length };
  }

  // ---- Original messages ----

  /** Stops trying after this many messages in a row fail every link, so a blocked session can't waste hours. */
  const ORIGINAL_GIVE_UP_AFTER = 6;

  async function readCandidate(url, options) {
    const fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
    const wait =
      options.wait || ((ms) => new Promise((done) => setTimeout(done, ms)));
    for (let attempt = 1; attempt <= 2; attempt++) {
      const response = await fetchImpl(url, {
        credentials: "include",
        redirect: "follow",
      });
      if (response.status === 429 || response.status >= 500) {
        if (attempt < 2) {
          await wait(2000 * attempt);
          continue;
        }
      }
      if (!response.ok) return null;
      const type = response.headers.get("content-type") || "";
      if (/text\/html/i.test(type)) {
        const raw = original.rawFromShowOriginalPage(await response.text());
        return raw && original.looksLikeRfc822(raw)
          ? new Blob([original.toCrlf(raw)], { type: "message/rfc822" })
          : null;
      }
      const blob = await response.blob();
      const head = await blob.slice(0, 65536).text();
      return original.looksLikeRfc822(head)
        ? new Blob([blob], { type: "message/rfc822" })
        : null;
    }
    return null;
  }

  async function readCandidateViaTab(url, options) {
    if (!options.fetchViaTab) return null;
    const result = await options.fetchViaTab(url);
    if (!result?.text) return null;
    const raw = /text\/html/i.test(result.contentType || "")
      ? original.rawFromShowOriginalPage(result.text)
      : result.text;
    return raw && original.looksLikeRfc822(raw)
      ? new Blob([original.toCrlf(raw)], { type: "message/rfc822" })
      : null;
  }

  /**
   * Fetches one message exactly as Gmail stores it, with every header and attachment inside. Tries each
   * known link, remembering which one worked so later messages go straight to it. Returns a Blob or null.
   */
  async function fetchOriginal(messageId, job, options = {}, memo = {}) {
    if (memo.disabled) return null;
    const urls = original.originalUrls(messageId, {
      accountSlot: job.accountSlot,
      ik: options.ik || job.gmailIk || "",
      sourceUrl: job.sourceUrl,
    });
    if (!urls.length) return null;
    const order = urls.map((url, index) => ({ url, index }));
    if (Number.isInteger(memo.preferred) && order[memo.preferred])
      order.unshift(...order.splice(memo.preferred, 1));
    for (const via of ["panel", "tab"]) {
      if (via === "panel" && memo.panelBroken) continue;
      if (via === "tab" && !options.fetchViaTab) continue;
      for (const { url, index } of order) {
        let blob = null;
        try {
          blob =
            via === "panel"
              ? await readCandidate(url, options)
              : await readCandidateViaTab(url, options);
        } catch {
          blob = null;
        }
        if (blob) {
          memo.preferred = index;
          memo.misses = 0;
          if (via === "tab") memo.panelBroken = true;
          return blob;
        }
      }
    }
    memo.misses = (memo.misses || 0) + 1;
    if (memo.misses >= ORIGINAL_GIVE_UP_AFTER && memo.preferred == null)
      memo.disabled = true;
    return null;
  }

  /**
   * Adds every selected message as an .eml exactly as Gmail stores it, attachments inside. A message
   * whose original can't be fetched is rebuilt from the page instead, so every message has a file.
   */
  async function addOriginals(bundle, job, context, options) {
    const { records, rowIds, sourceIds, mailContext, onProgress } = context;
    const links = new Map();
    const memo = {};
    let fetched = 0;
    let rebuilt = 0;
    let total = 0;
    for await (const record of records()) {
      const ids = sourceIds.get(record) || [];
      const rowId = rowIds.get(record);
      const inner = String(record.folder ?? "")
        .split("/")
        .slice(1)
        .join("/");
      const work = (record.messages || []).map(
        (message, position) => async () => {
          const messageId = ids[position] || message.messageId || null;
          const blob = messageId
            ? await fetchOriginal(messageId, job, options, memo)
            : null;
          return { message, blob };
        },
      );
      // A conversation's messages are fetched a few at a time, then written in order.
      const results = [];
      for (let start = 0; start < work.length; start += FETCH_CONCURRENCY) {
        const slice = work.slice(start, start + FETCH_CONCURRENCY);
        results.push(...(await Promise.all(slice.map((run) => run()))));
      }
      for (const { message, blob } of results) {
        total++;
        const number = String(message.index).padStart(3, "0");
        let entry;
        if (blob) {
          fetched++;
          entry = await bundle.addBlob(
            paths.relativeDownloadPath(
              "originals",
              inner,
              `message-${number}.eml`,
            ),
            blob,
          );
        } else {
          rebuilt++;
          entry = await bundle.add(
            paths.relativeDownloadPath(
              "originals",
              inner,
              `message-${number} (rebuilt from page).eml`,
            ),
            engine.reconstructedEml(record, message, mailContext),
          );
        }
        links.set(`${rowId}:${message.index}`, entry);
        if (total % 10 === 0)
          onProgress(`Saving original emails: ${total} so far…`);
      }
    }
    return { links, fetched, rebuilt, total, gaveUp: !!memo.disabled };
  }

  async function addEmlEntries(target, records, mailContext) {
    let threadOrdinal = 0;
    for await (const record of records()) {
      threadOrdinal++;
      const folder = `${String(threadOrdinal).padStart(5, "0")} - ${engine.archiveComponent(record.subject, "No subject")}`;
      for (const [offset, message] of (record.messages || []).entries()) {
        await target.add(
          `eml/${folder}/message-${String(offset + 1).padStart(3, "0")}.eml`,
          engine.reconstructedEml(record, message, mailContext),
        );
      }
    }
    if (!threadOrdinal)
      await target.add("eml/EMPTY.txt", "No conversations were selected.");
  }

  /**
   * The default save: one ZIP holding the emails in every chosen format and the selected attachments.
   * Files are added first so the readable page can link to them.
   */
  async function buildBundle(job, formats, options) {
    const context = await exportContext(job, options);
    const bundle = new Bundle(job, context.isPartial);
    const { envelope, records, mailContext, rowIds, onProgress } = context;
    const fetchOriginals = formats.includes("original");
    const { links, queued, total } = await addAttachments(
      bundle,
      job,
      context,
      options,
    );
    const linkFor = (record, message, item) =>
      links.get(`${rowIds.get(record)}:a:${message.index}:${item.ordinal}`) ||
      null;
    let originals = null;
    if (fetchOriginals) {
      onProgress("Saving original emails…");
      originals = await addOriginals(bundle, job, context, options);
      bundle.readme += `\nOriginal emails: ${originals.fetched} of ${originals.total} saved exactly as Gmail stores them (in originals/, attachments inside each file).${originals.rebuilt ? ` ${originals.rebuilt} could not be fetched and were rebuilt from the page instead; their names say so.` : ""}\n`;
    }
    const originalFor = (record, message) =>
      originals?.links.get(`${rowIds.get(record)}:${message.index}`) || null;

    onProgress("Writing the emails…");
    if (formats.includes("html"))
      await bundle.add(
        "emails.html",
        engine.htmlChunks(envelope, records(), linkFor, originalFor),
      );
    if (formats.includes("csv"))
      await bundle.add("emails.csv", engine.messagesCsvChunks(records()));
    if (formats.includes("json"))
      await bundle.add("emails.json", engine.jsonChunks(envelope, records()));
    if (formats.includes("mbox"))
      await bundle.add(
        "emails.mbox",
        engine.mboxChunks(records(), mailContext),
      );
    if (formats.includes("emlzip"))
      await addEmlEntries(bundle, records, mailContext);
    await bundle.add(
      "attachments.csv",
      engine.attachmentsCsvChunks(context.attachments()),
    );
    const blobs = await bundle.finish();
    const files = blobs.map((blob, index) => ({
      name:
        blobs.length > 1
          ? `${job.name} part ${index + 1}.zip`
          : `${job.name}.zip`,
      blob,
    }));
    return {
      files,
      isPartial: context.isPartial,
      queued,
      bundled: links.size,
      totalFiles: total,
      originals: originals
        ? {
            fetched: originals.fetched,
            rebuilt: originals.rebuilt,
            total: originals.total,
            gaveUp: originals.gaveUp,
          }
        : null,
    };
  }

  /** The "separate files" option: each chosen format is its own file. Attachments download into folders. */
  async function buildFiles(job, formats, options) {
    const context = await exportContext(job, options);
    const {
      envelope,
      records,
      attachments,
      mailContext,
      isPartial,
      onProgress,
    } = context;
    const textBlob = async (chunks, type) => {
      const parts = [];
      for await (const piece of chunks) parts.push(piece);
      return new Blob(parts, { type });
    };
    const files = [];
    for (const format of formats) {
      onProgress(`Preparing ${format}…`);
      if (format === "json")
        files.push({
          name: "emails.json",
          blob: await textBlob(
            engine.jsonChunks(envelope, records()),
            "application/json",
          ),
        });
      if (format === "csv")
        files.push({
          name: "emails.csv",
          blob: await textBlob(engine.messagesCsvChunks(records()), "text/csv"),
        });
      if (format === "html")
        files.push({
          name: "emails.html",
          blob: await textBlob(
            engine.htmlChunks(envelope, records()),
            "text/html",
          ),
        });
      if (format === "mbox")
        files.push({
          name: "emails.mbox",
          blob: await textBlob(
            engine.mboxChunks(records(), mailContext),
            "application/mbox",
          ),
        });
      if (format === "manifest")
        files.push({
          name: "attachments.csv",
          blob: await textBlob(
            engine.attachmentsCsvChunks(attachments()),
            "text/csv",
          ),
        });
      if (format === "emlzip") {
        const zip = new engine.ZipBuilder();
        await addEmlEntries(zip, records, mailContext);
        await zip.add(
          "README.txt",
          README(
            job,
            isPartial,
            "These EML files are rebuilt from the Gmail page. Attachments are saved separately in their folders, not inside each message.",
          ),
        );
        await zip.addChecksums();
        files.push({ name: "emails-eml.zip", blob: zip.finish() });
      }
    }
    return { files, isPartial };
  }

  /** Bundles separate files into one encrypted archive, so no plain copy of the mail is written. */
  async function encryptFiles(files, passphrase) {
    const zip = new engine.ZipBuilder();
    for (const file of files) await zip.addBlob(file.name, file.blob);
    await zip.addChecksums();
    const blob = await engine.encryptBlob(zip.finish(), passphrase, {
      contentName: "inboxfoundry-export.zip",
    });
    return [{ name: "export.ifenc", blob }];
  }

  /** Encrypts finished ZIPs one by one, so each part decrypts back to a normal ZIP. */
  async function encryptZips(files, passphrase) {
    const output = [];
    for (const file of files) {
      output.push({
        name: `${file.name}.ifenc`,
        blob: await engine.encryptBlob(file.blob, passphrase, {
          contentName: file.name,
        }),
      });
    }
    return output;
  }

  function downloadPathFor(job, fileName) {
    return paths.relativeDownloadPath(
      job.config.destination.rootFolder,
      job.name,
      fileName,
    );
  }

  function bundlePathFor(job, fileName) {
    return paths.relativeDownloadPath(
      job.config.destination.rootFolder,
      "",
      fileName,
    );
  }

  return {
    REASON_TEXT,
    partialReasons,
    fetchAttachment,
    fetchOriginal,
    buildBundle,
    buildFiles,
    encryptFiles,
    encryptZips,
    downloadPathFor,
    bundlePathFor,
  };
});
