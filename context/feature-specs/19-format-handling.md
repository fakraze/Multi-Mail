# Feature: Format Handling (HTML, Images)

Read `AGENTS.md` before starting.

Show an opened email as formatted HTML, with images, instead of plain text only. Email HTML is untrusted: it is displayed in an isolated frame and never becomes part of the app page.

The HTML extraction and the display component are connected to the mailbox API and the mail page.

## Tasks

- HTML extraction, `backend/app/services/message_html.py`:
  - `html_body(payload)` returns the HTML body of a Gmail `format=full` payload, or `None` when the message has no HTML
  - search nested `parts` depth first, taking a part's direct `text/html` children before deeper ones, like `body_text` does for plain text
  - skip parts with a filename and attached emails (`message/rfc822`), so an attachment is never shown as the message itself
  - decode base64url as `body_text` does: valid UTF-8 is used as is; otherwise use the charset declared in the part's `Content-Type`; otherwise replace the undecodable bytes
  - malformed or empty data counts as no HTML and never raises
  - the returned HTML is not sanitized
- Embedded images, `backend/app/services/inline_images.py`:
  - `inline_images(payload, html, load_attachment)` maps each Content-ID the HTML refers to (`cid:`) onto a `data:` address
  - only PNG, JPEG, GIF, and WebP; never SVG, other attachments, or images of an attached email
  - at most 20 images and 15 MB per message, loaded in parallel
  - an image that fails or exceeds the limits is left out and the message still opens
- Display, `frontend/src/components/MessageBody.tsx` and `MessageBody.css`:
  - props are `html: string | null`, `images: Record<string, string>`, and `text: string`; without HTML, show the text as today
  - replace `cid:` addresses in `src` and `background` with the matching embedded image, shown without `Load images`
  - show HTML in an `<iframe srcDoc>` with `sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"`; never add `allow-scripts`, `allow-forms`, or `allow-top-navigation`
  - put a Content Security Policy before any email markup: `default-src 'none'`, inline styles only, `data:` images only, no form targets, no base URL
  - before display, remove elements the policy does not fully cover (such as `meta`, `link`, `base`, `svg`) and rewrite links
- Links:
  - only absolute `http` and `https` links work; they open in a new tab with `noopener noreferrer`
  - other links (`mailto:`, `javascript:`, `data:`, relative, in-page `#`) stay as text without a destination
- Remote images:
  - blocked by default; when the message refers to `https` images, show `Remote images are blocked.` with a `Load images` button above the message
  - the button loads `https` images for the open message only; the choice is not stored and resets when another message is shown
  - `http` images stay blocked after `Load images`
- Follow `context/ui-context.md`. Do not add dependencies or modify `components/ui/*`.

## Decisions

- The sandbox and the policy are the security boundary; the clean-up before display only covers link behavior and markup that could contact a server without being an image. No sanitizer library is needed.
- The frame is as tall as its email, so there is one scrollbar as in Gmail (decided by the user on 2026-12-18). Measuring the email needs `allow-same-origin`, which gives up origin isolation; scripts remain blocked by both the sandbox and the policy. The frame is measured when content or images arrive and when its width changes.
- `http` images are not loaded, because an email could otherwise send requests to the local backend (`http://127.0.0.1:8000`) or to devices on the home network.

- Embedded `cid:` images are shown (decided by the user after live campus announcements turned out to contain nothing else). They are part of reading the email, so this does not change that downloading and managing attachments is out of scope.

## Known Gaps

- An email whose own layout uses `vh` units with extra padding can keep a short scrollbar inside the frame.
- A `cid:` image used in CSS (`url(cid:...)`) is not shown.
- Embedded images are loaded again each time the message opens, and the message appears only when they are ready.
- A message with several HTML parts (for example text split around an attachment) shows only the first, as plain text does today.
- A plain-text message with a separate HTML part, such as a mailing list footer, shows only the HTML part.
- If the message's only remote images are `http`, they show as broken images and no notice appears.

## Open Questions

The context files do not define these. The conservative choice in brackets is what is built.

- Should remote images be blocked by default? `project-overview.md` only says "open and read email content". (Blocked, per message.)
- Should there be a remembered choice, such as always loading images from a sender? (No; it would need storage.)
- Should `http` images load, perhaps by upgrading their address to `https`? (No.)
- Should `mailto:` links open the computer's mail program? Sending mail is out of scope. (No.)
- Should the user be able to switch an HTML message to plain text? (No.)
- Does Gmail always return text parts as UTF-8, whatever charset the part declares? This was not checked against live mail. (UTF-8 first, declared charset second. A 7-bit charset such as `iso-2022-jp` would be misread as UTF-8 if Gmail does not convert it.)

## Out of Scope

- Downloading, listing, or previewing attachments, other than images embedded in the email text.
- An image proxy on the backend.
- Storing message bodies in SQLite.
- Threads, replying, and the sample page.

## Check when done

- A nested multipart message returns its HTML; a plain-text message returns `None` and shows as text.
- Scripts, event handlers, and `javascript:` links in an email do not run.
- An email cannot submit a form, navigate the app, or reach the app page.
- Opening a message makes no remote request; `Load images` loads `https` images for that message only.
- Embedded images show without `Load images`; a failed image does not stop the message from opening.
- A link opens in a new tab that has no access to the app tab.
- Backend tests pass; `npm run lint` and `npm run build` pass.

## Wiring

Done after feature 16:

1. `backend/app/schemas/mailbox.py`: add `html: str | None = None` to `MessageDetail`.
2. `backend/app/services/gmail_inbox.py`: add `"html": html_body(data.get("payload"))` to the result of `read_message`.
3. `frontend/src/types/mail.ts`: add `html: string | null` to `MessageDetail`. In `frontend/src/services/mailbox.ts`, the function that checks `body` is a string must also check that `html` is a string or `null` and return it.
4. `frontend/src/pages/MainMailPage.tsx`: replace `<pre className="message-body">{message.body}</pre>` with `<MessageBody html={message.html} text={message.body} />`.
5. `frontend/src/App.css`: remove the unused `.message-body` rule.
6. Add an API test that `GET /api/messages/{message_id}` returns `html`, and `null` for a plain-text message.
7. Check the mail page in a browser: the frame height inside the scroll area, and narrow widths.

Notes for `context/architecture.md`:

- `GET /api/messages/{message_id}` returns `body` (plain text) and `html` (the message's HTML, or `null`). The HTML is untrusted and unsanitized; it is read from Gmail for each request and is not stored or logged.
- The frontend may render email HTML only through `MessageBody`, in a sandboxed frame without scripts or access to the app's origin, under a policy that blocks remote content. Remote `https` images load only after the user asks, for the open message.
- Possible invariant: email HTML is never inserted into the app's own page.

Notes for `context/progress-tracker.md`:

- **19-format-handling (standalone pieces):** Added HTML body extraction from Gmail payloads and a `MessageBody` component that shows email HTML in a sandboxed frame, with remote images blocked until the user loads them. Not connected to the API or the mail page yet. All 76 backend tests, frontend lint, and production build passed. Hand-written hostile HTML was checked in headless Chromium: no script ran, no form was submitted, the app was not navigated, and no remote request was made before `Load images`. Not checked with live Gmail mail or in other browsers.
- Copy the open questions above to the tracker's Open Questions.
