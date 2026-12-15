// Generates 24-bit RGB (no-alpha) Chrome Web Store screenshots (1280x800) and small promo tile (440x280).
import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";

const root = resolve(import.meta.dirname, "..");
const outDir = resolve(root, "assets", "store");
const CANDIDATES = [
  process.env.INBOXFOUNDRY_CHROME,
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
  "chromium",
  "chromium-browser",
  "google-chrome",
].filter(Boolean);
const browserPath = CANDIDATES.find(
  (item) => spawnSync(item, ["--version"], { stdio: "ignore" }).status === 0,
);
if (!browserPath) {
  console.error("Chromium browser not found. Set INBOXFOUNDRY_CHROME.");
  process.exit(2);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBytes = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([len, typeBytes, data, crcBuf]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Converts an 8-bit RGBA or RGB PNG buffer into a strict 24-bit RGB PNG with zero alpha channel. */
function toNoAlphaRgbPng(pngBuffer) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (!pngBuffer.subarray(0, 8).equals(sig))
    throw new Error("Invalid PNG input");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatParts = [];
  while (offset < pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString("ascii");
    const data = pngBuffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2))
    throw new Error(`Unsupported PNG format: depth=${bitDepth} color=${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idatParts));
  const stride = width * bpp;
  const prev = Buffer.alloc(stride);
  const rgbRows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const inRowStart = y * (stride + 1);
    const filter = raw[inRowStart];
    const row = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const val = raw[inRowStart + 1 + x];
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = prev[x];
      const upLeft = x >= bpp ? prev[x - bpp] : 0;
      if (filter === 0) row[x] = val;
      else if (filter === 1) row[x] = (val + left) & 0xff;
      else if (filter === 2) row[x] = (val + up) & 0xff;
      else if (filter === 3) row[x] = (val + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) row[x] = (val + paeth(left, up, upLeft)) & 0xff;
      else throw new Error(`Unsupported PNG filter ${filter}`);
    }
    row.copy(prev);
    const outStart = y * (1 + width * 3);
    rgbRows[outStart] = 0;
    for (let px = 0; px < width; px++) {
      const src = px * bpp;
      const dst = outStart + 1 + px * 3;
      if (bpp === 4) {
        const a = row[src + 3] / 255;
        rgbRows[dst] = Math.round(row[src] * a + 255 * (1 - a));
        rgbRows[dst + 1] = Math.round(row[src + 1] * a + 255 * (1 - a));
        rgbRows[dst + 2] = Math.round(row[src + 2] * a + 255 * (1 - a));
      } else {
        rgbRows[dst] = row[src];
        rgbRows[dst + 1] = row[src + 1];
        rgbRows[dst + 2] = row[src + 2];
      }
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // Truecolor RGB, no alpha
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    sig,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", deflateSync(rgbRows, { level: 9 })),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.next = 1;
    this.pending = new Map();
    this.ready = new Promise((ok, no) => {
      this.socket.addEventListener("open", ok, { once: true });
      this.socket.addEventListener("error", () => no(new Error("CDP error")), {
        once: true,
      });
    });
    this.socket.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (!msg.id || !this.pending.has(msg.id)) return;
      const entry = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) entry.no(new Error(msg.error.message));
      else entry.ok(msg.result);
    });
  }
  async call(method, params = {}) {
    await this.ready;
    const id = this.next++;
    return new Promise((ok, no) => {
      this.pending.set(id, { ok, no });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.socket.close();
  }
}

const css = await readFile(resolve(root, "sidepanel.css"), "utf8");
const iconSvg = await readFile(resolve(root, "assets", "icon.svg"), "utf8");
const iconDataUrl = `data:image/svg+xml;base64,${Buffer.from(iconSvg).toString("base64")}`;

function shellPage({ badge, title, subtitle, gmailBody, panelHtml }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    width: 1280px;
    height: 800px;
    overflow: hidden;
    font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    background: linear-gradient(135deg, #0d2b1d 0%, #14442e 45%, #1c583c 100%);
    color: #17251c;
    display: grid;
    grid-template-rows: 74px 1fr;
    padding: 20px 26px 26px;
    gap: 16px;
  }
  .banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    color: #ffffff;
  }
  .banner-left { display: flex; align-items: center; gap: 14px; }
  .banner-left img { width: 44px; height: 44px; border-radius: 10px; box-shadow: 0 4px 14px #00000033; }
  .banner h1 { margin: 0; font-size: 23px; font-weight: 700; letter-spacing: -0.01em; }
  .banner p { margin: 2px 0 0; font-size: 13px; color: #cce3d4; }
  .banner-pill {
    padding: 6px 14px;
    border-radius: 999px;
    background: #ffffff1f;
    border: 1px solid #ffffff30;
    color: #f4f8f5;
    font-size: 12px;
    font-weight: 600;
  }
  .window {
    display: grid;
    grid-template-columns: 1fr 410px;
    background: #ffffff;
    border-radius: 14px;
    overflow: hidden;
    box-shadow: 0 22px 60px #0000004d;
    border: 1px solid #ffffff26;
    height: 684px;
  }
  .gmail-pane {
    background: #f6f8fc;
    color: #1f2328;
    border-right: 1px solid #dce2e9;
    display: grid;
    grid-template-rows: 52px 1fr;
  }
  .gmail-top {
    background: #ffffff;
    border-bottom: 1px solid #e4e8ee;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 18px;
  }
  .search-box {
    background: #eaf1fb;
    color: #324054;
    padding: 7px 14px;
    border-radius: 999px;
    font-size: 12px;
    width: 420px;
  }
  .gmail-main {
    display: grid;
    grid-template-columns: 170px 1fr;
  }
  .gmail-nav {
    padding: 14px 10px;
    display: grid;
    gap: 4px;
    align-content: start;
    font-size: 12px;
    color: #444746;
  }
  .nav-btn {
    padding: 8px 12px;
    border-radius: 999px;
    font-weight: 500;
  }
  .nav-btn.active { background: #d3e3fd; color: #041e49; font-weight: 700; }
  .compose-btn {
    background: #c2e7ff;
    color: #001d35;
    padding: 10px 16px;
    border-radius: 14px;
    font-weight: 700;
    margin-bottom: 10px;
    width: fit-content;
  }
  .gmail-content {
    background: #ffffff;
    margin: 10px 12px 12px 0;
    border-radius: 12px;
    border: 1px solid #e5e9f0;
    overflow: hidden;
    padding: 12px 16px;
  }
  .mail-row {
    display: grid;
    grid-template-columns: 22px 145px 1fr 78px;
    gap: 10px;
    align-items: center;
    padding: 10px 8px;
    border-bottom: 1px solid #eef1f5;
    font-size: 12px;
  }
  .mail-row.unread { font-weight: 700; background: #fbfcff; }
  .chip {
    display: inline-block;
    padding: 1px 7px;
    border-radius: 999px;
    background: #eef3fb;
    border: 1px solid #d5e1f4;
    font-size: 10px;
    color: #1f4b8f;
    margin-left: 6px;
    font-weight: 600;
  }
  .sidepanel-frame {
    background: var(--bg);
    color: var(--ink);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  .sidepanel-frame main {
    overflow: hidden;
  }
  .tree-card {
    background: #101713;
    color: #dff2e6;
    padding: 14px 16px;
    border-radius: 10px;
    font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
    margin-top: 12px;
  }
  .tree-card .hl { color: #f0b84b; font-weight: 700; }
  ${css}
  body.store-shot {
    margin: 0;
    width: 1280px;
    height: 800px;
    overflow: hidden;
    font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    background: linear-gradient(135deg, #0d2b1d 0%, #14442e 45%, #1c583c 100%);
    color: #17251c;
    display: grid;
    grid-template-rows: 74px 1fr;
    padding: 20px 26px 26px;
    gap: 16px;
  }
</style>
</head>
<body class="store-shot">
  <div class="banner">
    <div class="banner-left">
      <img src="${iconDataUrl}" alt="" />
      <div>
        <h1>${title}</h1>
        <p>${subtitle}</p>
      </div>
    </div>
    <span class="banner-pill">${badge}</span>
  </div>
  <div class="window">
    <div class="gmail-pane">
      <div class="gmail-top">
        <span style="font-weight:700;color:#202124">Webmail Workspace (Synthetic Demo)</span>
        <div class="search-box">from:billing@vendor.example has:attachment after:2026/01/01</div>
        <span style="font-size:11px;color:#5f6368">demo@example.com</span>
      </div>
      <div class="gmail-main">
        <div class="gmail-nav">
          <div class="compose-btn">Compose</div>
          <div class="nav-btn active">Inbox</div>
          <div class="nav-btn">Sent</div>
          <div class="nav-btn">All Mail</div>
          <div class="nav-btn">Label: Invoices</div>
        </div>
        <div class="gmail-content">${gmailBody}</div>
      </div>
    </div>
    <div class="sidepanel-frame">${panelHtml}</div>
  </div>
</body>
</html>`;
}

const gmailRowsHtml = `
  <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:8px;border-bottom:1px solid #e5e9f0;margin-bottom:4px">
    <strong style="font-size:13px">Search results · 1–6 of 24</strong>
    <span style="font-size:11px;color:#5f6368">All Mail / Label: Invoices</span>
  </div>
  <div class="mail-row unread"><span>☐</span><span>Acme Billing</span><span>August Statement #4021 <span class="chip">invoice-aug.pdf</span></span><span>Aug 29</span></div>
  <div class="mail-row"><span>☑</span><span>Cloud Host</span><span>Monthly Receipt — Aug 2026 <span class="chip">receipt.pdf</span></span><span>Aug 24</span></div>
  <div class="mail-row unread"><span>☐</span><span>Northwind Legal</span><span>Signed Master Services Agreement <span class="chip">msa-signed.pdf</span></span><span>Aug 19</span></div>
  <div class="mail-row"><span>☑</span><span>Travel Desk</span><span>Flight &amp; Hotel Confirmation <span class="chip">itinerary.pdf</span></span><span>Aug 12</span></div>
  <div class="mail-row"><span>☐</span><span>Studio Payroll</span><span>Q3 Contractor Summary <span class="chip">q3-summary.xlsx</span></span><span>Aug 05</span></div>
  <div class="mail-row"><span>☐</span><span>Design Vendor</span><span>Brand Asset Package <span class="chip">brand-kit.zip</span></span><span>Jul 30</span></div>
  <div class="tree-card">
    <div class="hl">100% Local Processing — Zero External Servers</div>
    <div>• Extension code loads strictly on demand inside your active Gmail tab</div>
    <div>• No remote scripts, no analytics, no telemetry, no AI training</div>
    <div>• Saves straight to Downloads/InboxFoundry/ or a local folder you pick</div>
  </div>
`;

const panelTopbar = `
  <header class="topbar">
    <div><h1>InboxFoundry</h1><p>Find, review and save the Gmail emails and attachments you need.</p></div>
    <span class="pill">v0.1.0</span>
  </header>
`;

const shot1 = shellPage({
  badge: "100% Local · Prominent Disclosure",
  title: "InboxFoundry for Gmail",
  subtitle: "Clear first-run disclosure before reading mail, plus clean filtered search",
  gmailBody: gmailRowsHtml,
  panelHtml: `${panelTopbar}
    <main>
      <section class="card status-card">
        <div class="status-line"><strong>Ready in Gmail</strong><span class="pill soft">Idle</span></div>
      </section>
      <section class="card consent">
        <h2>Before your first export</h2>
        <ul>
          <li>Everything stays on this computer. No server, account, analytics, or AI.</li>
          <li>Reads mail by opening conversations in this tab. <strong>Gmail marks each opened conversation as read.</strong></li>
          <li>Captured mail and search settings stay locally in this browser until you delete them.</li>
        </ul>
        <button type="button">I understand, continue</button>
      </section>
      <nav class="tabs">
        <button type="button" class="tab" aria-current="page">1 · Search</button>
        <button type="button" class="tab" disabled>2 · Review and save</button>
      </nav>
      <section class="card">
        <div class="everything">
          <span class="eyebrow">Quick full-view export</span>
          <button type="button" disabled>Save everything in this Gmail view</button>
        </div>
        <h2>Custom search &amp; filters</h2>
        <fieldset class="intent">
          <label><input type="radio" name="s1" /><span><strong>Attachments</strong><small>Files only</small></span></label>
          <label><input type="radio" name="s1" /><span><strong>Emails</strong><small>Threads only</small></span></label>
          <label><input type="radio" name="s1" checked /><span><strong>Both</strong><small>Mail + files</small></span></label>
        </fieldset>
      </section>
    </main>`,
});

const shot2 = shellPage({
  badge: "Safe Scan · Stop & Resume Anytime",
  title: "Search & Capture with Live Counters",
  subtitle: "Target senders, dates, labels, and file types — stop and resume safely anytime",
  gmailBody: gmailRowsHtml,
  panelHtml: `${panelTopbar}
    <main>
      <section class="card status-card">
        <div class="status-line"><strong>Reading conversation 18…</strong><span class="pill soft">Scanning</span></div>
        <div class="progress-wrap"><div class="progress-bar" style="width:72%"></div></div>
        <div class="metrics">
          <span><b>18</b> opened</span>
          <span><b>14</b> matched</span>
          <span><b>4</b> not matched</span>
          <span><b>0</b> unreadable</span>
          <span><b>0</b> files saved</span>
          <span><b>0</b> file problems</span>
        </div>
        <p class="micro">18 of ~24 · 22.4/min · ~1 min left</p>
        <ul class="warnings"><li>3 conversation(s) were unread and are now marked as read in Gmail.</li></ul>
      </section>
      <nav class="tabs">
        <button type="button" class="tab" aria-current="page">1 · Search</button>
        <button type="button" class="tab" disabled>2 · Review and save</button>
      </nav>
      <section class="card">
        <div class="form">
          <div class="two">
            <label>From<input value="billing@vendor.example" /></label>
            <label>File type<select><option>PDF</option></select></label>
          </div>
          <div class="two">
            <label>From date<input value="2026-01-01" /></label>
            <label>To date<input value="2026-08-31" /></label>
          </div>
          <p class="query-preview"><span>Gmail search</span>: <code>from:billing@vendor.example after:2026/01/01 before:2026/09/01</code></p>
        </div>
        <div class="actions">
          <button type="button" class="warn full-span">Stop safely</button>
        </div>
        <p class="micro">Finding downloads nothing. You choose what to save in the next step.</p>
      </section>
    </main>`,
});

const shot3 = shellPage({
  badge: "Review Before Saving · Nothing Missed",
  title: "Review, Filter & Pick Exact Items",
  subtitle: "Search, filter, Shift-click, or untick clutter before writing files to disk",
  gmailBody: gmailRowsHtml,
  panelHtml: `${panelTopbar}
    <main>
      <section class="card status-card">
        <div class="status-line"><strong>Scan finished. Review, then save.</strong><span class="pill soft">Ready to review</span></div>
        <div class="metrics">
          <span><b>24</b> opened</span>
          <span><b>18</b> matched</span>
          <span><b>6</b> not matched</span>
          <span><b>0</b> unreadable</span>
          <span><b>0</b> files saved</span>
          <span><b>0</b> file problems</span>
        </div>
      </section>
      <nav class="tabs">
        <button type="button" class="tab">1 · Search</button>
        <button type="button" class="tab" aria-current="page">2 · Review and save</button>
      </nav>
      <section class="card">
        <div class="review-head">
          <div><h2>Batch 001 2026-12-06</h2><p class="micro">18 conversation(s) matched from 24 opened.</p></div>
          <button type="button" class="quiet">Full tab</button>
        </div>
        <h3 class="list-title">Conversations <span>17 of 18 selected</span></h3>
        <div class="file-list" style="max-height:145px">
          <label class="file-row"><input type="checkbox" checked /><span><span class="file-name">August Statement #4021</span><span class="file-meta">Acme Billing · 2026-08-29 · 2 msg · 1 file · was unread</span></span><span class="state"></span></label>
          <label class="file-row"><input type="checkbox" checked /><span><span class="file-name">Signed Master Services Agreement</span><span class="file-meta">Northwind Legal · 2026-08-19 · 4 msg · 2 files</span></span><span class="state"></span></label>
          <label class="file-row is-omitted"><input type="checkbox" /><span><span class="file-name">Newsletter Promo</span><span class="file-meta">Marketing · 2026-08-08 · 1 msg · 0 files</span></span><span class="state"></span></label>
        </div>
        <h3 class="list-title" style="margin-top:8px">Files <span>19 of 21 selected</span></h3>
        <div class="file-list" style="max-height:105px">
          <label class="file-row"><input type="checkbox" checked /><span><span class="file-name">invoice-aug.pdf</span><span class="file-meta">248.4 KB · August Statement #4021</span></span><span class="state">not saved yet</span></label>
          <label class="file-row"><input type="checkbox" checked /><span><span class="file-name">msa-signed.pdf</span><span class="file-meta">1.4 MB · Signed Master Services Agreement</span></span><span class="state">not saved yet</span></label>
        </div>
        <div class="save-bar" style="margin-top:8px">
          <p>17 of 18 conversation(s) and 19 file(s) will be saved in one ZIP.</p>
          <button type="button">Save ZIP</button>
        </div>
      </section>
    </main>`,
});

const shot4 = shellPage({
  badge: "One ZIP · Direct Folder · AES-256 Encryption",
  title: "Clean, Verifiable Exports with Original EMLs",
  subtitle: "Save one ZIP, stream directly to a folder, or encrypt with AES-256-GCM",
  gmailBody: `
    <h2 style="margin:4px 0 10px;font-size:15px;color:#17251c">Saved Output Structure (Downloads/InboxFoundry/)</h2>
    <div class="tree-card" style="font-size:12.5px;line-height:1.7">
      <div class="hl">Batch 001 2026-12-06.zip</div>
      <div>├── emails.html        <span style="color:#9fc6ad">(offline searchable reader; print to PDF)</span></div>
      <div>├── emails.csv         <span style="color:#9fc6ad">(one row per message, formula-safe)</span></div>
      <div>├── emails.json        <span style="color:#9fc6ad">(full structured record + SHA-256 hashes)</span></div>
      <div>├── emails.mbox        <span style="color:#9fc6ad">(for Thunderbird / Apple Mail / Outlook)</span></div>
      <div>├── attachments.csv    <span style="color:#9fc6ad">(every file found &amp; status)</span></div>
      <div>├── attachments/00001 - August Statement #4021/Message-001/invoice-aug.pdf</div>
      <div>├── originals/00001 - August Statement #4021/message-001.eml</div>
      <div>├── README.txt</div>
      <div>└── CHECKSUMS.sha256</div>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px">
      <div style="background:#f6faf7;border:1px solid #d4ddd6;border-radius:10px;padding:12px">
        <strong style="color:#176b45">AES-256-GCM Encryption (.ifenc)</strong>
        <p style="margin:4px 0 0;font-size:12px;color:#4a5a4f">PBKDF2-HMAC-SHA-256 (600,000 iterations). Encrypts the entire ZIP including attachments with zero plain copy written to disk.</p>
      </div>
      <div style="background:#f6faf7;border:1px solid #d4ddd6;border-radius:10px;padding:12px">
        <strong style="color:#176b45">Full Local Data Control</strong>
        <p style="margin:4px 0 0;font-size:12px;color:#4a5a4f">Delete individual batches, clear saved-mail history, or wipe all local IndexedDB &amp; extension storage anytime.</p>
      </div>
    </div>`,
  panelHtml: `${panelTopbar}
    <main>
      <div class="notice info"><span>Saved to Downloads/InboxFoundry/Batch 001 2026-12-06.zip. All 24 original emails were saved, with their attachments inside.</span></div>
      <section class="card">
        <details open style="margin-top:0">
          <summary>Save options <span>One ZIP with everything</span></summary>
          <div class="form">
            <div class="row wrap">
              <button type="button" class="quiet">Everyday archive</button>
              <button type="button" class="quiet">Complete backup</button>
              <button type="button" class="quiet">Files only</button>
            </div>
            <div class="checks vertical">
              <label><input type="radio" name="m4" checked />One ZIP file with everything (recommended)</label>
              <label><input type="radio" name="m4" />Directly to a chosen folder (streams large exports)</label>
              <label><input type="radio" name="m4" />Separate files, with attachments in folders</label>
            </div>
            <div class="checks vertical">
              <label><input type="checkbox" checked />Original emails (EML as Gmail stores them)</label>
              <label><input type="checkbox" checked />Readable page (HTML; print to PDF)</label>
              <label><input type="checkbox" checked />Spreadsheet (CSV) &amp; Complete data (JSON)</label>
              <label><input type="checkbox" checked />Mailbox (MBOX)</label>
            </div>
            <label class="check"><input type="checkbox" checked />Encrypt with a passphrase (AES-256-GCM)</label>
          </div>
        </details>
      </section>
    </main>`,
});

const promoHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    width: 440px;
    height: 280px;
    overflow: hidden;
    background: linear-gradient(135deg, #0d2e20 0%, #176b45 100%);
    color: #ffffff;
    font: 14px/1.4 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    padding: 24px 26px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .head { display: flex; align-items: center; gap: 14px; }
  .head img { width: 56px; height: 56px; border-radius: 14px; box-shadow: 0 6px 18px #00000040; }
  h1 { margin: 0; font-size: 24px; letter-spacing: -0.01em; }
  .sub { margin: 2px 0 0; font-size: 12px; color: #cde6d7; }
  .copy { font-size: 14px; color: #f2f8f4; margin: 12px 0 10px; }
  .chips { display: flex; flex-wrap: nowrap; gap: 6px; }
  .chip {
    padding: 4px 8px;
    border-radius: 999px;
    background: #ffffff1f;
    border: 1px solid #ffffff33;
    font-size: 10.5px;
    font-weight: 600;
    white-space: nowrap;
  }
  .chip.gold { background: #f0b84b; color: #12261c; border-color: #f0b84b; }
</style>
</head>
<body>
  <div>
    <div class="head">
      <img src="${iconDataUrl}" alt="" />
      <div>
        <h1>InboxFoundry</h1>
        <p class="sub">Local Email &amp; Attachment Exporter for Gmail</p>
      </div>
    </div>
    <p class="copy">Find, review, and save Gmail conversations, original EMLs, and attachments directly to your computer.</p>
  </div>
  <div class="chips">
    <span class="chip gold">100% Local</span>
    <span class="chip">One ZIP / Folder</span>
    <span class="chip">AES-256 Encrypted</span>
    <span class="chip">Zero Servers</span>
  </div>
</body>
</html>`;

await mkdir(outDir, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "inboxfoundry-shots-"));
const child = spawn(
  browserPath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--remote-debugging-port=0",
    `--user-data-dir=${temp}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);

let stderr = "";
child.stderr.setEncoding("utf8");
child.stderr.on("data", (chunk) => {
  stderr += chunk;
});

try {
  const ws = await (async () => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const m = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) return m[1];
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("Timed out waiting for Chromium DevTools");
  })();
  const base = ws.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "");
  const targets = await (await fetch(`${base}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === "page");
  const cdp = new Cdp(pageTarget.webSocketDebuggerUrl);
  await cdp.call("Page.enable");
  await cdp.call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });

  const renderAndSave = async (html, width, height, fileName) => {
    await cdp.call("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const htmlPath = join(temp, `${fileName}.html`);
    await writeFile(htmlPath, html, "utf8");
    await cdp.call("Page.navigate", { url: `file://${htmlPath}` });
    await new Promise((r) => setTimeout(r, 350));
    const { data } = await cdp.call("Page.captureScreenshot", {
      format: "png",
    });
    const rgbPng = toNoAlphaRgbPng(Buffer.from(data, "base64"));
    await writeFile(join(outDir, fileName), rgbPng);
    console.log(`Generated ${join("assets/store", fileName)} (${width}x${height}, no alpha, ${rgbPng.length} bytes)`);
  };

  await renderAndSave(shot1, 1280, 800, "screenshot-1-consent-and-search.png");
  await renderAndSave(shot2, 1280, 800, "screenshot-2-scan-progress.png");
  await renderAndSave(shot3, 1280, 800, "screenshot-3-review-and-filter.png");
  await renderAndSave(shot4, 1280, 800, "screenshot-4-save-options-and-export.png");
  await renderAndSave(promoHtml, 440, 280, "promo-tile-440x280.png");
  cdp.close();
} finally {
  child.kill("SIGKILL");
  await new Promise((r) => setTimeout(r, 150));
  await rm(temp, { recursive: true, force: true }).catch(() => {});
}
