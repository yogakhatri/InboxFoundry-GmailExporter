# Changelog

This project follows [Semantic Versioning](https://semver.org/). Earlier private versions (2.x to 4.x) were never publicly released, so numbering restarts here.

## 0.1.0 - Unreleased

First public pre-release: a focused rebuild around Search, Review, Save.

### Fixed

- Scans no longer stop after one conversation, or end with "0 of 0 conversations". Gmail's always-visible Compose button and Drafts link were mistaken for an open draft, so every conversation looked like it failed to open. A compose window is now recognised only by its subject field and is closed using its own button.
- Expanding a long conversation only presses controls inside the conversation, never the sidebar, the list's Older button, or a chat window, and waits longer for long conversations to load.
- Drafts are skipped and counted, not reported as unreadable. A conversation with a draft reply is still read.
- "Skip unsubscribe messages" is now off by default, so nothing is left out unless you ask.

- New users can now start: the consent notice, filters, and all controls are reachable, and the search form really drives the search.
- The Gmail tab no longer freezes at the end of a page of results.
- Links inside emails are never clicked or treated as attachments.
- One unreadable conversation no longer blocks a job forever. It's skipped, reported, and retried on resume.
- Silent data loss: translated Gmail no longer ends after one page, threads with the same sender, subject, and date stay separate, safety limits no longer report completion, older batches are never deleted automatically, repeat exports remember every earlier save, and real documents named like "signature page.jpg" are kept.
- Dates are read in many languages, with fallbacks, and unknown dates are flagged rather than replaced or used to drop mail.
- Non-Latin text is preserved in every format.
- EML/MBOX now have unique Message-IDs, threading headers, display names, and HTML bodies.
- Error messages stay on screen until dismissed. Dark mode is readable.
- "Hide email addresses" now also covers bodies, HTML, saved filters, and source links.
- Encryption no longer leaves a plain copy behind, and uses 600,000 PBKDF2 iterations with tamper-evident chunks.
- Rules can no longer freeze the page: wildcards run in linear time, and commas no longer break quoted phrases.

### Changed

- **Save everything in this Gmail view**: one button saves every conversation, message, and attachment in All Mail, Sent, a label, or any other list. Search defaults to emails and attachments together.
- **Original emails**: the ZIP now includes `originals/`, every message exactly as Gmail stores it, with all headers and attachments inside. Any message whose original can't be fetched is rebuilt from the page instead.
- Safety limits default to 100,000 conversations, so large mailboxes aren't cut off at 1,000.
- Gmail's "[Message clipped]" is flagged per conversation.
- The compatibility check also tests fetching an original email (`originalFetch`).

- One ZIP by default holds the emails in every format and the selected attachments, with links from the readable page to each file. A file that can't be added is saved separately and listed.
- Review was rebuilt so nothing is missed: everything starts ticked, with search, filters, sorting, bulk ticks, a not-selected view, Shift-click ranges, Undo, full keyboard control, a live Save bar, and a full-tab view.
- Nothing downloads until after review, where each conversation and file can be unticked.
- Reading state changes are disclosed before first use and counted afterwards.
- The Gmail script is injected only on demand, and the side panel is the only interface.
- Exports stream from storage, so large batches work, and they're saved next to their attachments.
- Each message is stored once instead of up to five times.
- Limits are user-set safety stops that can be raised and resumed.
- Added "Check Gmail compatibility" and content-free diagnostics.

### Removed

- The local file inspector: OCR, PDF and Office parsing, PII detection, redaction, and document classification, with their vendored libraries (about 8.8 MB). The export never used them.
- All Free/Pro leftovers and commercial planning documents.
- Regular-expression rules, because JavaScript can't time them out and even simple patterns can hang on hostile email text. Wildcards and Gmail's search operators cover normal use.
- The popup, starter workflows, custom PDF writers, NDJSON, plain text, Markdown, split JSON, and legacy migration code.
