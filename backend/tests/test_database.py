import json
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine, inspect, select
from sqlalchemy.orm import sessionmaker

from app.models.database import Account, Base, CachedMessage, CachedPage, migrate_schema
from app.services.cached_mailbox import mailbox
from app.services.google_oauth import OAuthTokens
from app.services import persistence


class DatabaseTests(unittest.TestCase):
    def setUp(self) -> None:
        self.path = Path(__file__).resolve().parents[1] / "test-database.sqlite"
        self.engine = create_engine(f"sqlite:///{self.path}")
        self.session_patch = patch.object(persistence, "SessionLocal", sessionmaker(bind=self.engine))
        self.init_patch = patch.object(persistence, "initialize_database", lambda: Base.metadata.create_all(self.engine))
        self.session_patch.start()
        self.init_patch.start()
        Base.metadata.create_all(self.engine)

    def tearDown(self) -> None:
        self.session_patch.stop()
        self.init_patch.stop()
        self.engine.dispose()
        self.path.unlink(missing_ok=True)

    def test_account_tokens_and_message_survive_new_connection(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("private-access", "private-refresh"))
        result = self.mailbox_result()
        persistence.store_mailbox(None, None, None, result)
        self.engine.dispose()
        self.engine = create_engine(f"sqlite:///{self.path}")
        persistence.SessionLocal = sessionmaker(bind=self.engine)
        self.assertEqual(persistence.stored_account(),
                         ("one@example.com", OAuthTokens("private-access", "private-refresh")))
        self.assertEqual(persistence.cached_mailbox(None, None, None)["messages"][0]["id"], "message-1")
        with persistence.SessionLocal() as session:
            row = session.scalar(select(CachedMessage))
            self.assertEqual(row.thread_id, "thread-1")
            self.assertEqual(session.scalar(select(Account)).email_address, "one@example.com")

    def test_cache_miss_fetches_gmail_once_and_new_account_keeps_other_cache(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("private-access", None))
        with patch("app.services.cached_mailbox.load_local_tokens", return_value=OAuthTokens("private-access", None)):
            with patch("app.services.cached_mailbox.gmail_mailbox", return_value=self.mailbox_result()) as gmail:
                first = mailbox()
                second = mailbox()
                self.assertEqual(first["messages"], second["messages"])
                gmail.assert_called_once_with(None, None, None, None)
                mailbox("STARRED")
                self.assertEqual(gmail.call_count, 2)
        persistence.store_account("two@example.com", OAuthTokens("other-access", None))
        self.assertEqual(persistence.stored_account_addresses(), ["two@example.com", "one@example.com"])
        self.assertIsNone(persistence.cached_mailbox(None, None, None))
        self.assertEqual(persistence.stored_account()[1].refresh_token, None)
        self.assertIsNotNone(persistence.cached_mailbox(None, None, None, "one@example.com"))

    def test_same_account_reauthorization_keeps_existing_refresh_token(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("old-access", "private-refresh"))
        persistence.store_account("one@example.com", OAuthTokens("new-access", None))
        self.assertEqual(persistence.stored_account(),
                         ("one@example.com", OAuthTokens("new-access", "private-refresh")))

    def test_older_cached_page_without_important_is_repaired_without_gmail(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("private-access", None))
        persistence.store_mailbox(None, None, None, self.mailbox_result())
        with patch("app.services.cached_mailbox.load_local_tokens", return_value=OAuthTokens("private-access", None)):
            with patch("app.services.cached_mailbox.gmail_mailbox") as gmail:
                result = mailbox()
        self.assertEqual(result["labels"], [{"id": "IMPORTANT", "name": "Important", "kind": "system",
                                              "modifiable": True, "deletable": False}])
        gmail.assert_not_called()

    def test_confirmed_labels_update_cached_row_and_invalidate_pages(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("private-access", None))
        persistence.store_mailbox(None, None, None, self.mailbox_result())
        persistence.store_confirmed_message_labels("one@example.com", "message-1", {"INBOX", "Label_1"})
        with persistence.SessionLocal() as session:
            row = session.scalar(select(CachedMessage))
            self.assertFalse(row.starred)
            self.assertEqual(set(json.loads(row.label_ids_json)), {"INBOX", "Label_1"})
            self.assertEqual(session.scalars(select(CachedPage)).all(), [])

    def test_rejected_account_leaves_cached_message_and_page_unchanged(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("private-access", None))
        persistence.store_mailbox(None, None, None, self.mailbox_result())
        with self.assertRaisesRegex(Exception, "account changed"):
            persistence.store_confirmed_message_labels("other@example.com", "message-1", {"INBOX"})
        self.assertTrue(persistence.cached_mailbox(None, None, None)["messages"][0]["starred"])

    def test_two_accounts_are_stored_side_by_side_and_latest_is_current(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("one-access", "one-refresh"))
        persistence.store_account("two@example.com", OAuthTokens("two-access", None))
        self.assertEqual(persistence.stored_account_addresses(), ["two@example.com", "one@example.com"])
        self.assertEqual(persistence.stored_account(), ("two@example.com", OAuthTokens("two-access", None)))
        self.assertEqual(persistence.stored_account("one@example.com"),
                         ("one@example.com", OAuthTokens("one-access", "one-refresh")))
        persistence.store_account("one@example.com", OAuthTokens("one-new-access", None))
        self.assertEqual(persistence.stored_account(),
                         ("one@example.com", OAuthTokens("one-new-access", "one-refresh")))
        self.assertEqual(persistence.stored_account("two@example.com")[1], OAuthTokens("two-access", None))

    def test_account_caches_and_cursors_are_isolated(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("one-access", None))
        persistence.store_account("two@example.com", OAuthTokens("two-access", None))
        persistence.store_synced_mailbox(None, None, None, self.mailbox_result("one@example.com", "Mine"), "10")
        persistence.store_synced_mailbox(None, None, None, self.mailbox_result("two@example.com", "Theirs"), "20")
        persistence.store_mailbox("STARRED", None, None, self.mailbox_result("two@example.com", "Theirs"))

        one = persistence.cached_mailbox(None, None, None, "one@example.com")
        two = persistence.cached_mailbox(None, None, None)
        self.assertEqual((one["account"], one["messages"][0]["subject"]), ("one@example.com", "Mine"))
        self.assertEqual((two["account"], two["messages"][0]["subject"]), ("two@example.com", "Theirs"))
        self.assertEqual(persistence.sync_state("one@example.com"), ("one@example.com", "10", [(None, None, None)]))
        self.assertEqual(persistence.sync_state()[1], "20")

        persistence.store_sync_cursor("one@example.com", "11")
        persistence.store_confirmed_message_labels("one@example.com", "message-1", {"INBOX"})
        self.assertEqual(persistence.sync_state("two@example.com")[1], "20")
        self.assertIsNone(persistence.cached_mailbox(None, None, None, "one@example.com"))
        self.assertTrue(persistence.cached_mailbox(None, None, None, "two@example.com")["messages"][0]["starred"])

        persistence.invalidate_mailbox_cache("two@example.com")
        self.assertIsNone(persistence.cached_mailbox("STARRED", None, None, "two@example.com"))
        persistence.store_mailbox(None, None, None, self.mailbox_result("one@example.com", "Mine"))
        persistence.store_account("two@example.com", OAuthTokens("two-access", None))
        self.assertEqual(persistence.sync_state("one@example.com")[1], "11")
        self.assertIsNotNone(persistence.cached_mailbox(None, None, None, "one@example.com"))
        self.assertIsNone(persistence.sync_state("two@example.com")[1])
        with persistence.SessionLocal() as session:
            self.assertEqual(len(session.scalars(select(CachedMessage)).all()), 1)

    def test_page_read_before_an_invalidation_is_not_cached_after_it(self) -> None:
        for address in ("one@example.com", "two@example.com"):
            persistence.store_account(address, OAuthTokens("access", None))
        changes = {
            "label list change": lambda: persistence.invalidate_mailbox_cache("one@example.com"),
            "message change": lambda: persistence.store_confirmed_message_labels("one@example.com", "message-1", {"INBOX"}),
        }
        for name, change in changes.items():
            with self.subTest(name):
                def read_then_change(*_args):
                    change()
                    return self.mailbox_result("one@example.com", "Old")

                with patch("app.services.cached_mailbox.load_local_tokens"), \
                     patch("app.services.cached_mailbox.gmail_mailbox", side_effect=read_then_change):
                    mailbox(account="one@example.com")
                self.assertIsNone(persistence.cached_mailbox(None, None, None, "one@example.com"))

                revision = persistence.cache_revision("one@example.com")
                other = persistence.cache_revision("two@example.com")
                change()
                persistence.store_synced_mailbox(None, None, None, self.mailbox_result("one@example.com"), "9", revision)
                self.assertEqual(persistence.sync_state("one@example.com")[1:], (None, []))
                persistence.store_mailbox(None, None, None, self.mailbox_result("two@example.com"), other)
                self.assertIsNotNone(persistence.cached_mailbox(None, None, None, "two@example.com"))

        persistence.store_mailbox(None, None, None, self.mailbox_result("one@example.com"),
                                  persistence.cache_revision("one@example.com"))
        self.assertIsNotNone(persistence.cached_mailbox(None, None, None, "one@example.com"))

    def test_write_for_unknown_account_changes_nothing(self) -> None:
        persistence.store_account("one@example.com", OAuthTokens("one-access", None))
        with self.assertRaisesRegex(Exception, "account changed"):
            persistence.store_mailbox(None, None, None, self.mailbox_result("two@example.com"))
        with self.assertRaisesRegex(Exception, "account changed"):
            persistence.store_sync_cursor("two@example.com", "1")
        with persistence.SessionLocal() as session:
            self.assertEqual(session.scalars(select(CachedPage)).all(), [])
            self.assertIsNone(session.scalar(select(Account)).history_id)

    def test_feature_09_schema_migrates_without_data_loss(self) -> None:
        self.engine.dispose()
        self.path.unlink(missing_ok=True)
        self.engine = create_engine(f"sqlite:///{self.path}")
        with self.engine.begin() as connection:
            for statement in (
                "CREATE TABLE accounts (id INTEGER NOT NULL PRIMARY KEY, email_address VARCHAR NOT NULL UNIQUE, "
                "access_token TEXT NOT NULL, refresh_token TEXT)",
                "CREATE TABLE cached_messages (account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE, "
                "gmail_id VARCHAR NOT NULL, thread_id VARCHAR NOT NULL, sender TEXT NOT NULL, subject TEXT NOT NULL, "
                "snippet TEXT NOT NULL, received_at VARCHAR NOT NULL, starred BOOLEAN NOT NULL, "
                "label_ids_json TEXT NOT NULL, PRIMARY KEY (account_id, gmail_id))",
                "CREATE TABLE cached_pages (account_id INTEGER NOT NULL REFERENCES accounts (id) ON DELETE CASCADE, "
                "cache_key TEXT NOT NULL, message_ids_json TEXT NOT NULL, labels_json TEXT NOT NULL, "
                "next_page_token TEXT, PRIMARY KEY (account_id, cache_key))",
                "INSERT INTO accounts VALUES (7, 'old@example.com', 'old-access', 'old-refresh')",
                "INSERT INTO cached_messages VALUES (7, 'message-1', 'thread-1', 'Sender', 'Subject', 'Preview', "
                "'2026-10-12T00:00:00+00:00', 1, '[\"INBOX\",\"STARRED\"]')",
                "INSERT INTO cached_pages VALUES (7, '[null,null,null]', '[\"message-1\"]', '[]', 'next')",
            ):
                connection.exec_driver_sql(statement)
        migrate_schema(self.engine)
        migrate_schema(self.engine)
        persistence.SessionLocal = sessionmaker(bind=self.engine)
        self.assertTrue({"history_id", "authorized_at"} <= {
            column["name"] for column in inspect(self.engine).get_columns("accounts")})
        self.assertEqual(persistence.stored_account(),
                         ("old@example.com", OAuthTokens("old-access", "old-refresh")))
        cached = persistence.cached_mailbox(None, None, None)
        self.assertEqual((cached["account"], cached["next_page_token"]), ("old@example.com", "next"))
        self.assertEqual(cached["messages"][0]["thread_id"], "thread-1")
        self.assertEqual(persistence.sync_state(), ("old@example.com", None, [(None, None, None)]))

        persistence.store_account("new@example.com", OAuthTokens("new-access", None))
        self.assertEqual(persistence.stored_account_addresses(), ["new@example.com", "old@example.com"])
        self.assertIsNotNone(persistence.cached_mailbox(None, None, None, "old@example.com"))

    @staticmethod
    def mailbox_result(address: str = "one@example.com", subject: str = "Subject") -> dict[str, object]:
        return {"account": address, "labels": [], "next_page_token": None,
                "messages": [{"id": "message-1", "thread_id": "thread-1", "account": address,
                              "sender": "Sender", "subject": subject, "snippet": "Preview",
                              "received_at": "2026-10-12T00:00:00+00:00", "starred": True,
                              "label_ids": ["INBOX", "STARRED"]}]}


if __name__ == "__main__":
    unittest.main()
