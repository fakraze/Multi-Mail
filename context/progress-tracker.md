# Progress Tracker

Update this file after every meaningful implementation change.

## Current Phase

- 17 Unified Inbox and 18 Multi-Account Search completed; ready for thread mail.

## Current Goal

- Thread mail: connect a message to the earlier messages of its conversation. It has no spec yet.

## Completed

**01-design-system:** Built the Gmail-inspired light theme, design tokens, shadcn/ui components, and Lucide icons; frontend lint and build passed.

**02-main-page:** Built the sample mailbox with navigation, account controls, selection, and mail actions; Gmail-dependent controls initially showed placeholders. The Multi Mail title is a keyboard-accessible button that returns both sample and connected views to Inbox, clearing an active search or opened message as applicable. Frontend lint and build passed.

**03-login-page:** Added the Google connection page with Continue with Google and Back navigation to the originating mail view; frontend lint and build passed.

**04-google-oauth:** Added local Google OAuth start and callback routes with state validation, safe errors, and backend-only token handling. The live consent flow succeeded; backend tests, frontend lint, and build passed.

**04b-local-token-storage:** Saved the latest OAuth grant atomically in ignored `backend/oauth_tokens.json`, with controlled storage errors and no frontend token exposure. Live authorization and backend tests passed.

**05-gmail-access-read:** Added a backend-only Gmail profile check using the latest grant, in-memory token refresh, and controlled errors. Live account verification and backend tests passed.

**05b-live-inbox:** Connected the OAuth return page to the latest account's 20 newest INBOX messages and plain-text message reading while direct home visits keep the sample page. Preserved the compact mail layout, fixed scrolling and row alignment, and cleaned sender names; live checks, backend tests, frontend lint, and build passed.

**06-gmail-modify:** Added a backend-only command to star, unstar, add, or remove an allowed label on one Gmail message and verify the resulting state by reading it again. Live checks and backend tests passed; tokens and mail data stayed off the frontend and out of the database.

**06b-gmail-modify-ui:** Connected Starred, Important, and user-label filters and edits to Gmail on the live page. Added user-label creation and confirmed deletion from the sidebar, with account and INBOX checks and read-back after changes. The final UI excludes Categories and Purchases; the label picker offers only Important and user labels and shows `No labels applied.` when neither is present. A later fix made Important visible immediately and ensured fresh and cached mailbox responses include its metadata, even when Gmail omits it from the label list. Star and unstar use `PATCH /api/messages/{message_id}/labels` with `label_id=STARRED` and `present=true` or `false`. Live API checks, 39 backend tests, frontend lint, and build passed.

**07-gmail-search:** Added single-account Gmail search through the existing backend mailbox API. The connected page displays up to 20 matching messages, supports Gmail query syntax, and highlights visible search terms in yellow in sender, subject, and preview. Search remains read-only and does not persist results. A live query, 35 backend tests, three highlight tests, frontend lint, and production build passed.

**08-mail-pagination:** The mailbox API loads at most 50 Gmail messages per page and returns Gmail's next-page token. The connected page shows previous/current/next controls, remembers tokens for visited pages, and resets to page 1 after search, folder, or refresh changes. Message rows and actions remain available. While mail reloads, Important, user labels, and account controls remain visible. All 37 backend tests, frontend lint, and production build passed.

**09-database:** Added ignored SQLite storage through SQLAlchemy for one connected Gmail account, backend-only OAuth credentials, message summaries, and mailbox pages. Requested pages are read from SQLite when present and fetched from Gmail and cached when absent. Confirmed Gmail label and star actions invalidate cached pages; there is no automatic sync. A legacy token file is migrated on first access. Persistence across a new database connection and cache hit/miss behavior are covered by tests. All 38 backend tests and the frontend production build passed.

**10-background-sync:** Added a SQLite Gmail history cursor, first-connection Inbox sync, and a sync endpoint that uses paginated Gmail history to refresh only requested mailbox pages when needed. Manual refresh and the one-minute timer keep existing mail visible; the toolbar shows loading feedback for manual refresh. Folder, search, pagination, and cached-page reloads also retain the prior rows until the next view succeeds. All 46 backend tests, frontend lint, and production build passed.

