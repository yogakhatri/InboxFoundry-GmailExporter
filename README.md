# InboxFoundry

![InboxFoundry icon](assets/icon128.png)

Find exactly the Gmail conversations and attachments you need and save them to your computer. No account, no server, no setup.

> Independent open-source software, not affiliated with or endorsed by Google. Gmail is a trademark of Google LLC.
>
> **Status: 0.1.0 pre-release.** It's tested thoroughly against a Gmail-shaped test page, but not yet confirmed against live Gmail. Please run [the compatibility check](#check-gmail-compatibility) and report what you see.

## What it does

**Want all of it?** Open the Gmail view you want (for example **All Mail**, which holds everything you sent and received except Spam and Trash), then press **Save everything in this Gmail view**. Every conversation on every page is opened, every message in it is read (long conversations are fully expanded), and every attachment is listed. Then press **Save ZIP**.

Or narrow it down:

1. **Search.** Choose attachments, emails, or both. Fill in sender, dates, words, or file type, and InboxFoundry runs that search in your open Gmail tab.
2. **Review.** It opens each result and lists the conversations and files it found. Nothing downloads yet. Everything starts ticked, so you only untick what you don't want.
3. **Save.** Press **Save ZIP** to get everything in one file:

```text
Downloads/InboxFoundry/Batch 001 2026-08-29.zip
├── emails.html       read and search; links open each attachment; print to save as PDF
├── emails.csv        a spreadsheet, one row per message
├── emails.json       the most complete record, for scripts and analysis
├── emails.mbox       for mail programs (rebuilt from the page; see the limits below)
├── attachments.csv   every file found and what happened to it
├── attachments/00001 - Invoice for August/Message-001/invoice.pdf
├── originals/00001 - Invoice for August/message-001.eml   each email exactly as Gmail stores it
├── README.txt
└── CHECKSUMS.sha256
```

`originals/` holds every message exactly as Gmail stores it, using Gmail's own "Download original": all headers (To, Cc, Reply-To, Message-ID), the full text even when Gmail clips a long message, inline images, and every attachment inside the file. Any `.eml` opens in Outlook, Apple Mail, or Thunderbird, and any programming language can read it. If Gmail won't hand over an original, that message is rebuilt from the page instead and its file name says `(rebuilt from page)`, so no message is ever left out.

ZIP opens natively on Windows, macOS, and Linux, and keeps the folders. Text is compressed. A batch over 2 GB becomes numbered parts. If a file can't be fetched for the ZIP, it's saved separately and listed, rather than lost. **Save options** lets you choose formats, stream directly to a chosen folder (using the File System Access API on supported browsers), add one EML per email, save separate files instead, or encrypt the ZIP with a passphrase, attachments included.

### Choosing what to save

The review lists are built so nothing slips by:

- Search by subject, sender, or message text, then **Tick** or **Untick all shown**.
- Filter to files only, unread, may be incomplete, PDFs, and more. Sort by date, sender, subject, name, or size.
- **Show N not selected** lists exactly what you've left out.
- Shift-click ticks a range, and **Undo** reverses the last change.
- The Save bar always says exactly how many conversations and files will be saved.
- **Open in a full tab** gives you more room.
- Keyboard: ↑ and ↓ move, Home and End jump, Space ticks, Shift+Space ticks a range, Ctrl or Cmd+A ticks everything shown.

**Is this the right tool?** InboxFoundry saves a search, a label, or a whole view such as All Mail, organised by conversation and ready to read, sort, or process. For a scheduled backup of a very large mailbox (tens of thousands of conversations), [Google Takeout](https://takeout.google.com) or [Got Your Back](https://github.com/GAM-team/got-your-back) are faster, because they don't open each conversation.

## Install from source

Requires Chrome, Edge, Brave, or another Chromium browser, version 116 or newer.

1. Download or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.
4. Open Gmail and click the InboxFoundry toolbar icon to open the side panel.

## Good to know

- **Opening a conversation marks it as read.** InboxFoundry reads mail by opening it in the page, so this can't be avoided. It tells you how many were unread, and marks them in the review list. Narrow your search to open fewer conversations.
- **Keep the side panel open while saving.** The ZIP is assembled there.
- **Keep the Gmail tab open.** It's safest to leave the tab visible. A background tab keeps working but may be slower.
- **Stop is safe.** Stop finishes the current conversation. Everything captured is kept, can be saved, and can be resumed. Reloading Gmail, closing the tab, and restarting the browser don't lose completed work either.
- **It never hides a gap.** If a conversation can't be read, a limit is reached, or the last page can't be confirmed, the batch is marked **partial** on screen and in every export, with the reason.
- **Repeat exports.** Turn on "Skip mail already saved" to export only what's new from the same search. Conversations with new replies are picked up again.
- **Your data.** Captured mail stays in this browser until you delete the batch. Nothing is deleted automatically. See [PRIVACY.md](PRIVACY.md).

## Check Gmail compatibility

Gmail changes its page without notice, and this extension depends on it. Under **Batches, data and help**, press **Run check** once on a Gmail list and once with a conversation open. It's read-only and reports only counts, never mail content, so you can safely paste the result into an issue.

## Known limits

- Fetching attachments and original emails for the ZIP has only been tested on the test page, not live Gmail. The compatibility check tests both and reports `attachmentFetch` and `originalFetch`.
- Drafts that were never sent are skipped: a draft opens a compose window, not a conversation. A conversation with a draft reply is still saved.
- Reading thousands of conversations takes time, about 2 to 4 seconds each. Stop and Resume are safe, so a large mailbox can be done in several sittings.
- Reads the Gmail web page. A Gmail redesign can break it until the selectors in [`lib/gmail-adapter.js`](lib/gmail-adapter.js) are updated.
- `emails.mbox` and the optional `eml/` folder are rebuilt from the page, not Google's original messages (use `originals/` for those). They have no original transport headers, To and Cc are merged, and attachments stay in the ZIP's `attachments` folder rather than inside each message.
- Checksums detect accidental corruption. They aren't proof of authenticity, and these exports aren't forensic evidence.
- Google Drive links and files Gmail offers no download for are listed but not downloaded. Images embedded inside a message body aren't saved as files.
- Encryption covers the saved ZIP, including its attachments. Files saved separately aren't encrypted, and captured mail stays readable in the browser until you delete the batch.
- The interface is in English. It's built to work with Gmail in other languages, but hasn't yet been confirmed on live Gmail in any language.

## Troubleshooting

- **"Open Gmail in this window":** make the Gmail tab active in the same window as the panel.
- **Files fail with a click-related message:** allow multiple downloads for `mail.google.com`, or check `chrome://downloads`.
- **"Ask where to save each file" is on in Chrome:** a few files may show a save dialog. Turning that setting off avoids it.
- **Something looks wrong:** run the compatibility check, press **Copy diagnostics**, and open an issue. Neither contains mail content. Never post real email.

## Development

```bash
npm install
npm test
npm run lint
npm run test:e2e
npm run package
```

There's no build step. `npm run test:e2e` needs Chromium and OpenSSL, because branded Chrome 137+ can't load unpacked extensions from the command line. See [docs/TESTING.md](docs/TESTING.md), [docs/EXPORT_FORMAT.md](docs/EXPORT_FORMAT.md), [ROADMAP.md](ROADMAP.md), and [CONTRIBUTING.md](CONTRIBUTING.md).

Much of this code was written with AI assistance and is checked by the automated tests described above. Independent human review is welcome, especially of anything that handles mail.

## License

MIT. See [LICENSE](LICENSE). Report vulnerabilities through [SECURITY.md](SECURITY.md).
