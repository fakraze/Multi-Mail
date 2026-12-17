# Feature: Disconnect Account

Read `AGENTS.md` before starting.

Let the user disconnect any connected Gmail account from the connected sidebar. Disconnecting removes that account's local credentials and cached data and asks Google to revoke the grant. Builds on multi-account storage (feature 13) and connecting several accounts (feature 14).

## Tasks

- Backend storage:
  - add a function that removes one stored account by Gmail address: its access and refresh token, history cursor, cached messages, and cached pages are deleted in a single SQLite transaction
  - other accounts, their tokens, cursors, messages, and pages are untouched
  - it returns the removed account's tokens (backend only) so the grant can be revoked; an address that is not stored changes nothing and is reported as not found
- Google revoke (best effort):
  - after the local data is committed, the backend posts the removed refresh token (or the access token when there is no refresh token) to Google's OAuth revoke endpoint `https://oauth2.googleapis.com/revoke`
  - local removal never depends on the revoke: a failed, rejected, or timed-out revoke still leaves the account disconnected locally and is reported as `revoked: false`
  - if the local removal fails, no revoke is attempted and nothing changes
  - tokens and Google error bodies are never logged or returned; only whether the revoke succeeded is logged
- Add `DELETE /api/accounts/{address}` (address URL-encoded):
  - success `200 {"disconnected": string, "revoked": boolean, "current": string | null, "accounts": string[]}`; `current` and `accounts` follow the `GET /api/accounts` rules after the removal
  - unknown address: `404 {"detail": "This Gmail account is not connected."}`
  - storage failure: `500 {"detail": "Could not disconnect the Gmail account."}`
  - responses never contain tokens, cursors, or timestamps
- Current account after disconnect:
  - the current-account rule from feature 13 is unchanged; when the current account is removed, the remaining account with the latest `authorized_at` becomes current
  - removing a non-current account does not change the current account
- Last account:
  - when no account remains, `current` is `null` and `accounts` is empty
  - the frontend leaves the connected page for the sample page (the existing Connect Gmail entry point) and removes `?gmail=connected` from the address bar so a reload also opens the sample page
- Connected page account controls:
  - every account row, current and non-current, has a `Disconnect` link button (`aria-label` `Disconnect <address>`); the placeholder notice is removed
  - clicking it opens a confirmation dialog, in the style of the label-delete confirmation: title `Disconnect <address>?`, a description that local access and cached mail are removed from this computer and Google access is revoked while Gmail messages and labels are unchanged, and `Cancel` / `Disconnect` buttons; the dialog cannot be dismissed while the request runs and shows request errors inside it
  - after success the sidebar account list is replaced from the response
  - if the displayed account changed (the displayed account was removed), the connected page returns to Inbox page 1 of the new current account: active search, opened message, selection, and include-checkbox state are reset, and the mailbox reloads through the existing `GET /api/mailbox` (cached page when present, otherwise Gmail); the one-minute sync continues for the new current account
  - removing a non-current account leaves the displayed mail as it is
  - when `revoked` is false, a notice says the account was disconnected from MultiMail but Google access could not be revoked, and that access can be removed from the Google Account's third-party connections; when this was the last account, the page moves to the sample page after the notice is closed
- Keep tokens backend-only and follow `context/ui-context.md`. Do not modify `components/ui/*`.

## Decisions

- Revoke at Google on a best-effort basis (conservative: a disconnected account should not keep a valid grant when it can be avoided, but local disconnect must not be blocked by the network).
- Revoke after the local commit, so a storage failure never leaves a revoked but still stored account.
- Resolves the feature-14 question about controls on non-current rows: they get Disconnect too, since disconnecting needs no Gmail call with that account's credentials. They still have no include checkbox; that belongs to account selection.
- No new sync is triggered by a disconnect; the next current account's mail loads like any other page load.

## Out of Scope

- Account selection or switching the current account from the UI.
- Unified inbox and multi-account search.
- Gmail calls with a non-current account's credentials.
- Changes to the sample page, login page, or OAuth start/callback.

## Check when done

- Disconnecting a non-current account leaves the current account, its tokens, cursor, messages, and pages intact.
- Disconnecting the current account makes the next most recently authorized account current.
- Disconnecting the last account leaves no accounts and the frontend returns to the sample page.
- An unknown address returns `404` with a controlled message and changes nothing.
- A failed Google revoke still removes the local data and reports `revoked: false`.
- Every account row has Disconnect with a confirmation step; the account list and mail view refresh afterwards.
- Backend tests pass; `npm run lint` and `npm run build` pass.
