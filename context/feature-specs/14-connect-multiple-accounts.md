# Feature: Connect Multiple Accounts

Read `AGENTS.md` before starting.

Let the user connect a second (third, ...) Gmail account through the existing login page and OAuth flow, keeping every account already stored. Builds on the multi-account storage from feature 13.

## Tasks

- OAuth callback:
  - a successful callback saves the granted account without removing any other stored account, its tokens, cursor, cached messages, or cached pages
  - the newly connected account becomes the current account (latest `authorized_at`, as defined in feature 13), so the connected page opens on its mail
  - re-authorizing an address that is already stored updates that same account row in place: new access token, stored refresh token kept when Google omits one, cursor reset, only its own cache cleared; it also becomes current
  - first sync after the callback still syncs the current (newly connected) account's Inbox page 1
  - error handling, state checks, cookies, logs, and the `?gmail=connected` redirect are unchanged
  - the Google authorization request is unchanged (no new `prompt` parameter)
- Remove the now unused "replace other accounts" option from account storage. Legacy `oauth_tokens.json` migration still stores its grant as one account without removing others.
- Add `GET /api/accounts`, read-only:
  - response `{"current": string | null, "accounts": string[]}` — Gmail addresses only, never tokens, cursors, or timestamps
  - `accounts` lists every stored address, current account first, then by most recent authorization
  - `current` is the current account's address, or `null` (with an empty list) when no account is stored
  - storage failure returns `500` with `{"detail": "Could not read connected accounts."}`
- Connected page account controls (left sidebar, under the existing account area):
  - list every connected address returned by `GET /api/accounts`; always include the displayed mailbox's account even if the list has not loaded
  - mark the account whose mail is displayed as current with a muted `Current` tag; it keeps the existing include checkbox and Disconnect placeholder
  - other accounts appear as plain address rows (full address on hover) without include checkbox or Disconnect, because switching and disconnect are later features
  - once a mailbox is displayed, add an `Add another account` entry (Lucide `Plus` icon, 16px) after the list; it opens the existing login page, whose Back button returns to the connected page and whose Continue with Google starts the existing OAuth flow
  - reload the list when the displayed account changes; if loading the list fails, keep showing the displayed account only and do not show an error
- Keep tokens backend-only and follow `context/ui-context.md`. Do not modify `components/ui/*`.

## Decisions

- Resolves feature-13 Open Question 1: connecting an account keeps all other accounts, and the newest authorized account becomes current.
- "Current" in the UI means the account whose mail is displayed (`mailbox.account`); it equals the backend current account at load time.

## Out of Scope

- Switching the current account from the UI (account selection feature).
- Disconnecting an account (feature 15); the Disconnect button stays a placeholder notice.
- Unified inbox and multi-account search.
- Gmail calls with a non-current account's credentials.
- Changes to the sample page or login page.

## Check when done

- A second successful callback keeps the first account and its tokens.
- The most recently connected account is current and is the account the connected page loads.
- Re-authorizing a stored address updates its row in place and does not add a row.
- `GET /api/accounts` returns addresses only, current first; no token values appear in the response.
- The connected sidebar lists all connected accounts, marks the current one, and `Add another account` opens the login page.
- Backend tests pass; `npm run lint` and `npm run build` pass.
