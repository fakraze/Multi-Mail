# Feature: Unified Inbox and Multi-Account Search Paging

Read `AGENTS.md` before starting.

Let the user page through the mail of all active accounts as one list, newest first. Covers feature 17 (Inbox, Starred, Important, and user labels) and feature 18 (search), which use the same mechanism. Builds on features 08 and 16.

## Tasks

- Previous, page number, and Next work the same way for one or more accounts, in every folder, label, and search.
- A page has at most 50 messages, newest first across the accounts in view. Walking Next shows every message exactly once, however unevenly mail is spread.
- Messages with the same time keep one fixed order: by account, then by Gmail ID.
- With one account in view, a page is exactly one Gmail page, as before.
- Where a page starts (`frontend/src/lib/mergedPages.ts`):
  - for each account: a Gmail page token and the last message of that Gmail page that was already shown
  - a message, not a count, marks the place, so mail that arrives or leaves on an earlier page cannot make the next page skip or repeat a message
  - visited pages keep their start for Previous; the start of the next page is worked out again each time a page loads
- Loading a page takes messages one by one from the account with the newest one. An account's next Gmail page is read only when its current one is used up.
- If an account fails:
  - the other accounts' mail is shown and the error names the account that failed
  - Next is disabled until that account loads or is switched off, and a short text beside the page controls names it; a later page could otherwise lead past its mail
  - refreshing a page keeps the rows that account already had
  - if no account loads, the page on screen stays and can be tried again
- An account whose Gmail pages never end (a repeated page token, or 20 pages in a row without new mail) counts as failed.
- Page 1 is shown again after a search, a folder change, or any change of the accounts in view. Refresh, clicking the current folder, and the one-minute sync keep the page.
- Refresh and the one-minute sync:
  - sync every account in view, then read all Gmail pages of the current page again, because a sync can expire the cached ones
  - if only the sync fails, cached mail is still shown and paged, with the error
- The "Showing the newest 50 messages" note is removed.

## Not in this feature

- Thread or conversation view.
- Backend changes: each request still reads one Gmail page of one account.

## Open questions

None.

## Check when done

- Several accounts with uneven mail can be walked to the last page and back, with each message shown once.
- Search and a label that several accounts share can be paged the same way.
- Refresh and the one-minute sync on page 2 keep the page and its rows.
- Starring on page 2, opening a message and going back, and bulk selection work as before.
- A failing account never causes mail to be skipped, and paging continues after it recovers.
- One account behaves as before.
- Backend tests, frontend tests, `npm run lint`, and `npm run build` pass.
