"""Extract the HTML body of a Gmail message. The result is untrusted and must only be rendered in a sandbox."""

import base64
from email.message import Message


def html_body(payload: object) -> str | None:
    """Return the HTML body of a Gmail `format=full` payload, or None when the message has none."""
    if not isinstance(payload, dict) or is_attachment(payload):
        return None
    parts = payload.get("parts")
    if isinstance(parts, list):
        direct = [part for part in parts if is_html(part)]
        for part in [*direct, *(part for part in parts if not is_html(part))]:
            result = html_body(part)
            if result:
                return result
    return decode_html(payload) if is_html(payload) else None


def is_html(part: object) -> bool:
    return isinstance(part, dict) and str(part.get("mimeType", "")).lower() == "text/html"


def is_attachment(part: dict[str, object]) -> bool:
    # An attached email carries its own HTML body, which is not the body of this message.
    return bool(part.get("filename")) or str(part.get("mimeType", "")).lower() == "message/rfc822"


def decode_html(part: dict[str, object]) -> str | None:
    body = part.get("body")
    encoded = body.get("data") if isinstance(body, dict) else None
    if not isinstance(encoded, str):
        return None
    try:
        content = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
    except ValueError:
        return None
    return decode_text(content, declared_charset(part)).strip() or None


def decode_text(content: bytes, charset: str | None) -> str:
    for encoding in ("utf-8", charset):
        if encoding:
            try:
                return content.decode(encoding)
            except (LookupError, ValueError):
                continue
    return content.decode("utf-8", errors="replace")


def declared_charset(part: dict[str, object]) -> str | None:
    headers = part.get("headers")
    for header in headers if isinstance(headers, list) else []:
        if isinstance(header, dict) and str(header.get("name", "")).lower() == "content-type":
            content_type = Message()
            content_type["Content-Type"] = str(header.get("value", ""))
            return content_type.get_content_charset()
    return None
