import { useEffect, useMemo, useRef, useState } from 'react'
import { ImageOff } from 'lucide-react'

import { Button } from '@/components/ui/button'
import './MessageBody.css'

// Elements that could navigate, load content, or preconnect outside the CSP, or that make the
// serialized markup parse differently the second time (svg, math).
const REMOVED_ELEMENTS =
  'script, iframe, frame, frameset, object, embed, applet, base, link, meta, template, svg, math'
const LINK_ATTRIBUTES = ['href', 'target', 'rel', 'ping', 'download', 'referrerpolicy']
const REMOTE_CSS_URL = /url\(\s*["']?\s*https:/i

function webLink(href: string | null) {
  const url = URL.parse(href?.trim() ?? '')
  return url && (url.protocol === 'https:' || url.protocol === 'http:') ? url.href : null
}

/** The embedded image a `cid:` address refers to, or null when it was not delivered. */
function embeddedImage(address: string | null, images: Record<string, string>) {
  const reference = /^\s*cid:(.*?)\s*$/i.exec(address ?? '')?.[1]
  if (!reference) return null
  let decoded = reference
  try {
    decoded = decodeURIComponent(reference)
  } catch {
    // Not percent-encoded: use the reference as written.
  }
  const id = [reference, decoded].find((name) => Object.hasOwn(images, name))
  return id === undefined ? null : images[id]
}

function hasRemoteImages(email: Document) {
  return [...email.querySelectorAll('[src], [srcset], [background], [poster], [style], style')].some(
    (element) =>
      ['src', 'srcset', 'background', 'poster'].some((name) => /^\s*https:|,\s*https:/i.test(element.getAttribute(name) ?? '')) ||
      REMOTE_CSS_URL.test(element.getAttribute('style') ?? '') ||
      (element.tagName === 'STYLE' && REMOTE_CSS_URL.test(element.textContent ?? '')),
  )
}

// The sandbox and the CSP are the security boundary. This pass only covers what they do not:
// where links open, and markup that contacts a server without being an image or a script.
function prepareEmail(html: string, images: Record<string, string>) {
  const email = new DOMParser().parseFromString(html, 'text/html')
  email.querySelectorAll(REMOVED_ELEMENTS).forEach((element) => element.remove())
  email.querySelectorAll('a, area').forEach((link) => {
    const href = webLink(link.getAttribute('href'))
    LINK_ATTRIBUTES.forEach((name) => link.removeAttribute(name))
    if (href) {
      link.setAttribute('href', href)
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener noreferrer')
    }
  })
  email.querySelectorAll('[src], [background]').forEach((element) => {
    for (const name of ['src', 'background']) {
      const image = embeddedImage(element.getAttribute(name), images)
      if (image) element.setAttribute(name, image)
    }
  })
  return { remoteImages: hasRemoteImages(email), markup: email.documentElement.outerHTML }
}

// The policy comes before any email markup, so the email cannot load or run anything ahead of it.
function frameDocument(markup: string, loadImages: boolean) {
  const policy = [
    "default-src 'none'",
    `img-src data:${loadImages ? ' https:' : ''}`,
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
  return `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<style>html, body { height: auto !important; min-height: 0 !important; } body { margin: 0; font: 14px/1.45 Arial, Roboto, system-ui, sans-serif; overflow-wrap: anywhere; }</style>
${markup}`
}

function fitToEmail(frame: HTMLIFrameElement) {
  const email = frame.contentDocument
  if (!email?.body) return
  const root = email.documentElement
  const height = Math.ceil(Math.max(root.getBoundingClientRect().height, email.body.scrollHeight))
  frame.style.height = `${height}px`
  // An email wider than the page gets a horizontal scrollbar, which takes up height as well.
  const scrollbar = frame.clientHeight - root.clientHeight
  if (scrollbar > 0) frame.style.height = `${height + scrollbar}px`
}

/**
 * Keep the frame as tall as its email, so that only the page around it scrolls.
 * It is measured when content arrives or the width changes, never because its own height changed:
 * an email sized in `vh` would otherwise grow without end.
 */
function useEmailHeight() {
  const frameRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const fit = () => fitToEmail(frame)
    let email: Document | null = null
    // The text is ready long before slow remote images, which are what the frame's load event waits for.
    const waiting = window.setInterval(() => {
      const current = frame.contentDocument
      if (current?.URL !== 'about:srcdoc' || current.readyState === 'loading') return
      window.clearInterval(waiting)
      email = current
      email.addEventListener('load', fit, true)
      fit()
    }, 50)
    let width = frame.clientWidth
    const resize = new ResizeObserver(() => {
      if (frame.clientWidth === width) return
      width = frame.clientWidth
      fit()
    })
    resize.observe(frame)
    frame.addEventListener('load', fit)
    return () => {
      window.clearInterval(waiting)
      resize.disconnect()
      frame.removeEventListener('load', fit)
      email?.removeEventListener('load', fit, true)
    }
  }, [])

  return frameRef
}

function EmailFrame({ document }: { document: string }) {
  const frameRef = useEmailHeight()
  // `allow-same-origin` only lets the app measure the email. Never add `allow-scripts` next to it:
  // together they would let an email act as the app.
  return (
    <iframe
      ref={frameRef}
      className="message-frame"
      title="Message content"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={document}
    />
  )
}

function HtmlMessage({ html, images }: { html: string; images: Record<string, string> }) {
  const [loadImages, setLoadImages] = useState(false)
  const { remoteImages, markup } = useMemo(() => prepareEmail(html, images), [html, images])

  return (
    <div className="message-html">
      {remoteImages && !loadImages && (
        <div className="message-image-notice">
          <ImageOff aria-hidden="true" size={16} />
          <span>Remote images are blocked.</span>
          <Button variant="link" size="sm" onClick={() => setLoadImages(true)}>Load images</Button>
        </div>
      )}
      {/* A new key replaces the frame instead of adding an entry to the browser history. */}
      <EmailFrame key={String(loadImages)} document={frameDocument(markup, loadImages)} />
    </div>
  )
}

type MessageBodyProps = { html: string | null; images: Record<string, string>; text: string }

function MessageBody({ html, images, text }: MessageBodyProps) {
  // Keyed by content so that loading remote images never carries over to another message.
  return html
    ? <HtmlMessage key={html} html={html} images={images} />
    : <pre className="message-text">{text}</pre>
}

export default MessageBody
