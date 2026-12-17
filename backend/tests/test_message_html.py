import base64
import unittest

from app.services.gmail_inbox import body_text
from app.services.message_html import html_body


def encode(content: str | bytes) -> str:
    raw = content.encode("utf-8") if isinstance(content, str) else content
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def part(mime_type: str, content: str | bytes, content_type: str | None = None, filename: str = "") -> dict[str, object]:
    headers = [{"name": "Content-Type", "value": content_type}] if content_type else []
    return {"mimeType": mime_type, "filename": filename, "headers": headers, "body": {"data": encode(content)}}


def multipart(subtype: str, *parts: object) -> dict[str, object]:
    return {"mimeType": f"multipart/{subtype}", "filename": "", "body": {"size": 0}, "parts": list(parts)}


class MessageHtmlTests(unittest.TestCase):
    def test_returns_single_part_html(self) -> None:
        self.assertEqual(html_body(part("text/html", "<p>您好 👋</p>\n")), "<p>您好 👋</p>")

    def test_prefers_html_alternative_over_plain_text(self) -> None:
        payload = multipart("alternative", part("text/plain", "Hi"), part("text/html", "<p>Hi</p>"))
        self.assertEqual(html_body(payload), "<p>Hi</p>")
        self.assertEqual(body_text(payload), "Hi")

    def test_finds_html_in_nested_multipart(self) -> None:
        image = {"mimeType": "image/png", "filename": "logo.png", "body": {"attachmentId": "abc", "size": 10}}
        payload = multipart(
            "mixed",
            multipart(
                "alternative",
                part("text/plain", "Hi"),
                multipart("related", part("text/html", '<img src="cid:logo">'), image),
            ),
            {"mimeType": "application/pdf", "filename": "a.pdf", "body": {"attachmentId": "def", "size": 10}},
        )
        self.assertEqual(html_body(payload), '<img src="cid:logo">')

    def test_skips_empty_html_part(self) -> None:
        payload = multipart("mixed", part("text/html", " \n"), multipart("related", part("text/html", "<p>Hi</p>")))
        self.assertEqual(html_body(payload), "<p>Hi</p>")

    def test_returns_none_for_plain_text_mail(self) -> None:
        self.assertIsNone(html_body(part("text/plain", "<p>not html</p>")))
        self.assertIsNone(html_body(multipart("mixed", part("text/plain", "Hi"), part("text/csv", "a,b"))))

    def test_ignores_html_attachments_and_attached_emails(self) -> None:
        text = part("text/plain", "See attached")
        attached_email = {"mimeType": "message/rfc822", "filename": "", "body": {"size": 0},
                          "parts": [part("text/html", "<p>Other message</p>")]}
        self.assertIsNone(html_body(multipart("mixed", text, part("text/html", "<p>Report</p>", filename="report.html"))))
        self.assertIsNone(html_body(multipart("mixed", text, attached_email)))

    def test_returns_none_for_malformed_payloads(self) -> None:
        malformed: list[object] = [
            None, "text", [], {}, {"mimeType": None}, {"mimeType": "text/html"},
            {"mimeType": "text/html", "body": None}, {"mimeType": "text/html", "body": {"data": 5}},
            {"mimeType": "text/html", "body": {"data": ""}}, {"mimeType": "text/html", "body": {"data": "A"}},
            {"mimeType": "text/html", "body": {"data": "é"}},
            {"mimeType": "text/html", "body": {"attachmentId": "abc"}},
            {"mimeType": "multipart/mixed", "parts": "text"}, multipart("mixed", None, 5, {"parts": [None]}),
        ]
        for payload in malformed:
            with self.subTest(payload=payload):
                self.assertIsNone(html_body(payload))

    def test_malformed_part_does_not_hide_a_valid_one(self) -> None:
        broken = {"mimeType": "text/html", "body": {"data": "A"}}
        self.assertEqual(html_body(multipart("mixed", None, broken, part("text/html", "<p>Hi</p>"))), "<p>Hi</p>")

    def test_uses_declared_charset_when_content_is_not_utf8(self) -> None:
        big5 = part("text/html", "<p>您好</p>".encode("big5"), 'text/html; charset="big5"')
        latin1 = part("text/html", "<p>café</p>".encode("latin-1"), "text/html; charset=ISO-8859-1")
        self.assertEqual(html_body(big5), "<p>您好</p>")
        self.assertEqual(html_body(latin1), "<p>café</p>")

    def test_prefers_utf8_over_a_stale_charset_header(self) -> None:
        self.assertEqual(html_body(part("text/html", "<p>café</p>", "text/html; charset=iso-8859-1")), "<p>café</p>")

    def test_ignores_malformed_headers(self) -> None:
        for headers in (None, "text", [None, 5], [{}], [{"name": "Content-Type"}], [{"name": "content-type", "value": 5}]):
            with self.subTest(headers=headers):
                payload = {**part("text/html", b"<p>caf\xe9</p>"), "headers": headers}
                self.assertEqual(html_body(payload), "<p>caf\ufffd</p>")

    def test_replaces_undecodable_bytes_like_plain_text(self) -> None:
        for content_type in (None, "text/html", "text/html; charset=unknown-8bit", "text/html; charset=us-ascii",
                             "text/html; charset=base64"):
            with self.subTest(content_type=content_type):
                self.assertEqual(html_body(part("text/html", b"<p>caf\xe9</p>", content_type)), "<p>caf�</p>")


if __name__ == "__main__":
    unittest.main()
