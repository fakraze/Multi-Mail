import asyncio
import base64
import unittest
from unittest.mock import patch

from app.api.mailbox import add_label, change_message_label, get_mailbox, get_message, remove_label, sync_mailbox_route
from app.schemas.mailbox import CreateLabel, LabelChange


class MailboxApiTests(unittest.TestCase):
    def test_sync_route_passes_active_view(self) -> None:
        with patch("app.api.mailbox.sync_mailbox") as service:
            asyncio.run(sync_mailbox_route("STARRED", None, "next-token", "me@example.com"))
        service.assert_called_once_with("STARRED", None, "next-token", "me@example.com")

    def test_filter_is_passed_to_gmail_service(self) -> None:
        with patch("app.api.mailbox.mailbox", return_value={
            "account": "me@example.com", "labels": [], "messages": [],
        }) as service:
            result = asyncio.run(get_mailbox("STARRED", None, None, None))
        self.assertEqual(result.messages, [])
        service.assert_called_once_with("STARRED", None, None, None)

    def test_search_query_is_passed_to_gmail_service(self) -> None:
        with patch("app.api.mailbox.mailbox", return_value={
            "account": "me@example.com", "labels": [], "messages": [],
        }) as service:
            result = asyncio.run(get_mailbox(None, "from:alice@example.com", "next-token", "me@example.com"))
        self.assertEqual(result.messages, [])
        service.assert_called_once_with(None, "from:alice@example.com", "next-token", "me@example.com")

    def test_message_route_returns_html_or_null_beside_plain_text(self) -> None:
        def part(mime: str, text: str) -> dict[str, object]:
            return {"mimeType": mime, "body": {"data": base64.urlsafe_b64encode(text.encode()).decode("ascii")}}

        payloads = {
            "<p>Hello</p>": {"mimeType": "multipart/alternative", "parts": [
                part("text/plain", "Hello"), part("text/html", "<p>Hello</p>")]},
            None: part("text/plain", "Hello"),
        }
        for html, payload in payloads.items():
            with self.subTest(html=html), patch("app.services.gmail_inbox.GmailClient") as client_class:
                client_class.return_value.profile_address.return_value = "me@example.com"
                client_class.return_value.get_json.return_value = {
                    "id": "abc", "threadId": "thread", "internalDate": "1000", "labelIds": ["INBOX"],
                    "snippet": "Hello", "payload": payload,
                }
                result = asyncio.run(get_message("abc", "me@example.com"))
                self.assertEqual((result.body, result.html), ("Hello", html))

    def test_star_route_returns_confirmed_labels_and_account_scope(self) -> None:
        with patch("app.api.mailbox.modify_message", return_value={"INBOX", "STARRED"}) as service, \
             patch("app.api.mailbox.store_confirmed_message_labels") as store:
            result = asyncio.run(change_message_label("abc", LabelChange(
                account="me@example.com", label_id="STARRED", present=True,
            )))
        self.assertTrue(result.starred)
        self.assertEqual(result.label_ids, ["INBOX", "STARRED"])
        service.assert_called_once_with("abc", "star", None, "me@example.com", True)
        store.assert_called_once_with("me@example.com", "abc", {"INBOX", "STARRED"})

    def test_failed_gmail_modification_does_not_write_cache(self) -> None:
        from app.services.gmail_access import GmailAccessError

        with patch("app.api.mailbox.modify_message", side_effect=GmailAccessError("Gmail failed")), \
             patch("app.api.mailbox.store_confirmed_message_labels") as store:
            with self.assertRaises(Exception):
                asyncio.run(change_message_label("abc", LabelChange(
                    account="me@example.com", label_id="STARRED", present=False,
                )))
        store.assert_not_called()

    def test_create_label_route_returns_verified_label(self) -> None:
        with patch("app.api.mailbox.create_label", return_value={
            "id": "Label_123", "name": "Work", "kind": "user", "modifiable": True, "deletable": True,
        }) as service, patch("app.api.mailbox.invalidate_mailbox_cache") as invalidate:
            result = asyncio.run(add_label(CreateLabel(account="me@example.com", name="Work")))
        self.assertEqual(result.id, "Label_123")
        service.assert_called_once_with("Work", "me@example.com")
        invalidate.assert_called_once_with("me@example.com")

    def test_delete_label_route_checks_account_scope(self) -> None:
        with patch("app.api.mailbox.delete_label") as service, \
             patch("app.api.mailbox.invalidate_mailbox_cache") as invalidate:
            asyncio.run(remove_label("Label_123", "me@example.com"))
        service.assert_called_once_with("Label_123", "me@example.com")
        invalidate.assert_called_once_with("me@example.com")


if __name__ == "__main__":
    unittest.main()