**11-background-modify:** Added optimistic star, unstar, add-label, and remove-label actions. Controls stay interactive and fully opaque while changes run in the background. Consecutive changes to one message appear immediately and reach Gmail in click order; different messages can update concurrently. On failure the UI reconciles with Gmail or restores the last confirmed state, then reapplies queued changes. The backend stores Gmail-confirmed labels and star state in the cached message row while invalidating pages in one transaction; failed Gmail requests leave SQLite unchanged. All 49 backend tests, frontend lint, and production build passed. Pushed to `origin/main` in commit `3ae1ff6`.

**12-multi-modify:** Added current-page bulk controls for explicit star, unstar, add-label, and remove-label actions. Every selected message changes on screen immediately; the Gmail-confirmed requests run in the background through the existing per-message queues, with controls still interactive. Each successful request updates its cached summary. The selection and selected rows remain visible after the action, including when a row no longer matches the current filter. Search results outside INBOX disable bulk modifications in keeping with the existing API restriction. Frontend lint and production build passed after the background update; all 49 backend tests passed for the unchanged modification route. Live Gmail verification passed on 2026-12-17 with three selected Inbox messages: bulk star, add-label, remove-label, unstar, and overlapping unstar/star/unstar changes all reached Gmail, other messages on the page were unchanged, SQLite matched Gmail, and the original state was restored. Bulk failure handling was checked on 2026-12-18 in a browser with simulated modification responses for four messages across two accounts: one rejected request, all requests and re-reads offline, a lost reply after Gmail applied the change, and a retry queued during a failure. Final stars, the error text, and the kept selection were correct; a real Gmail rejection was not exercised.

**Current-folder sidebar refresh:** Clicking the currently active Inbox, Starred, Important, or user label now runs the same manual Gmail sync as toolbar Refresh, while keeping the current mail list visible during loading. Frontend lint and production build passed.

**Bulk toolbar status position:** Bulk status text now sits in a fixed-width slot to the left of the selected count, so the Star and Label buttons stay in place while changes run or when the selection includes mail outside INBOX. The running text is shortened to `Updating…`. Button positions were measured in the browser at four widths with simulated modification responses; frontend lint, three highlight tests, and production build passed.

**13-multi-account-db:** SQLite now stores several Gmail accounts side by side, each with its own tokens, history cursor, cached messages, and cached pages. Reads without an account use the most recently authorized (current) account, so the single-account API and UI are unchanged. Page, sync, cursor, label, and invalidation writes affect only the named account. Re-authorizing one account clears only its own cache and cursor and keeps its refresh token. An `authorized_at` column is added on startup without losing existing data. The OAuth callback still replaces other accounts until feature 14. All 53 backend tests, frontend lint, and production build passed. Live Gmail verification was not run.

**14-connect-multiple-accounts:** A successful OAuth callback now keeps every previously stored account and makes the newly connected account current; re-authorizing a stored address updates that row in place. Added read-only `GET /api/accounts` (addresses only, current first). The connected sidebar lists all connected accounts, marks the displayed one `Current`, and adds an `Add another account` entry that reuses the login page and OAuth flow. All 57 backend tests, frontend lint, and production build passed. Live Gmail/OAuth verification was not run.

**15-disconnect-account:** Added `DELETE /api/accounts/{address}`, which removes one account's tokens, cursor, cached messages, and cached pages in one transaction, then revokes its Google grant on a best-effort basis (a failed revoke still disconnects locally and is reported). Removing the current account makes the next most recently authorized account current; removing the last one returns the frontend to the sample page. Every account row in the connected sidebar now has Disconnect with a confirmation dialog; the account list and mail view refresh afterwards. All 64 backend tests, frontend lint, and production build passed. Checked live on 2026-12-18 with one of two connected accounts: its row, tokens, and cached mail were removed, Google confirmed the revoke and then rejected the old refresh and access tokens, the other account kept its cache and still synced, and reconnecting through OAuth restored both accounts. A failed revoke and disconnecting the last account were not run live.

**OAuth account chooser:** The Google authorization request now sends `prompt=select_account`, so connecting an account always offers the account chooser instead of reusing the signed-in Google session. All 64 backend tests passed. The live Google page was not checked.

