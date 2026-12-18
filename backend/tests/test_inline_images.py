import base64
import unittest
from unittest.mock import Mock, patch

from app.services import inline_images as module
from app.services.gmail_access import GmailAccessError
from app.services.gmail_inbox import read_message
from app.services.inline_images import inline_images


def image(content_id: str, mime: str = "image/png", size: int = 10, **body: object) -> dict[str, object]:
    return {"mimeType": mime, "filename": "picture", "headers": [{"name": "Content-Id", "value": f"<{content_id}>"}],
            "body": {"size": size, **(body or {"attachmentId": f"att-{content_id}"})}}


def related(*parts: dict[str, object]) -> dict[str, object]:
    return {"mimeType": "multipart/related", "parts": list(parts)}


def attachment(content: bytes = b"\xfb\xff") -> dict[str, object]:
    return {"data": base64.urlsafe_b64encode(content).decode("ascii").rstrip("=")}


class InlineImageTests(unittest.TestCase):
    def test_loads_only_images_the_html_refers_to(self) -> None:
        load = Mock(return_value=attachment())
        result = inline_images(related(image("used@mail"), image("unused@mail")), '<img src="cid:used@mail">', load)
        self.assertEqual(result, {"used@mail": "data:image/png;base64,+/8="})
        load.assert_called_once_with("att-used@mail")

    def test_matches_escaped_references_and_uses_included_data(self) -> None:
        load = Mock()
        parts = related(image("a&b@mail", "image/jpg", **attachment(b"x")), image("c d@mail", **attachment(b"y")))
        result = inline_images(parts, '<img src="cid:a&amp;b@mail"><img src="CID:c%20d@mail">', load)
        self.assertEqual(result, {"a&b@mail": "data:image/jpeg;base64,eA==", "c d@mail": "data:image/png;base64,eQ=="})
        load.assert_not_called()

    def test_skips_other_types_and_images_of_attached_mail(self) -> None:
        load = Mock(return_value=attachment())
        attached = {"mimeType": "message/rfc822", "parts": [image("three")]}
        parts = related(image("one", "image/svg+xml"), image("two", "text/html"), attached)
        self.assertEqual(inline_images(parts, "cid:one cid:two cid:three", load), {})
        self.assertEqual(inline_images(related(image("one")), None, load), {})
        self.assertEqual(inline_images(related(image("one")), "<p>No pictures</p>", load), {})
        load.assert_not_called()

    def test_one_failed_or_malformed_image_does_not_lose_the_others(self) -> None:
        def load(attachment_id: str) -> dict[str, object]:
            if attachment_id == "att-bad":
                raise GmailAccessError("Could not contact Gmail.")
            return attachment(b"x") if attachment_id == "att-good" else {"data": 5}

        parts = related(image("bad"), image("odd"), image("good"))
        self.assertEqual(list(inline_images(parts, "cid:bad cid:odd cid:good", load)), ["good"])

    def test_count_and_size_limits(self) -> None:
        load = Mock(return_value=attachment())
        many = [image(f"n{index:02}") for index in range(module.MAX_IMAGES + 5)]
        html = " ".join(f"cid:n{index:02}" for index in range(len(many)))
        self.assertEqual(len(inline_images(related(*many), html, load)), module.MAX_IMAGES)
        large = related(image("big", size=module.MAX_TOTAL_BYTES + 1), image("small"))
        self.assertEqual(list(inline_images(large, "cid:big cid:small", load)), ["small"])

    def test_read_message_returns_images_from_the_same_message(self) -> None:
        html = base64.urlsafe_b64encode(b'<img src="cid:one">').decode("ascii")
        message = {"id": "abc", "threadId": "thread", "internalDate": "1000", "labelIds": ["INBOX"], "snippet": "",
                   "payload": related({"mimeType": "text/html", "body": {"data": html}}, image("one"))}
        with patch("app.services.gmail_inbox.GmailClient") as client_class:
            client = client_class.return_value
            client.profile_address.return_value = "me@example.com"
            client.get_json.side_effect = lambda url: attachment() if "/attachments/" in url else message
            result = read_message("abc", "me@example.com")
        self.assertEqual(result["inline_images"], {"one": "data:image/png;base64,+/8="})
        self.assertTrue(client.get_json.call_args.args[0].endswith("/messages/abc/attachments/att-one"))


if __name__ == "__main__":
    unittest.main()
