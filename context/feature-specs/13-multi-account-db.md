# Feature: Database for Multiple Accounts

Read `AGENTS.md` before starting.

Change the local SQLite storage so it can hold more than one connected Gmail account side by side, while the current single-account API and UI keep working unchanged.

## Tasks

- Keep one `accounts` row per Gmail address (address stays unique).
- Store per account:
  - Gmail address
  - access token and optional refresh token (backend only)
  - Gmail history cursor (`historyId`)
  - the time the account was last authorized (`authorized_at`)
- Keep cached message summaries and cached mailbox pages keyed by account:
  - a cached message is identified by account and Gmail message ID
  - a cached mailbox page is identified by account and page cache key
  - the same Gmail message ID or page key under two accounts are separate rows

- Saving an account's credentials:
  - inserts the account if its address is new, without changing any other stored account
  - for an address that already exists, replaces its access token, keeps the stored refresh token when Google omits a new one, resets that account's history cursor, and clears only that account's cached pages and messages
  - marks that account as the most recently authorized account
  - never copies a refresh token from one account to another

- Define the **current account** as the account with the latest `authorized_at`; rows without a value (migrated rows) rank after timestamped rows, then by highest row ID.
- Every read without an explicit account uses the current account.
- Every write that belongs to a known Gmail address (mailbox page, sync page, sync cursor, confirmed labels, label create/delete invalidation) is applied only to that address's rows. A write for an address that is not stored fails with the existing "account changed" error and changes nothing.
- Cache invalidation after a label is created or deleted clears only that account's cached pages.

- Keep the existing single-account behavior for the OAuth callback and legacy token-file migration:
  - a successful callback still makes the granted account the only stored account (other accounts and their caches are removed), exactly as before. Adding a second account through OAuth is feature 14.
  - the legacy `oauth_tokens.json` migration stores the grant as one account.

- Migrate an existing `mail.db` on startup without data loss:
  - add the nullable `history_id` column if missing (existing behavior)
  - add the nullable `authorized_at` column if missing; existing rows keep NULL and remain the current account while they are the only account
  - existing account, token, cursor, message, and page rows are kept unchanged

- Keep tokens backend-only; do not log them or return them in any API response.
- Do not add API routes, response fields, or frontend changes.

## Out of Scope

- The OAuth flow for adding a second account (feature 14).
- Disconnecting an account (feature 15).
- An account switcher, account selection, or unified inbox.
- Gmail API calls that use a non-current account's credentials.

## Check when done

- Two accounts can be stored side by side, each with its own tokens and cursor.
- Re-authorizing one account does not change the other account's tokens, cursor, messages, or pages.
- The same message ID and page key cached under two accounts stay separate and are read back for the correct account.
- Confirmed label changes and invalidation affect only the named account.
- Reads without an account use the most recently authorized account.
- A database created with the feature 09/10 schema migrates and keeps its account, tokens, cursor, messages, and pages.
- The OAuth callback still leaves exactly one stored account.
- Backend tests pass; `npm run lint` and `npm run build` pass.