**16-account-selection:** Every connected account has an include checkbox and any number can be active together; all are active on page load. Mail from the active accounts is merged into one list of the newest 50 messages, newest first; one active account keeps its pages. Inbox, Starred, Important, search, refresh, and the one-minute sync cover every active account, and one account's failure does not hide the others. Mailbox, sync, and message reads accept an `account`, and modifications now use that account's grant. User labels are listed per account. All 70 backend tests, seven frontend tests, lint, and production build passed. Checked live with two connected accounts: merging, toggling, paging, label views, search, opening messages, and starring then unstarring one message in each account, with Gmail confirmed and restored. A failing account was simulated in the browser. Creating and deleting labels was checked live on 2026-12-18: the same label name was created in both accounts and deleted from each separately, a duplicate was refused, and Gmail confirmed each step with all other labels unchanged. Disconnecting was checked live the same day (see feature 15).

**19-format-handling:** Opened messages show their HTML in a sandboxed frame through `MessageBody`; messages without HTML still show as text. `GET /api/messages/{message_id}` returns `html` and `inline_images` beside `body`. Images embedded in the email (`cid:`) show directly. Remote images are blocked until the user presses `Load images` for the open message. All 89 backend tests, seven frontend tests, lint, and production build passed. Checked in headless Chromium with 14 live messages from both accounts: all rendered, every remote image request was blocked before `Load images`, images loaded after it, and the next message was blocked again. Hand-written hostile HTML was checked separately. Four live campus announcements showed all their embedded images (two each) without a remote request; opening one took about four seconds. Other browsers were not checked. Open questions are in `context/feature-specs/19-format-handling.md`.

**Lost-reply outcome:** When a star or label request fails but the follow-up Gmail read shows the requested state, the change now counts as successful and shows no error, for single and bulk actions. Real failures and failed re-reads still show an error. Checked in headless Chromium with simulated responses; frontend lint, seven frontend tests, and production build passed. Automated regression tests were added later (see Component tests).

**16b/19b-selection-labels-scrolling:** Resolved four open questions. The account selection survives a page reload (browser `localStorage`). Labels with the same name in several accounts are shown, opened, bulk-applied, and deleted as one. An opened email has one scrollbar because its frame is as tall as the email; this needs `allow-same-origin`, with scripts still blocked. Disconnect reports success when the account was removed but the remaining list cannot be read. All 90 backend tests, ten frontend tests, lint, and production build passed. Checked in headless Chromium with simulated accounts and mail, including hostile HTML and a partly failed label deletion. On 2026-12-18 merged labels were checked live with test labels in two accounts: one row for both, a deletion limited to the active accounts, one deletion removing both, and a retry after one simulated failure. The remaining parts were not checked specifically with live Gmail, and other browsers were not checked.

**Outdated label lists:** A sync or page load that read Gmail before a label was created or deleted could finish afterwards and restore the old label list, in the page and in the SQLite page cache. A new label then vanished from the sidebar, and deleting a merged label could leave it in the hidden account. The page now reapplies its own label changes to older lists, and the backend does not cache a page read before that account's pages were expired. All 91 backend tests, 11 frontend tests, lint, and production build passed. The failing overlap was reproduced live before the fix and passed after it, with test labels in two accounts that were removed afterwards. Labels created directly in Gmail still appear only after a page is fetched again.

**17-unified-inbox and 18-multi-account-search:** Previous, page number, and Next now work for any number of active accounts in Inbox, Starred, Important, user labels, and search, with 50 messages per page, newest first. Walking the pages shows every message once, also when mail is starred, arrives, or leaves in between. If an account fails, the others stay visible and Next is disabled until it loads or is switched off. Retrying a page that failed to load now works; before, it left the list loading forever. The backend is unchanged. All 91 backend tests, 22 frontend tests, lint, and production build passed. Checked in headless Chromium with simulated accounts and mail: 11 scenarios covering three uneven accounts walked to the last page and back, search, a shared label, Refresh and the one-minute sync on later pages, starring, bulk actions, failure and recovery, switching accounts, and one account. On 2026-12-19 checked live, read-only, with two accounts: four Inbox pages, three search pages, and two Important pages each matched the accounts' own Gmail pages with no message missing, repeated, or out of order, and Refresh on page 2 kept the page.

**Component tests:** Added `npm run test:component` (Vitest, Testing Library, jsdom), which drives the connected page as a user would against an in-memory backend that replaces `fetch`. Ten tests cover failed star requests, a partly failed bulk star, label changes during a slow refresh, a partly failed merged-label deletion, the remembered account selection, and disconnecting one of two accounts. Each test was seen to fail with the matching page logic removed. Lint, production build, 11 frontend tests, and the ten component tests passed; the production files are unchanged.

