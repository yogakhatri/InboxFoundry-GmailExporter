(function initGmailOriginal(root, factory) {
  const api = factory();
  root.InboxFoundry = { ...(root.InboxFoundry || {}), gmailOriginal: api };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis, function createGmailOriginal() {
  "use strict";

  // Gmail's "Show original" and "Download original" pages give each message exactly as Google stores it:
  // every header, every part, and every attachment inside it. None of this is a documented API, so every
  // result is checked, and the export falls back to the message rebuilt from the page when it fails.

  const GMAIL_ORIGIN = "https://mail.google.com";
  const HEX_ID = /^[0-9a-f]{12,20}$/i;
  const IK = /^[0-9a-f]{6,16}$/i;

  /** A Gmail message ID as both hex (legacy) and decimal (msg-f) forms, or null when it isn't one. */
  function messageIdForms(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return null;
    const decimal = raw.match(/msg-[af]:r?(\d{6,25})/i)?.[1];
    try {
      if (decimal && /msg-f:/i.test(raw))
        return { hex: BigInt(decimal).toString(16), decimal };
      if (HEX_ID.test(raw))
        return {
          hex: raw.toLowerCase(),
          decimal: BigInt(`0x${raw}`).toString(),
        };
    } catch {
      return null;
    }
    return null;
  }

  function slotOf(accountSlot) {
    const slot = String(accountSlot ?? "0");
    return /^\d{1,2}$/.test(slot) ? slot : "0";
  }

  /** The Gmail origin of a job's source page, or the standard one. Anything not on mail.google.com is ignored. */
  function gmailOrigin(sourceUrl) {
    try {
      const url = new URL(String(sourceUrl ?? ""));
      if (url.protocol === "https:" && url.hostname === "mail.google.com")
        return url.origin;
    } catch {
      // Use the standard origin.
    }
    return GMAIL_ORIGIN;
  }

  /** URLs that may return a message's original source, most likely first. All on mail.google.com. */
  function originalUrls(
    messageId,
    { accountSlot = "0", ik = "", sourceUrl = "" } = {},
  ) {
    const forms = messageIdForms(messageId);
    if (!forms) return [];
    const base = `${gmailOrigin(sourceUrl)}/mail/u/${slotOf(accountSlot)}/`;
    const key = IK.test(String(ik)) ? String(ik) : "";
    const urls = [];
    if (key) {
      urls.push(
        `${base}?ui=2&ik=${key}&view=att&th=${forms.hex}&attid=0&disp=comp&safe=1&zw`,
      );
      urls.push(`${base}?ik=${key}&view=om&permmsgid=msg-f:${forms.decimal}`);
    }
    urls.push(`${base}?view=om&permmsgid=msg-f:${forms.decimal}`);
    urls.push(`${base}?ui=2&view=om&th=${forms.hex}`);
    return urls;
  }

  function isOriginalUrl(value) {
    try {
      const url = new URL(String(value ?? ""));
      return (
        url.protocol === "https:" &&
        url.hostname === "mail.google.com" &&
        /^\/mail\/u\/\d{1,2}\/?$/.test(url.pathname) &&
        ["om", "att"].includes(url.searchParams.get("view"))
      );
    } catch {
      return false;
    }
  }

  const ENTITIES = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };

  function decodeEntities(text) {
    return String(text).replace(
      /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
      (whole, code) => {
        if (code[0] === "#") {
          const number =
            code[1] === "x" || code[1] === "X"
              ? parseInt(code.slice(2), 16)
              : parseInt(code.slice(1), 10);
          return Number.isFinite(number) && number <= 0x10ffff
            ? String.fromCodePoint(number)
            : whole;
        }
        return ENTITIES[code.toLowerCase()] ?? whole;
      },
    );
  }

  /** The raw message inside Gmail's "Show original" page, or null. */
  function rawFromShowOriginalPage(html) {
    const match = String(html ?? "").match(
      /<pre\b[^>]*\bid=["']?raw_message_text["']?[^>]*>([\s\S]*?)<\/pre>/i,
    );
    if (!match) return null;
    return decodeEntities(match[1].replace(/<[^>]+>/g, ""));
  }

  /**
   * True when text starts with an RFC 822 header block that names a sender or date. Rejects sign-in
   * pages, error pages, and anything else Gmail may return in place of a message.
   */
  function looksLikeRfc822(text) {
    const head = String(text ?? "")
      .slice(0, 65536)
      .replace(/^\uFEFF/, "");
    const end = head.search(/\r?\n\r?\n/);
    if (end <= 0) return false;
    const lines = head.slice(0, end).split(/\r?\n/);
    if (!/^[\x21-\x39\x3b-\x7e]+:/.test(lines[0])) return false;
    if (/^<!doctype|^<html/i.test(lines[0])) return false;
    for (const line of lines) {
      if (!/^[\x21-\x39\x3b-\x7e]+:/.test(line) && !/^[ \t]/.test(line))
        return false;
    }
    return lines.some((line) =>
      /^(from|date|message-id|received):/i.test(line),
    );
  }

  /** Normalises line endings to CRLF, as RFC 5322 and most mail programs expect in an .eml file. */
  function toCrlf(text) {
    return String(text).replace(/\r?\n/g, "\r\n");
  }

  /** Finds Gmail's per-session key (ik) in the page, which some original-message links need. */
  function findIk(documentRef) {
    const candidates = [];
    try {
      for (const element of documentRef.querySelectorAll(
        '[download_url], a[href*="ik="], img[src*="ik="]',
      )) {
        candidates.push(
          element.getAttribute("download_url"),
          element.getAttribute("href"),
          element.getAttribute("src"),
        );
      }
    } catch {
      // A missing or detached document has no key.
    }
    for (const value of candidates) {
      const match = String(value ?? "").match(
        /[?&]ik=([0-9a-f]{6,16})(?:&|$)/i,
      );
      if (match) return match[1];
    }
    try {
      for (const script of documentRef.querySelectorAll("script:not([src])")) {
        const source = script.textContent || "";
        const at = source.indexOf("GLOBALS=");
        if (at < 0) continue;
        const values = parseFirstArray(source.slice(at + 8, at + 8 + 20000));
        const ik = values?.[9];
        if (typeof ik === "string" && IK.test(ik)) return ik;
      }
    } catch {
      // No key in the page.
    }
    return "";
  }

  /** Parses the JSON-compatible array at the start of text, or returns null. */
  function parseFirstArray(text) {
    const start = text.indexOf("[");
    if (start < 0 || start > 5) return null;
    let depth = 0;
    let inString = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (inString) {
        if (char === "\\") index++;
        else if (char === '"') inString = false;
        continue;
      }
      if (char === '"') inString = true;
      else if (char === "[") depth++;
      else if (char === "]" && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, index + 1));
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  return {
    messageIdForms,
    originalUrls,
    isOriginalUrl,
    rawFromShowOriginalPage,
    looksLikeRfc822,
    toCrlf,
    findIk,
    decodeEntities,
  };
});
