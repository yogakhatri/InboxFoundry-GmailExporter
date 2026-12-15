(function initRfc822Parser(root, factory) {
  const api = factory();
  root.InboxFoundry = { ...(root.InboxFoundry || {}), rfc822: api };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis, function createRfc822Parser() {
  "use strict";

  const textDecoderFor = (charset) => {
    try {
      return new TextDecoder(String(charset || "utf-8").trim());
    } catch {
      return new TextDecoder("utf-8");
    }
  };

  function decodeBase64Bytes(text) {
    const clean = String(text ?? "").replace(/[\r\n\s]+/g, "");
    if (!clean) return new Uint8Array(0);
    try {
      const binary = atob(clean);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index++) {
        bytes[index] = binary.charCodeAt(index);
      }
      return bytes;
    } catch {
      return new Uint8Array(0);
    }
  }

  function decodeQuotedPrintableBytes(text) {
    const unfolded = String(text ?? "").replace(/=\r?\n/g, "");
    const bytes = [];
    for (let index = 0; index < unfolded.length; index++) {
      const char = unfolded[index];
      if (
        char === "=" &&
        /^[0-9a-f]{2}$/i.test(unfolded.slice(index + 1, index + 3))
      ) {
        bytes.push(parseInt(unfolded.slice(index + 1, index + 3), 16));
        index += 2;
      } else {
        const code = unfolded.charCodeAt(index);
        if (code <= 0xff) bytes.push(code);
        else {
          for (const byte of new TextEncoder().encode(unfolded[index]))
            bytes.push(byte);
        }
      }
    }
    return Uint8Array.from(bytes);
  }

  function decodeTransferBytes(body, encoding) {
    const mode = String(encoding ?? "")
      .trim()
      .toLowerCase();
    if (mode === "base64") return decodeBase64Bytes(body);
    if (mode === "quoted-printable") return decodeQuotedPrintableBytes(body);
    return new TextEncoder().encode(String(body ?? ""));
  }

  function decodeText(bytes, charset) {
    return textDecoderFor(charset).decode(bytes);
  }

  function decodeHeaderWords(value) {
    return String(value ?? "")
      .replace(/\?=\s+=\?/g, "?==?")
      .replace(
        /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi,
        (whole, charset, enc, payload) => {
          try {
            const bytes =
              enc.toLowerCase() === "b"
                ? decodeBase64Bytes(payload)
                : decodeQuotedPrintableBytes(payload.replace(/_/g, " "));
            return decodeText(bytes, charset);
          } catch {
            return whole;
          }
        },
      );
  }

  function splitHeadersAndBody(raw) {
    const normalized = String(raw ?? "").replace(/^\uFEFF/, "");
    const match = normalized.match(/\r?\n\r?\n/);
    if (!match) return { headerText: normalized, body: "" };
    return {
      headerText: normalized.slice(0, match.index),
      body: normalized.slice(match.index + match[0].length),
    };
  }

  function parseHeaders(headerText) {
    const unfolded = String(headerText ?? "").replace(/\r?\n[ \t]+/g, " ");
    const map = new Map();
    for (const line of unfolded.split(/\r?\n/)) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = decodeHeaderWords(line.slice(colon + 1).trim());
      if (!map.has(name)) map.set(name, []);
      map.get(name).push(value);
    }
    return map;
  }

  function parseParams(headerValue) {
    const text = String(headerValue ?? "");
    const parts = [];
    let current = "";
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (char === "\\" && quoted && index + 1 < text.length) {
        current += char + text[++index];
        continue;
      }
      if (char === '"') quoted = !quoted;
      if (char === ";" && !quoted) {
        parts.push(current);
        current = "";
      } else {
        current += char;
      }
    }
    parts.push(current);
    const main = (parts.shift() || "").trim().toLowerCase();
    const params = {};
    const continuations = new Map();
    for (const part of parts) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const key = part.slice(0, eq).trim().toLowerCase();
      let value = part.slice(eq + 1).trim();
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1).replace(/\\(.)/g, "$1");
      }
      const cont = key.match(/^([a-z0-9-]+)\*(\d+)(\*?)$/);
      if (cont) {
        const [, baseKey, indexText, encodedFlag] = cont;
        const list = continuations.get(baseKey) || [];
        list.push({
          index: Number(indexText),
          value,
          encoded: encodedFlag === "*",
        });
        continuations.set(baseKey, list);
      } else if (key.endsWith("*")) {
        const plainKey = key.slice(0, -1);
        const star = value.match(/^[^']*'[^']*'(.*)$/);
        if (star) {
          try {
            params[plainKey] = decodeURIComponent(star[1]);
          } catch {
            params[plainKey] = star[1];
          }
        }
      } else if (!(key in params)) {
        params[key] = value;
      }
    }
    for (const [baseKey, list] of continuations.entries()) {
      list.sort((a, b) => a.index - b.index);
      const joined = list.map((item) => item.value).join("");
      const hasEncoded = list.some((item) => item.encoded);
      const star = hasEncoded ? joined.match(/^[^']*'[^']*'(.*)$/) : null;
      if (star) {
        try {
          params[baseKey] = decodeURIComponent(star[1]);
        } catch {
          params[baseKey] = star[1];
        }
      } else {
        params[baseKey] = joined;
      }
    }
    return { main, params };
  }

  function parseAddresses(value) {
    const results = [];
    const text = String(value ?? "");
    const chunks = [];
    let current = "";
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (char === "\\" && quoted && index + 1 < text.length) {
        current += char + text[++index];
        continue;
      }
      if (char === '"') quoted = !quoted;
      if (char === "," && !quoted) {
        chunks.push(current);
        current = "";
      } else {
        current += char;
      }
    }
    chunks.push(current);
    for (const chunk of chunks) {
      const trimmed = chunk.trim();
      if (!trimmed) continue;
      const bracket = trimmed.match(/^(.*?)<([^<>@\s]+@[^<>@\s]+)>$/);
      if (bracket) {
        const name = bracket[1].trim().replace(/^"|"$/g, "").trim();
        results.push({
          address: bracket[2].trim(),
          name: name || null,
        });
        continue;
      }
      const plain = trimmed.match(/[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+/);
      if (plain) results.push({ address: plain[0], name: null });
    }
    return results;
  }

  function splitMultipart(body, boundary) {
    const marker = `--${boundary}`;
    const lines = String(body ?? "").split(/\r?\n/);
    const parts = [];
    let current = null;
    for (const line of lines) {
      const trimmed = line.replace(/[ \t]+$/, "");
      if (trimmed === `${marker}--`) {
        if (current) parts.push(current.join("\r\n"));
        break;
      }
      if (trimmed === marker) {
        if (current) parts.push(current.join("\r\n"));
        current = [];
        continue;
      }
      if (current) current.push(line);
    }
    return parts;
  }

  function stripHtmlToText(html) {
    return String(html ?? "")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6])\b[^>]*>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
  }

  function walkMime(rawPart, collector) {
    const { headerText, body } = splitHeadersAndBody(rawPart);
    const headers = parseHeaders(headerText);
    const contentType = parseParams(
      headers.get("content-type")?.[0] || "text/plain; charset=utf-8",
    );
    const disposition = parseParams(
      headers.get("content-disposition")?.[0] || "",
    );
    const transferEncoding = headers.get("content-transfer-encoding")?.[0] || "";
    const contentId = (headers.get("content-id")?.[0] || "").replace(
      /^<|>$/g,
      "",
    );
    const media = contentType.main || "text/plain";

    if (media.startsWith("multipart/") && contentType.params.boundary) {
      for (const child of splitMultipart(body, contentType.params.boundary)) {
        walkMime(child, collector);
      }
      return;
    }

    const fileName =
      disposition.params.filename || contentType.params.name || "";
    const isAttachment =
      disposition.main === "attachment" ||
      (!!fileName && media !== "text/plain" && media !== "text/html") ||
      (disposition.main === "inline" && !!fileName && !media.startsWith("text/"));

    const bytes = decodeTransferBytes(body, transferEncoding);
    if (isAttachment) {
      collector.attachments.push({
        ordinal: collector.attachments.length + 1,
        fileName: fileName || `attachment-${collector.attachments.length + 1}`,
        sizeBytes: bytes.length,
        contentType: media,
        contentId: contentId || null,
        bytes,
      });
      return;
    }

    if (media === "text/plain") {
      collector.textParts.push(decodeText(bytes, contentType.params.charset));
    } else if (media === "text/html") {
      collector.htmlParts.push(decodeText(bytes, contentType.params.charset));
    }
  }

  function parseMessage(raw, options = {}) {
    const { headerText, body } = splitHeadersAndBody(raw);
    const headers = parseHeaders(headerText);
    const fromParsed = parseAddresses(headers.get("from")?.[0] || "")[0] || {
      address: "",
      name: null,
    };
    const toList = [
      ...parseAddresses((headers.get("to") || []).join(", ")),
      ...parseAddresses((headers.get("cc") || []).join(", ")),
    ]
      .map((item) => item.address)
      .filter((addr) => addr && addr !== fromParsed.address);
    const dateRaw = headers.get("date")?.[0] || "";
    const parsedDate = dateRaw ? new Date(dateRaw) : null;
    const validDate =
      parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;
    const messageId = (headers.get("message-id")?.[0] || "").trim() || null;
    const subject = headers.get("subject")?.[0] || "";

    const collector = { textParts: [], htmlParts: [], attachments: [] };
    walkMime(raw, collector);
    const bodyHtmlRaw = collector.htmlParts.join("\n");
    const bodyTextRaw =
      collector.textParts.join("\n") ||
      (bodyHtmlRaw ? stripHtmlToText(bodyHtmlRaw) : body.trim());

    const attachments = options.includeBytes
      ? collector.attachments
      : collector.attachments.map(({ ordinal, fileName, sizeBytes, contentType }) => ({
          ordinal,
          fileName,
          sizeBytes,
          contentType,
          url: null,
          canClick: false,
          fromRfc822: true,
        }));

    return {
      subject,
      from: fromParsed.address,
      fromName: fromParsed.name,
      recipients: [...new Set(toList)],
      date: dateRaw,
      dateIso: validDate ? validDate.toISOString() : null,
      dateSource: validDate ? "displayed" : "unknown",
      rawHeaderText: headerText,
      rfcMessageId: messageId,
      bodyTextRaw,
      bodyHtmlRaw,
      attachments,
    };
  }

  return {
    decodeHeaderWords,
    parseMessage,
  };
});
