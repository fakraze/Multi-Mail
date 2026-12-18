"""Per-account credential storage and mailbox page read cache.

Several Gmail accounts can be stored side by side. Reads without an explicit address use the
current account: the one authorized most recently.
"""

import json
from datetime import datetime, timezone
from threading import Lock

from sqlalchemy import delete, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.models.database import Account, CachedMessage, CachedPage, SessionLocal, initialize_database
from app.services.google_oauth import OAuthStorageError, OAuthTokens

ACCOUNT_CHANGED = "The connected Gmail account changed. Refresh the page."

# Counts page invalidations per account, so a page read from Gmail before one is not cached after it.
cache_revisions: dict[str, int] = {}
cache_lock = Lock()


def current_account(session: Session) -> Account | None:
    return session.scalar(select(Account).order_by(Account.authorized_at.desc().nulls_last(),
                                                   Account.id.desc()).limit(1))


def find_account(session: Session, address: str | None) -> Account | None:
    if address is None:
        return current_account(session)
    return session.scalar(select(Account).where(Account.email_address == address))


def required_account(session: Session, address: str) -> Account:
    account = find_account(session, address)
    if account is None:
        raise OAuthStorageError(ACCOUNT_CHANGED)
    return account


def clear_account_cache(session: Session, account_id: int) -> None:
    session.execute(delete(CachedPage).where(CachedPage.account_id == account_id))
    session.execute(delete(CachedMessage).where(CachedMessage.account_id == account_id))


def store_account(address: str, tokens: OAuthTokens) -> None:
    """Save one account's grant and make it current; other stored accounts are kept."""
    if not address or not tokens.access_token:
        raise OAuthStorageError("Could not save Google OAuth tokens.")
    try:
        initialize_database()
        with SessionLocal.begin() as session:
            account = find_account(session, address)
            if account is None:
                account = Account(email_address=address)
                session.add(account)
            else:
                clear_account_cache(session, account.id)
            account.access_token = tokens.access_token
            account.refresh_token = tokens.refresh_token or account.refresh_token
            account.history_id = None
            account.authorized_at = datetime.now(timezone.utc).isoformat()
    except (OSError, SQLAlchemyError) as exc:
        raise OAuthStorageError("Could not save Google OAuth tokens.") from exc


def stored_account(address: str | None = None) -> tuple[str, OAuthTokens] | None:
    initialize_database()
    with SessionLocal() as session:
        account = find_account(session, address)
        if account is None:
            return None
        return account.email_address, OAuthTokens(account.access_token, account.refresh_token)


def remove_account(address: str) -> OAuthTokens | None:
    """Delete one account with its tokens, cursor, messages, and pages in one transaction.

    Returns the removed tokens so the grant can be revoked, or None when the address is not stored.
    Other accounts are untouched.
    """
    initialize_database()
    with SessionLocal.begin() as session:
        account = session.scalar(select(Account).where(Account.email_address == address))
        if account is None:
            return None
        tokens = OAuthTokens(account.access_token, account.refresh_token)
        clear_account_cache(session, account.id)
        session.delete(account)
        return tokens


def stored_account_addresses() -> list[str]:
    """Stored Gmail addresses, current account first."""
    initialize_database()
    with SessionLocal() as session:
        return list(session.scalars(select(Account.email_address).order_by(
            Account.authorized_at.desc().nulls_last(), Account.id.desc())))


def cache_key(label: str | None, query: str | None, token: str | None) -> str:
    return json.dumps([label, query, token], separators=(",", ":"))


def cached_mailbox(label: str | None, query: str | None, token: str | None,
                   address: str | None = None) -> dict[str, object] | None:
    initialize_database()
    with SessionLocal() as session:
        account = find_account(session, address)
        if account is None:
            return None
        page = session.get(CachedPage, (account.id, cache_key(label, query, token)))
        if page is None:
            return None
        messages = []
        for message_id in json.loads(page.message_ids_json):
            row = session.get(CachedMessage, (account.id, message_id))
            if row is None:
                return None
            messages.append({"id": row.gmail_id, "thread_id": row.thread_id, "account": account.email_address,
                             "sender": row.sender, "subject": row.subject, "snippet": row.snippet,
                             "received_at": row.received_at, "starred": row.starred,
                             "label_ids": json.loads(row.label_ids_json)})
        return {"account": account.email_address, "labels": json.loads(page.labels_json),
                "messages": messages, "next_page_token": page.next_page_token}


