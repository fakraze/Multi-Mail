import asyncio
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.error import URLError

from fastapi import HTTPException
from sqlalchemy import create_engine, func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import sessionmaker

from app.api.accounts import disconnect
from app.models.database import Account, Base, CachedMessage, CachedPage
from app.services import google_oauth, persistence
from app.services.google_oauth import OAuthTokens

MESSAGE = {"id": "same-id", "thread_id": "thread", "sender": "Alice", "subject": "Hello", "snippet": "Hi",
           "received_at": "2026-01-01T00:00:00+00:00", "starred": False, "label_ids": ["INBOX"]}


class DisconnectAccountTests(unittest.TestCase):
    def setUp(self) -> None:
        self.path = Path(__file__).resolve().parents[1] / "test-disconnect-account.sqlite"
        self.engine = create_engine(f"sqlite:///{self.path}")
        self.patches = [
            patch.object(persistence, "SessionLocal", sessionmaker(bind=self.engine)),
            patch.object(persistence, "initialize_database", lambda: Base.metadata.create_all(self.engine)),
        ]
        for item in self.patches:
            item.start()
        Base.metadata.create_all(self.engine)

    def tearDown(self) -> None:
        for item in self.patches:
            item.stop()
        self.engine.dispose()
        self.path.unlink(missing_ok=True)

    def connect(self, address: str, tokens: OAuthTokens) -> None:
        persistence.store_account(address, tokens)
        persistence.store_synced_mailbox(None, None, None, {
            "account": address, "labels": [], "messages": [{**MESSAGE, "account": address}],
            "next_page_token": None}, f"history-{address}")

    def counts(self) -> tuple[int, int, int]:
        with persistence.SessionLocal() as session:
            return tuple(session.scalar(select(func.count()).select_from(table))
                         for table in (Account, CachedMessage, CachedPage))

    def disconnect(self, address: str, revoked: bool = True) -> tuple[dict[str, object], MagicMock]:
        with patch("app.services.accounts.revoke_token", return_value=revoked) as revoke:
            result = asyncio.run(disconnect(address))
        return result.model_dump(), revoke

    def test_disconnecting_non_current_account_keeps_current_account_and_cache(self) -> None:
        self.connect("one@example.com", OAuthTokens("one-access", "one-refresh"))
        self.connect("two@example.com", OAuthTokens("two-access", "two-refresh"))
        result, revoke = self.disconnect("one@example.com")
        self.assertEqual(result, {"current": "two@example.com", "accounts": ["two@example.com"],
                                  "disconnected": "one@example.com", "revoked": True})
        revoke.assert_called_once_with("one-refresh")
        self.assertEqual(self.counts(), (1, 1, 1))
        self.assertEqual(persistence.stored_account(), ("two@example.com", OAuthTokens("two-access", "two-refresh")))
        self.assertEqual(persistence.sync_state()[1], "history-two@example.com")
        self.assertEqual(persistence.cached_mailbox(None, None, None)["messages"][0]["account"], "two@example.com")
        self.assertNotIn("access", str(result))

    def test_disconnecting_current_account_makes_next_most_recent_current(self) -> None:
        self.connect("one@example.com", OAuthTokens("one-access", None))
        self.connect("two@example.com", OAuthTokens("two-access", None))
        self.connect("three@example.com", OAuthTokens("three-access", None))
        result, revoke = self.disconnect("three@example.com")
        revoke.assert_called_once_with("three-access")
        self.assertEqual(result["current"], "two@example.com")
        self.assertEqual(result["accounts"], ["two@example.com", "one@example.com"])
        self.assertEqual(persistence.stored_account()[0], "two@example.com")
        self.assertEqual(self.counts(), (2, 2, 2))

    def test_disconnecting_last_account_leaves_no_accounts(self) -> None:
        self.connect("one@example.com", OAuthTokens("one-access", "one-refresh"))
        result, _ = self.disconnect("one@example.com")
        self.assertEqual(result["current"], None)
        self.assertEqual(result["accounts"], [])
        self.assertEqual(self.counts(), (0, 0, 0))
        self.assertIsNone(persistence.stored_account())

    def test_unknown_address_returns_not_found_and_changes_nothing(self) -> None:
        self.connect("one@example.com", OAuthTokens("one-access", "one-refresh"))
        with patch("app.services.accounts.revoke_token") as revoke, self.assertRaises(HTTPException) as raised:
            asyncio.run(disconnect("missing@example.com"))
        self.assertEqual(raised.exception.status_code, 404)
        self.assertEqual(raised.exception.detail, "This Gmail account is not connected.")
        revoke.assert_not_called()
        self.assertEqual(self.counts(), (1, 1, 1))

    def test_failed_revoke_still_removes_local_data(self) -> None:
        self.connect("one@example.com", OAuthTokens("one-access", "one-refresh"))
        self.connect("two@example.com", OAuthTokens("two-access", "two-refresh"))
        with patch("app.services.google_oauth.urlopen", side_effect=URLError("offline")) as urlopen:
            result = asyncio.run(disconnect("two@example.com")).model_dump()
        urlopen.assert_called_once()
        request = urlopen.call_args.args[0]
        self.assertEqual(request.full_url, google_oauth.REVOKE_URL)
        self.assertEqual(request.data, b"token=two-refresh")
        self.assertFalse(result["revoked"])
        self.assertEqual(result["accounts"], ["one@example.com"])
        self.assertEqual(self.counts(), (1, 1, 1))

    def test_storage_failure_returns_controlled_error_without_revoke(self) -> None:
        with patch("app.services.accounts.remove_account", side_effect=SQLAlchemyError("private-detail")), \
             patch("app.services.accounts.revoke_token") as revoke, self.assertRaises(HTTPException) as raised:
            asyncio.run(disconnect("one@example.com"))
        self.assertEqual(raised.exception.status_code, 500)
        self.assertEqual(raised.exception.detail, "Could not disconnect the Gmail account.")
        revoke.assert_not_called()

    def test_unreadable_account_list_after_removal_is_still_a_success(self) -> None:
        self.connect("one@example.com", OAuthTokens("one-access", "one-refresh"))
        self.connect("two@example.com", OAuthTokens("two-access", "two-refresh"))
        with patch("app.api.accounts.stored_account_addresses", side_effect=SQLAlchemyError("private-detail")):
            result, revoke = self.disconnect("one@example.com")
        self.assertEqual(result, {"disconnected": "one@example.com", "revoked": True,
                                  "current": None, "accounts": None})
        revoke.assert_called_once_with("one-refresh")
        self.assertEqual(self.counts(), (1, 1, 1))

    def test_revoke_token_reports_google_confirmation(self) -> None:
        response = MagicMock(status=200)
        response.__enter__.return_value = response
        with patch("app.services.google_oauth.urlopen", return_value=response):
            self.assertTrue(google_oauth.revoke_token("token"))


if __name__ == "__main__":
    unittest.main()
