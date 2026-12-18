"""Load the images a message shows inside its own HTML body. Other attachments are never read."""

import base64
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from urllib.parse import unquote

from app.services.gmail_access import GmailAccessError

# SVG is left out: it is a document format, not only a picture.
IMAGE_TYPES = {"image/png", "image/jpeg", "image/gif", "image/webp"}
MAX_IMAGES = 20
MAX_TOTAL_BYTES = 15_000_000


def inline_images(payload: object, html: str | None,
                  load_attachment: Callable[[str], dict[str, object]]) -> dict[str, str]:
    """Map each Content-ID that the HTML refers to onto a `data:` address for its image.

    An image that is unsupported, over the limits, or cannot be loaded is left out; the message still opens.
    """
    if html is None:
        return {}
    references = unquote(unescape(html)).lower()
    if "cid:" not in references:
        return {}
    chosen: dict[str, dict[str, object]] = {}
    total = 0
    for part in all_parts(payload):
        content_id, size = part_content_id(part), part_size(part)
        if (not content_id or content_id in chosen or image_type(part) not in IMAGE_TYPES
                or f"cid:{content_id.lower()}" not in references):
            continue
        if len(chosen) == MAX_IMAGES or total + size > MAX_TOTAL_BYTES:
            continue
        chosen[content_id] = part
        total += size

    def address(part: dict[str, object]) -> str | None:
        encoded = part_data(part, load_attachment)
        return f"data:{image_type(part)};base64,{encoded}" if encoded else None

    with ThreadPoolExecutor(max_workers=5) as executor:
        addresses = list(executor.map(address, chosen.values()))
    return {content_id: value for content_id, value in zip(chosen, addresses) if value}


def all_parts(part: object) -> Iterator[dict[str, object]]:
    # The images of an attached email belong to that email, not to this message.
    if not isinstance(part, dict) or str(part.get("mimeType", "")).lower() == "message/rfc822":
        return
    yield part
    children = part.get("parts")
    for child in children if isinstance(children, list) else []:
        yield from all_parts(child)


def image_type(part: dict[str, object]) -> str:
    mime = str(part.get("mimeType", "")).lower()
    return "image/jpeg" if mime == "image/jpg" else mime


def part_content_id(part: dict[str, object]) -> str:
    headers = part.get("headers")
    for header in headers if isinstance(headers, list) else []:
        if isinstance(header, dict) and str(header.get("name", "")).lower() == "content-id":
            return str(header.get("value", "")).strip().strip("<>").strip()
    return ""


def part_size(part: dict[str, object]) -> int:
    body = part.get("body")
    size = body.get("size") if isinstance(body, dict) else None
    return size if isinstance(size, int) and size > 0 else 0


def part_data(part: dict[str, object], load_attachment: Callable[[str], dict[str, object]]) -> str | None:
    """The part's bytes as standard base64, loaded separately when Gmail did not include them."""
    body = part.get("body")
    if not isinstance(body, dict):
        return None
    encoded, attachment_id = body.get("data"), body.get("attachmentId")
    if not encoded and isinstance(attachment_id, str) and attachment_id:
        try:
            encoded = load_attachment(attachment_id).get("data")
        except GmailAccessError:
            return None
    if not isinstance(encoded, str) or not encoded:
        return None
    try:
        content = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
    except ValueError:
        return None
    return base64.b64encode(content).decode("ascii") or None