**Closing checks (2026-12-19):** With simulated accounts, the 11 paging scenarios passed in Firefox as well as Chromium. In both browsers, disconnecting the last account returned to the sample page and stayed there after a reload, a failed Google revoke showed its notice first, and HTML mail kept its full height, showed embedded images, blocked remote images until `Load images`, and ran no script. Three accounts at once were checked only with simulated accounts; connecting a third real account and Safari were not checked.

## In Progress

- None.

## Next Up

- thread mail(connect mail to previous mail and change user to all user in the mail)

## Known Bugs

- If a sync of another folder, search, or page is still running, pressing Refresh only waits for that sync and does not refresh the mail now shown. Pressing it again afterwards works. Present since feature 10.

## Open Questions

- ~~13: Should connecting a new account keep the others, and which account becomes current?~~ Resolved in feature 14: all other accounts are kept and the newly authorized account becomes current.
- ~~13: Once account selection exists, should the current account instead be user-chosen and persisted?~~ Resolved in feature 16: the active accounts decide what is shown; "current" remains the backend default when a request names no account.
- ~~13: Gmail calls still use the current account's grant only.~~ Resolved in feature 16: each request uses the grant of the account it names.
- ~~14: Should the Google authorization request force the account chooser?~~ Resolved: the start route sends `prompt=select_account`.
- ~~14: Non-current accounts are listed without the include checkbox or Disconnect placeholder. Account selection and feature 15 should decide their controls.~~ Resolved in feature 15 for Disconnect: every row has it. The include checkbox on non-current rows remains for account selection.
- ~~14: If `GET /api/accounts` fails, should a list failure be reported to the user?~~ Resolved in feature 16: the page shows the error.

- ~~15: Should Disconnect force a sync of the accounts still shown?~~ Resolved by the user: no; the one-minute sync or Refresh updates them.
- ~~16: Should the account selection be remembered after a page reload?~~ Resolved by the user: yes.
- ~~16: Should labels with the same name in several accounts be shown as one?~~ Resolved by the user: yes.
- ~~15: Should Disconnect return success when the account was removed but the list cannot be read?~~ Resolved by the user: yes.
- ~~19: Should inline `cid:` images be shown?~~ Resolved by the user: they are shown; other attachments stay out of scope.
- ~~19: Should the message frame grow to the full height of the email?~~ Resolved by the user: yes, accepting `allow-same-origin`.

## Architecture Decisions

- Frontend UI primitives live under `frontend/src/components/ui/` and use token-backed Tailwind classes with `frontend/src/lib/utils.ts` for class merging.
- The local OAuth route contract, backend-only Gmail profile check, live single-account inbox, search, pagination and modification APIs, and backend-only Gmail modification command are documented in `architecture.md`. Feature 09 replaces latest-grant file storage with an SQLite account record and a backend-only mailbox-page cache.

## Session Notes

- The root README documents the current version's local setup, frontend/backend data flow, HTTP API, SQLite tables, cache and sync behavior, and verification commands. The backend README describes first sync and history-based refresh.
- The React app starts on the original sample mail page. Connect Gmail opens the login page, whose Back button returns to the originating sample or live mail view; Continue with Google navigates to the local FastAPI OAuth start route. On authorization success, the callback redirects home with `gmail=connected` and the frontend loads the connected accounts' real Gmail inboxes. Direct visits to `/` stay on the sample page even when a database grant exists. The connected page filters INBOX mail by Starred or sidebar labels, supports star and displayed label changes in rows and opened messages, can create or delete Gmail user labels, searches the active accounts, and paginates up to 50 messages at a time across the active accounts. Requested pages are cached in SQLite and remain unchanged until invalidated by a Gmail action or later synchronization work. While mail reloads, the sidebar retains Important, user labels, and account controls. The Multi Mail title returns the current mail view to Inbox. SQLite can store several accounts (feature 13); `Add another account` connects more through OAuth and the newest becomes current (feature 14). Disconnect removes an account locally and revokes it at Google best-effort (feature 15); any set of connected accounts can be shown together (feature 16). Direct Uvicorn runs use `--no-access-log` so callback authorization codes are not written to request logs.
