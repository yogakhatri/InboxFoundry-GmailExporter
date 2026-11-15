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
    `InboxFoundry export\n\nBatch: ${job.name}\nPartial: ${isPartial ? "yes" : "no"}\n\n${extra}\n\nCHECKSUMS.sha256 detects accidental corruption of the files in this package. It does not prove authenticity. Emails are copies read from the Gmail web page, not Google's original message source.\n`;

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
    const records = async function* records() {
      let done = 0;
      for await (const row of store.iterateRecords(job.id)) {
        if (excluded.has(row.id)) continue;
        done++;
        if (done % 25 === 0)
          onProgress(`Writing conversation ${done} of ${kept}…`);
        rowIds.set(row.record, row.id);
        yield row.record;
      }
    };
    return {
      envelope,
      excluded,
      records,
      rowIds,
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
    const { links, queued, total } = await addAttachments(
      bundle,
      job,
      context,
      options,
    );
    const linkFor = (record, message, item) =>
      links.get(`${rowIds.get(record)}:a:${message.index}:${item.ordinal}`) ||
      null;

    onProgress("Writing the emails…");
    if (formats.includes("html"))
      await bundle.add(
        "emails.html",
        engine.htmlChunks(envelope, records(), linkFor),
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
    buildBundle,
    buildFiles,
    encryptFiles,
    encryptZips,
    downloadPathFor,
    bundlePathFor,
  };
});