def save_messages(session: Session, account: Account, messages: list[dict[str, object]]) -> None:
    for item in messages:
        row = session.get(CachedMessage, (account.id, item["id"]))
        if row is None:
            row = CachedMessage(account_id=account.id, gmail_id=item["id"])
            session.add(row)
        row.thread_id = item["thread_id"]
        row.sender = item["sender"]
        row.subject = item["subject"]
        row.snippet = item["snippet"]
        row.received_at = item["received_at"]
        row.starred = item["starred"]
        row.label_ids_json = json.dumps(item["label_ids"])


def save_page(session: Session, account: Account, label: str | None, query: str | None, token: str | None,
              result: dict[str, object]) -> None:
    key = cache_key(label, query, token)
    page = session.get(CachedPage, (account.id, key))
    if page is None:
        page = CachedPage(account_id=account.id, cache_key=key)
        session.add(page)
    page.message_ids_json = json.dumps([item["id"] for item in result["messages"]])
    page.labels_json = json.dumps(result["labels"])
    page.next_page_token = result["next_page_token"]


def cache_revision(address: str | None = None) -> int:
    """Take this before reading Gmail and pass it when storing the page that was read."""
    if address is None:
        stored = stored_account()
        if stored is None:
            return 0
        address = stored[0]
    with cache_lock:
        return cache_revisions.get(address, 0)


def expire_pages(session: Session, account: Account) -> None:
    """Delete an account's cached pages. The caller holds cache_lock until its transaction ends."""
    cache_revisions[account.email_address] = cache_revisions.get(account.email_address, 0) + 1
    session.execute(delete(CachedPage).where(CachedPage.account_id == account.id))


def is_outdated(account: Account, revision: int | None) -> bool:
    return revision is not None and revision != cache_revisions.get(account.email_address, 0)


def store_mailbox(label: str | None, query: str | None, token: str | None,
                  result: dict[str, object], revision: int | None = None) -> None:
    """Cache a Gmail page under the account named in the result, unless its pages expired since revision."""
    initialize_database()
    with cache_lock, SessionLocal.begin() as session:
        account = required_account(session, result["account"])
        if is_outdated(account, revision):
            return
        save_messages(session, account, result["messages"])
        save_page(session, account, label, query, token, result)


def sync_state(address: str | None = None) -> tuple[str, str | None, list[tuple[str | None, str | None, str | None]]]:
    initialize_database()
    with SessionLocal() as session:
        account = find_account(session, address)
        if account is None:
            if address is not None:
                raise OAuthStorageError(ACCOUNT_CHANGED)
            raise OAuthStorageError("No local OAuth grant found. Connect Gmail first.")
        pages = session.scalars(select(CachedPage).where(CachedPage.account_id == account.id)).all()
        return account.email_address, account.history_id, [tuple(json.loads(page.cache_key)) for page in pages]


def store_sync_cursor(address: str, history_id: str) -> None:
    initialize_database()
    with SessionLocal.begin() as session:
        required_account(session, address).history_id = history_id


def store_synced_mailbox(label: str | None, query: str | None, token: str | None,
                         result: dict[str, object], history_id: str, revision: int | None = None) -> None:
    """Replace one account's cached pages with a synced page and advance its cursor atomically.

    When its pages expired since revision, nothing is stored and the next read fetches Gmail again.
    """
    initialize_database()
    with cache_lock, SessionLocal.begin() as session:
        account = required_account(session, result["account"])
        if is_outdated(account, revision):
            return
        session.execute(delete(CachedPage).where(CachedPage.account_id == account.id))
        save_messages(session, account, result["messages"])
        save_page(session, account, label, query, token, result)
        account.history_id = history_id


def invalidate_mailbox_cache(address: str | None = None) -> None:
    """Expire cached pages for one account, or for the current account when none is named."""
    initialize_database()
    with cache_lock, SessionLocal.begin() as session:
        account = find_account(session, address)
        if account is not None:
            expire_pages(session, account)


def store_confirmed_message_labels(address: str, message_id: str, labels: set[str]) -> None:
    """Save Gmail-confirmed labels and expire that account's page membership atomically."""
    initialize_database()
    with cache_lock, SessionLocal.begin() as session:
        account = required_account(session, address)
        row = session.get(CachedMessage, (account.id, message_id))
        if row is not None:
            row.label_ids_json = json.dumps(sorted(labels))
            row.starred = "STARRED" in labels
        expire_pages(session, account)
