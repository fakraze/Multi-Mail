import asyncio
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import sessionmaker

from app.api.accounts import list_accounts
from app.api.google_oauth import callback
from app.models.database import Account, Base
from app.services import persistence
from app.services.gmail_access import GmailProfile
from app.services.google_oauth import OAuthTokens


class ConnectAccountsTests(unittest.TestCase):
    def setUp(self) -> None:
        self.path = Path(__file__).resolve().parents[1] / "test-connect-accounts.sqlite"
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

    def connect(self, address: str, tokens: OAuthTokens) -> int:
        with patch("app.api.google_oauth.configuration", return_value=("id", "secret", "redirect")), \
             patch("app.api.google_oauth.exchange_code", return_value=tokens), \
             patch("app.api.google_oauth.profile_for_tokens", return_value=GmailProfile(address)), \
             patch("app.api.google_oauth.sync_mailbox") as sync, \
             patch("app.api.google_oauth.TOKEN_FILE"):
            response = asyncio.run(callback(code="code", state="expected", error=None, saved_state="expected"))
        sync.assert_called_once_with()
        return response.status_code

    def account_rows(self) -> dict[str, tuple[int, str, str | None]]:
        with persistence.SessionLocal() as session:
            return {row.email_address: (row.id, row.access_token, row.refresh_token)
                    for row in session.scalars(select(Account))}

    def test_second_callback_keeps_first_account_and_newest_is_current(self) -> None:
        self.assertEqual(self.connect("one@example.com", OAuthTokens("one-access", "one-refresh")), 303)
        self.assertEqual(self.connect("two@example.com", OAuthTokens("two-access", "two-refresh")), 303)
        self.assertEqual(self.account_rows()["one@example.com"][1:], ("one-access", "one-refresh"))
        self.assertEqual(persistence.stored_account(), ("two@example.com", OAuthTokens("two-access", "two-refresh")))
        self.assertEqual(persistence.stored_account_addresses(), ["two@example.com", "one@example.com"])

    def test_reauthorizing_existing_address_updates_row_in_place(self) -> None:
        self.connect("one@example.com", OAuthTokens("one-access", "one-refresh"))
        self.connect("two@example.com", OAuthTokens("two-access", None))
        original_id = self.account_rows()["one@example.com"][0]
        self.connect("one@example.com", OAuthTokens("one-new-access", None))
        rows = self.account_rows()
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows["one@example.com"], (original_id, "one-new-access", "one-refresh"))
        self.assertEqual(rows["two@example.com"][1:], ("two-access", None))
        self.assertEqual(persistence.stored_account()[0], "one@example.com")

    def test_accounts_route_returns_addresses_only_current_first(self) -> None:
        self.assertEqual(asyncio.run(list_accounts()).model_dump(), {"current": None, "accounts": []})
        persistence.store_account("one@example.com", OAuthTokens("private-one", "private-refresh"))
        persistence.store_account("two@example.com", OAuthTokens("private-two", None))
        result = asyncio.run(list_accounts())
        self.assertEqual(result.model_dump(), {"current": "two@example.com",
                                               "accounts": ["two@example.com", "one@example.com"]})
        self.assertNotIn("private", result.model_dump_json())

    def test_accounts_route_reports_storage_error_without_details(self) -> None:
        with patch("app.api.accounts.stored_account_addresses", side_effect=SQLAlchemyError("private-detail")):
            with self.assertRaises(HTTPException) as raised:
                asyncio.run(list_accounts())
        self.assertEqual(raised.exception.status_code, 500)
        self.assertEqual(raised.exception.detail, "Could not read connected accounts.")


if __name__ == "__main__":
    unittest.main()
