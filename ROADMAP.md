# Roadmap

Goal: the most trustworthy way to save a specific subset of your Gmail, with no account or setup. Free and open source. Not a backup tool, a mail client, or a document-analysis tool.

## Before 1.0

1. **Confirm on live Gmail.** Run the compatibility check and the [manual checklist](docs/TESTING.md) with synthetic mail, in English and at least one other language (including Reading Pane, nested labels, Conversation View off, and direct original capture). Fix what it finds.
2. **Validate unread-safe direct capture on live Gmail.** `lib/rfc822-parser.js` and the experimental "Keep single emails unread when possible" option already fetch single-message `originals/` directly; verify it across live Gmail accounts before considering making it default.
3. **Publish** on the Chrome Web Store and Edge Add-ons once 1 is done.

## Later, if people ask

- Translated interface (`_locales/`).
- More export formats, such as Markdown.

Ideas and reports are welcome as GitHub issues.
