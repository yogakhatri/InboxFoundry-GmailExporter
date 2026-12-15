# Privacy

Last updated: December 6, 2026

InboxFoundry works entirely in your browser. It has no server, account, analytics, advertising, or telemetry, uses zero AI/ML services, and contains no remote code.

## Chrome Web Store Limited Use Compliance

InboxFoundry's use and transfer of information received from Google properties strictly adheres to Chrome Web Store User Data Policy, including Limited Use requirements:

- **Single user-facing purpose:** Email and attachment data is accessed solely to search, preview, and export the Gmail conversations you explicitly select onto your own computer.
- **No external transmission or sale:** InboxFoundry never transmits, sells, shares, or transfers Gmail content, addresses, or metadata to the developer or any third party.
- **No secondary uses:** Data is never used for advertising, profiling, analytics, creditworthiness, or training AI/ML models, and no human reads your data.

## What it reads

Only after you accept the in-panel notice and start a scan or preview, it reads what Gmail shows in the active tab: subjects, senders, recipients, dates, message text and HTML, attachment names and sizes, and attachment/original-message links. The optional read-only **Run check** button under **Batches, data and help** can run independently for troubleshooting and reports only structural counts and fetch status, never mail content. Until you interact with the side panel, no InboxFoundry code runs in Gmail.

## What it changes in Gmail

It opens conversations the way you would, so **Gmail marks them as read**. It records how many were unread when opened and shows you. It doesn't send, delete, archive, or label anything.

## Where data goes

- Captured mail is stored locally in this browser's extension storage (IndexedDB) so you can review, resume, and save it.
- Files you save go directly to your computer (`Downloads/InboxFoundry` or a folder you choose).
- A repeat-export history (`ledger`, holding Gmail thread and message IDs but no message bodies) is kept locally so repeat exports can skip already-saved mail. Clear it with **Forget what was already saved**.
- Your current search form (`chrome.storage.local`) and saved searches (`IndexedDB`) stay locally in the browser and may contain addresses or terms you typed.

The extension sends mail data nowhere. Attachment and original-email requests go only to Gmail (`mail.google.com` and Google's attachment servers `*.googleusercontent.com`), using your existing Gmail session. Chrome may apply its own services, such as download safety checks, according to your browser settings.

## Keeping and deleting

Nothing is deleted automatically. Captured mail stays until you delete a batch (**Delete this batch from the browser**), delete all batches (**Delete all batches**), wipe everything (**Reset all local data**, which deletes all batches, saved searches, repeat-export history, form fields, and first-run consent), remove the extension, or clear its browser storage. Deleting browser data doesn't touch files already saved to disk.

## Encryption and hiding addresses

- **Encrypt** writes passphrase-protected files (AES-256-GCM, PBKDF2 with 600,000 iterations) and no plain export copy. With one ZIP, attachments are encrypted too. A file that had to be saved separately isn't. The passphrase is never stored, and captured mail stays readable in the browser until you delete the batch.
- **Hide email addresses** replaces addresses in saved records, including bodies and HTML, on a best-effort basis. Names written out in text aren't detected. Check before sharing.

## Permissions

| Permission                          | Why                                                                                                            |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `https://mail.google.com/*`         | Read the Gmail page you search, only in the tab you use                                                        |
| `https://*.googleusercontent.com/*` | Gmail serves attachment files from this Google address. Used only to fetch the files you selected into the ZIP |
| `scripting`                         | Load the reading code into Gmail only when you start something                                                 |
| `downloads`                         | Save the ZIP and any separate files, and track their progress                                                  |
| `storage`, `unlimitedStorage`       | Keep settings and captured mail locally, however large the batch                                               |
| `sidePanel`                         | Show the interface beside Gmail                                                                                |

## Your responsibility

Exported mail can contain personal or confidential information, including other people's. You are responsible for having the right to export it and for storing and sharing it safely.

This statement covers the unmodified source in this repository. Review changes before installing a fork.
