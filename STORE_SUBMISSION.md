# Chrome Web Store Submission Kit — InboxFoundry

> **Pre-Submission Gate:** Before uploading to the Chrome Web Store Developer Dashboard:
> 1. Run the full live Gmail manual checklist in [docs/TESTING.md](docs/TESTING.md) on a real test Gmail account (`Check Gmail compatibility` -> verify `attachmentFetch` and `originalFetch`).
> 2. Confirm whether `https://*.googleusercontent.com/*` in [manifest.json](manifest.json) can be narrowed based on live Gmail attachment URLs or must stay wildcard.
> 3. Host [PRIVACY.md](PRIVACY.md) (or Section 4 below) at a public HTTPS URL and update the placeholder URL below.

---

## 1. Store Listing Copy

- **Store Title (58 / 75 chars):**
  `InboxFoundry — Local Email & Attachment Exporter for Gmail`
- **Manifest `name` (23 chars):**
  `InboxFoundry for Gmail` *(or match Store Title before upload)*
- **Summary (129 / 132 chars):**
  `Find, review, and save Gmail conversations and attachments directly to your computer. 100% local — no account, no server, no AI.`
- **Manifest `description` (116 / 132 chars):**
  `Find exactly the Gmail conversations and attachments you need and save them to your computer. No account, no server.`
- **Category:** `Productivity`
- **Language:** `English`

### Full Store Description

```text
InboxFoundry helps you find, review, and save specific Gmail conversations and attachments directly to your computer — with zero external servers, zero user accounts, zero tracking, and zero AI services.

Everything runs 100% locally inside your active Chrome session.

KEY FEATURES
• Quick Full-View Export or Targeted Search: Save everything in your current Gmail view (such as All Mail, Sent, or a label) or filter by sender, recipient, subject, keywords, date range, file type, and file name.
• Review Before Downloading: Nothing downloads during the scan. Search, sort, filter, Shift-click, or use keyboard shortcuts to choose the exact conversations and files you want to keep.
• Multiple Export Formats in One ZIP (or Direct Folder):
  – Original emails (.eml as stored by Gmail, falling back to page reconstruction if unavailable)
  – Readable HTML archive (searchable offline & print-ready for PDF)
  – Spreadsheet CSV (emails.csv + attachments.csv with formula protection)
  – Complete JSON with per-thread SHA-256 integrity hashes
  – MBOX & per-message EML for Outlook, Apple Mail, and Thunderbird
  – Optional direct streaming to a chosen local folder (File System Access API)
• Optional Client-Side Encryption: Protect exported archives with passphrase-based AES-256-GCM encryption (PBKDF2-HMAC-SHA-256, 600,000 iterations) and decrypt them right inside the side panel.
• Repeat Export Deduplication & Safe Resume: Stop safely anytime, survive tab reloads or browser restarts, and skip already-exported conversations on repeat runs.
• Transparent Local Controls: Explicit first-run disclosure warning that opening conversations marks them as read in Gmail, plus one-click deletion of individual batches, repeat-export history, or all local extension data.

PRIVACY & SECURITY FIRST
• 100% client-side execution: Zero remote servers, zero analytics, zero telemetry, zero external scripts.
• On-demand injection only: No script runs in Gmail until you accept the first-run notice and start an action.
• Honest partiality reporting: If a scan stops early, hits a safety limit, or skips an unreadable conversation, every export clearly marks the batch as partial and explains why.

Independent open-source software (MIT License), not affiliated with or endorsed by Google. Gmail is a trademark of Google LLC.
```

---

## 2. Exact Permission Justifications (CWS Developer Dashboard)

### Single Purpose Description
`InboxFoundry searches, reviews, and exports user-selected Gmail conversations and attachments from the user's open Gmail tab directly to their local computer.`

### API Permissions

| Permission | Dashboard Justification |
| :--- | :--- |
| **`downloads`** | Saves generated export archives (`ZIP`, `.ifenc`, `HTML`, `CSV`, `JSON`, `MBOX`), decrypted exports, and fallback individual attachments into the user's Downloads folder under `InboxFoundry/`, tracks download completion/errors, and cancels/erases disguised `text/html` error responses if Gmail returns a warning/sign-in page instead of a file. |
| **`scripting`** | Injects the Gmail page reader (`content.js` and helper modules) strictly on demand into the user's active `https://mail.google.com/*` tab only after the user accepts the first-run disclosure and clicks a scan, preview, or compatibility-check button. Using `scripting` instead of static `content_scripts` guarantees zero extension code runs on Gmail unless explicitly requested. |
| **`sidePanel`** | Renders the entire InboxFoundry search, consent, review, export, encryption, and local data management interface inside Chrome's Side Panel beside the active Gmail tab (`chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`). |
| **`storage`** | Stores local extension preferences and state in `chrome.storage.local`: first-run consent acknowledgement, active search form inputs, current batch pointer, sequential batch counter, and a short-lived multi-view export coordination lock. Zero data is synced or transmitted externally. |
| **`unlimitedStorage`** | Required because captured conversations, message metadata, and optional cached RFC 822 originals are stored locally in browser `IndexedDB` (`inboxFoundry`) during multi-thousand-thread scans and large exports before the user writes them to disk. |

