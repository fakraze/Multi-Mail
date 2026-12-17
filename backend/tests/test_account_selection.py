"""Requests that name an account use only that account's grant, cursor, and cache."""

import asyncio
import io
import json
import unittest
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.mailbox import change_message_label, get_mailbox, get_message, sync_mailbox_route
from app.models.database import Base
from app.schemas.mailbox import LabelChange
from app.services import persistence
from app.services.google_oauth import OAuthTokens

ADDRESSES = {"one-access": "one@example.com", "two-access": "two@example.com"}


def message(address: str, labels: list[str]) -> dict[str, object]:
    return {"id": "shared-id", "threadId": "thread", "internalDate": "1000", "labelIds": labels,
            "snippet": address, "payload": {"headers": [{"name": "Subject", "value": f"Mail for {address}"}]}}


class FakeGmail:
    """Answers Gmail requests per access token; both accounts hold a message with the same ID."""

    def __init__(self) -> None:
        self.labels = {address: ["INBOX"] for address in ADDRESSES.values()}
        self.used: list[str] = []

    def __call__(self, request, timeout: int = 0) -> io.BytesIO:
        address = ADDRESSES[request.get_header("Authorization").removeprefix("Bearer ")]
        self.used.append(address)
        url = request.full_url
        if url.endswith("/profile"):
            data: dict[str, object] = {"emailAddress": address, "historyId": "42"}
        elif url.endswith("/labels"):
            data = {"labels": []}
        elif url.endswith("/modify"):
            change = json.loads(request.data)
            kept = set(self.labels[address]) - set(change["removeLabelIds"])
            self.labels[address] = sorted(kept | set(change["addLabelIds"]))
            data = {"id": "shared-id"}
        elif "/messages/" in url:
            data = message(address, self.labels[address])
        else:
            data = {"messages": [{"id": "shared-id"}]}
        return io.BytesIO(json.dumps(data).encode())


class AccountSelectionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        Base.metadata.create_all(self.engine)
        self.gmail = FakeGmail()
        patches = [
            patch.object(persistence, "SessionLocal", sessionmaker(bind=self.engine)),
            patch.object(persistence, "initialize_database", lambda: Base.metadata.create_all(self.engine)),
            patch("app.services.gmail_inbox.urlopen", self.gmail),
            patch("app.services.gmail_access.urlopen", self.gmail),
        ]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)
        self.addCleanup(self.engine.dispose)
        persistence.store_account("one@example.com", OAuthTokens("one-access", None))
        persistence.store_account("two@example.com", OAuthTokens("two-access", None))

    def test_mailbox_reads_each_named_account_and_defaults_to_current(self) -> None:
        one = asyncio.run(get_mailbox(None, None, None, "one@example.com"))
        self.assertEqual(set(self.gmail.used), {"one@example.com"})
        two = asyncio.run(get_mailbox(None, None, None, "two@example.com"))
        self.assertEqual([item.subject for item in one.messages], ["Mail for one@example.com"])
        self.assertEqual([item.subject for item in two.messages], ["Mail for two@example.com"])
        self.assertEqual(asyncio.run(get_mailbox(None, None, None, None)).account, "two@example.com")

    def test_second_read_of_a_non_current_account_comes_from_its_cache(self) -> None:
        asyncio.run(get_mailbox(None, None, None, "one@example.com"))
        self.gmail.used.clear()
        again = asyncio.run(get_mailbox(None, None, None, "one@example.com"))
        self.assertEqual(again.account, "one@example.com")
        self.assertEqual(self.gmail.used, [])

    def test_sync_advances_only_the_named_account(self) -> None:
        asyncio.run(sync_mailbox_route(None, None, None, "one@example.com"))
        self.assertEqual(set(self.gmail.used), {"one@example.com"})
        self.assertEqual(persistence.sync_state("one@example.com")[1], "42")
        self.assertIsNone(persistence.sync_state("two@example.com")[1])

    def test_opening_a_message_uses_the_named_account(self) -> None:
        self.assertEqual(asyncio.run(get_message("shared-id", "one@example.com")).subject, "Mail for one@example.com")
        self.assertEqual(set(self.gmail.used), {"one@example.com"})

    def test_starring_a_non_current_account_leaves_the_same_id_elsewhere_alone(self) -> None:
        for address in ADDRESSES.values():
            asyncio.run(get_mailbox(None, None, None, address))
        result = asyncio.run(change_message_label("shared-id", LabelChange(
            account="one@example.com", label_id="STARRED", present=True)))
        self.assertTrue(result.starred)
        self.assertEqual(self.gmail.labels, {"one@example.com": ["INBOX", "STARRED"], "two@example.com": ["INBOX"]})
        self.assertFalse(asyncio.run(get_mailbox(None, None, None, "two@example.com")).messages[0].starred)
        self.assertTrue(asyncio.run(get_mailbox(None, None, None, "one@example.com")).messages[0].starred)

    def test_unknown_account_is_refused_without_calling_gmail(self) -> None:
        requests = (get_mailbox(None, None, None, "gone@example.com"),
                    sync_mailbox_route(None, None, None, "gone@example.com"),
                    get_message("shared-id", "gone@example.com"),
                    change_message_label("shared-id", LabelChange(
                        account="gone@example.com", label_id="STARRED", present=True)))
        for request in requests:
            with self.assertRaises(HTTPException) as raised:
                asyncio.run(request)
            self.assertEqual(raised.exception.status_code, 409)
        self.assertEqual(self.gmail.used, [])


if __name__ == "__main__":
    unittest.main()
