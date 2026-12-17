# Feature: Account Selection

Read `AGENTS.md` before starting.

Let the user choose which connected Gmail accounts are active. Any number of accounts can be active at once, and only mail from active accounts is displayed, searched, and changed. Builds on features 13 to 15.

## Tasks

- Backend: let a request name the account it is for.
  - `GET /api/mailbox`, `POST /api/mailbox/sync`, and `GET /api/messages/{message_id}` accept an optional `account` query value (a Gmail address)
  - the named account's own grant, history cursor, and cache are used; without `account` the current account is used as before
  - star, label, create-label, and delete-label requests already carry `account`; they use that account's grant instead of the current account's
  - an address that is not connected returns `409` with the existing "account changed" message and calls Gmail for no other account
- Account controls in the left sidebar:
  - every connected account has an include checkbox and Disconnect; the `Current` tag is removed because several accounts can be shown
  - all accounts start active when the connected page opens, so a newly connected account is shown without an extra step
  - several accounts can be active together; changing one never changes another
  - with no active account, the list says `Select an account to show its mail.` and search is disabled
- Mail list:
  - with one active account: unchanged, including previous/next pages
  - with several active accounts: the newest 50 messages across them in one list, newest first, each row showing its account
  - the previous/next controls are hidden while several accounts are shown, and a short note explains how to reach older mail
  - hiding an account removes its rows at once and clears its messages from the current selection; an opened message of that account is closed
- Inbox, Starred, Important, Refresh, the one-minute sync, and search run for every active account.
- If one account fails, mail from the others is still shown, and the error names the account that failed.
- Labels belong to one account:
  - the sidebar lists the user labels of every active account and shows the account name when several are active
  - opening a user label shows only that label's account
  - creating a label asks for the account when several are active; deleting a label affects only its own account
  - the label dialog of a message lists only the labels of that message's account
  - bulk label actions offer user labels only when all selected messages belong to one account; otherwise only Important
- Gmail message IDs are unique only within one account, so selection, pending changes, and list rows are tracked by account and message ID together.
- After Disconnect, the account and its mail leave the page. If no active account is left, the new current account becomes active.

## Not in this feature

- Paging through the merged list (unified inbox, feature 17).
- Merging labels with the same name from different accounts.
- Remembering the selection after a page reload.
- Saving the selection in SQLite or sending it to the backend.

## Open questions

- Should the selection be remembered after a page reload? (Conservative: not stored; all accounts are active again.)
- Should labels with the same name in several accounts be shown as one? (Conservative: listed separately with the account name.)

## Check when done

- Two connected accounts can be active together and appear in one list, newest first.
- Each account can be switched off and on without affecting the other.
- Only active accounts are displayed, searched, and synced.
- Opening, starring, and labelling a message uses the account it belongs to, for both accounts.
- One active account behaves as before, including pages.
- One failing account does not hide the other account's mail.
- Backend tests, frontend tests, `npm run lint`, and `npm run build` pass.