### Host Permissions

| Host Pattern | Dashboard Justification |
| :--- | :--- |
| **`https://mail.google.com/*`** | Required to: (1) query and verify the active Gmail tab in the current window, (2) inject the on-demand reader script into Gmail when the user starts a scan/preview, and (3) fetch attachment files and Gmail's "Download original" / "Show original" RFC 822 sources using the user's active authenticated Gmail session. |
| **`https://*.googleusercontent.com/*`** | Gmail serves direct attachment downloads from `*.googleusercontent.com` attachment hosts (via direct URLs or redirects from `mail.google.com`). Required so the side panel can `fetch()` user-selected attachment bytes directly into the local ZIP/folder/encrypted export instead of forcing hundreds of individual browser downloads. Every URL is validated against `isAllowedDownloadUrl`, and any `text/html` response on non-HTML attachments is rejected. |

### Remotely Hosted Code Justification
- **Does this extension use remote code?** **No.**
- All scripts are statically packaged inside the extension bundle (`"extension_pages": "script-src 'self'; object-src 'none'; base-uri 'none'"`), with zero external `<script>` tags, zero CDN assets, zero `eval()`, and zero `new Function()`.

---

## 3. Chrome Web Store Privacy Practices Tab Answers

- **Data Usage Disclosures (Select truthfully based on local browser processing):**
  - Check **Personal communications** *(emails, subjects, message bodies, attachments, and headers read from the user's open Gmail tab and stored locally in IndexedDB during export)*.
  - Check **Personally identifiable information** *(sender/recipient email addresses and display names read from Gmail and optionally saved in local search filters/presets)*.
  - Do **not** check Financial, Health, Authentication credentials, Web history, Location, or User activity (unless classifying search form terms—InboxFoundry never collects browsing history or passwords; encryption passphrases exist only transiently in memory during export/decryption).
- **Certifications (Check all three):**
  - [x] **I do not sell or transfer user data to third parties**, outside of the approved use cases. *(In fact, zero data is transmitted to the developer or any third party—100% stays in the user's local browser and saved files.)*
  - [x] **I do not use or transfer user data for purposes that are unrelated to my item's single purpose.**
  - [x] **I do not use or transfer user data to determine creditworthiness or for lending purposes.**
- **Privacy Policy URL:**
  `https://yourdomain.com/inboxfoundry-privacy/` *(replace with your live hosted HTTPS URL before submitting)*.

---

## 4. Dedicated Extension Privacy Policy Markdown (Publish at HTTPS URL)

> Copy [PRIVACY.md](PRIVACY.md) below (or publish it verbatim at `https://yourdomain.com/inboxfoundry-privacy/`).

```markdown
# InboxFoundry Privacy Policy

Last updated: December 6, 2026

InboxFoundry ("the Extension") runs 100% locally inside your Chrome browser. It operates with no external servers, no user accounts, no advertising, no analytics or telemetry, no AI/ML processing, and no remotely hosted code.

## Chrome Web Store Limited Use Compliance
InboxFoundry's use and transfer of information received from Google properties strictly adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements:
- **Single User-Facing Purpose:** Email and attachment data is accessed solely to let you search, preview, review, and export conversations from your active Gmail tab onto your own device.
- **Zero External Transmission or Sale:** InboxFoundry never transmits, sells, shares, or transfers your emails, contacts, search terms, or attachments to the developer or any third party.
- **No Secondary Uses:** Data is never used for advertising, profiling, creditworthiness/lending decisions, analytics, or AI/ML model training, and no human reads your data.

## Information Accessed
Only after you accept the in-panel prominent disclosure and initiate an action, InboxFoundry reads data displayed in your active `mail.google.com` tab: conversation subjects, sender/recipient addresses and display names, dates, message text/HTML, attachment file names/sizes, and Gmail attachment/original links. Until you interact with the side panel, no extension code runs inside Gmail.

## Gmail State Changes
InboxFoundry navigates conversations inside your Gmail tab like a user clicking them, which causes Gmail to mark opened unread conversations as read (an optional experimental setting attempts to fetch single-message originals directly without opening them). InboxFoundry never sends, deletes, archives, moves, or modifies labels on your email.

## Local Storage & Retention
- **Captured Batches (`IndexedDB`):** Stored locally in your browser so you can review, filter, resume interrupted scans, and export files.
- **Repeat-Export History (`IndexedDB`):** Stores Gmail thread and message IDs (no email content) so repeat exports can skip already-saved mail.
- **Search Form & Saved Searches (`chrome.storage.local` & `IndexedDB`):** Stores search fields and presets you enter, which may contain email addresses or keywords.
- **Saved Files:** Written strictly to your local Downloads folder (`InboxFoundry/`) or a local folder you select.

## Network Requests
InboxFoundry communicates solely with `https://mail.google.com/*` and `https://*.googleusercontent.com/*` over HTTPS using your existing browser session cookies to fetch attachments and original RFC 822 emails you export.

## Deletion & User Controls
Nothing is deleted automatically. At any time, you may delete a single batch, delete all batches, clear repeat-export history, or click **Reset all local data** inside **Batches, data and help** to wipe all batches, saved searches, repeat-export history, form fields, and consent state from browser storage. Uninstalling the extension removes all extension storage. Deleting browser data does not delete files you have already saved to disk.

## Contact
Project repository & issue tracker: https://github.com/yogakhatri/InboxFoundry-GmailExporter
```

---

## 5. Reviewer Testing Instructions (2-Minute CWS Walkthrough)

Include this exact step-by-step guide in the CWS **Testing Instructions** field:

```text
InboxFoundry requires no external account, API key, or login credentials beyond a standard Gmail web session.

1. Open Chrome and sign in to a test Gmail account containing at least 1–2 test emails (ideally one with a PDF/text attachment).
2. Click the InboxFoundry toolbar icon to open the Chrome Side Panel beside Gmail.
3. Prominent Disclosure & Consent:
   - Verify the "Before your first export" notice is shown and that "Find matching mail", "Save everything in this Gmail view", and "Test on open conversation" remain disabled until consent is accepted.
   - Click "I understand, continue".
4. Run a Quick Test Scan:
   - Under "Where to look", select "This page only" (or open a single email and choose "The conversation I have open"), optionally filter by "From" or "File type", and click "Find matching mail".
   - Observe live status counters (opened, matched, not matched, unreadable, files saved, file problems) updating without downloading files yet.
5. Review & Export:
   - When the scan completes, the panel opens "2 · Review and save".
   - Optionally search/filter or untick a conversation/file, then click "Save ZIP" (default).
   - Verify a single ZIP is saved to `Downloads/InboxFoundry/Batch 001 YYYY-MM-DD.zip` containing `emails.html`, `emails.csv`, `emails.json`, `emails.mbox`, `attachments.csv`, `originals/`, `attachments/`, `README.txt`, and `CHECKSUMS.sha256`.
6. Optional Read-Only Compatibility & Reset Check:
   - Expand "Batches, data and help" -> click "Run check" (outputs counts/fetch status only, no email content) and click "Reset all local data" to confirm complete cleanup of IndexedDB and `chrome.storage.local`.
```

---

## 6. Visual Assets & Packaging Checklist

- [x] Extension Icons (`16×16`, `32×32`, `48×48`, `128×128` PNG): [assets/](assets/) (`icon16.png`, `icon32.png`, `icon48.png`, `icon128.png`) validated by [scripts/validate.mjs](scripts/validate.mjs).
- [x] Store Screenshots (`1280×800`, 24-bit RGB PNG, **no alpha channel**):
  - [assets/store/screenshot-1-consent-and-search.png](assets/store/screenshot-1-consent-and-search.png)
  - [assets/store/screenshot-2-scan-progress.png](assets/store/screenshot-2-scan-progress.png)
  - [assets/store/screenshot-3-review-and-filter.png](assets/store/screenshot-3-review-and-filter.png)
  - [assets/store/screenshot-4-save-options-and-export.png](assets/store/screenshot-4-save-options-and-export.png)
- [x] Small Promo Tile (`440×280`, 24-bit RGB PNG, **no alpha channel**):
  - [assets/store/promo-tile-440x280.png](assets/store/promo-tile-440x280.png)
- [x] Clean Release `.zip` Bundler: `npm run package` -> outputs `dist/inboxfoundry-v0.1.0.zip` + `.sha256` from the explicit 28-file allowlist in [scripts/package.mjs](scripts/package.mjs) (excludes `.git`, `node_modules`, `tests`, `docs`, `scripts`, `assets/store`).
- [ ] **Developer Account Setup:** Register CWS Developer account ($5 fee, 2FA + identity verification), host Privacy Policy at live HTTPS URL, complete live Gmail manual checklist in [docs/TESTING.md](docs/TESTING.md), bump version if desired, re-run `npm run package`, and upload `dist/inboxfoundry-v*.zip`.
