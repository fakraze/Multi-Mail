import type { Mailbox, MailMessage, MailPosition, MailPositions, MailRequest, MergedPage } from '@/types/mail'

import { accountFailure, messageKey } from './accountMailboxes.ts'

const PAGE_SIZE = 50
/** Give up on an account after this many Gmail pages in a row without an unshown message. */
const MAX_PAGES_WITHOUT_MAIL = 20
const INVALID_PAGES = 'Gmail returned invalid mail pages.'

type OrderedMail = Pick<MailMessage, 'account' | 'id' | 'received_at'>

type Source = {
  request: MailRequest
  position: MailPosition | null
  /** Messages of the Gmail page at `position` that no page has shown yet. */
  unshown: MailMessage[]
  nextToken: string | null
  /** Gmail pages already read for this list page, to notice a token that leads back to one of them. */
  readTokens: Set<string | undefined>
  failed: boolean
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** One fixed order for merged mail, also for equal times, so a page boundary never loses or repeats a message. */
function newestFirst(a: OrderedMail, b: OrderedMail): number {
  return Date.parse(b.received_at) - Date.parse(a.received_at) ||
    compareText(a.account, b.account) || compareText(b.id, a.id)
}

/** One account needs no merging: its pages are exactly Gmail's pages. */
async function loadSinglePage(
  request: MailRequest, start: MailPositions, load: (request: MailRequest) => Promise<Mailbox>,
): Promise<MergedPage> {
  try {
    const mailbox = await load({ ...request, pageToken: start[request.account]?.pageToken })
    const next = mailbox.next_page_token ? { [request.account]: { pageToken: mailbox.next_page_token } } : null
    return { loaded: [mailbox], failures: [], messages: mailbox.messages, next }
  } catch (cause) {
    return { loaded: [], failures: [accountFailure(request.account, cause)], messages: [], next: null }
  }
}

/** Read Gmail pages from the account's position until there is an unshown message or no more mail. */
async function fill(source: Source, page: MergedPage, load: (request: MailRequest) => Promise<Mailbox>) {
  for (let read = 0; source.position && source.unshown.length === 0 && !source.failed; read += 1) {
    const { pageToken, after } = source.position
    try {
      if (read === MAX_PAGES_WITHOUT_MAIL) throw new Error(INVALID_PAGES)
      source.readTokens.add(pageToken)
      const mailbox = await load({ ...source.request, pageToken })
      page.loaded.push(mailbox)
      source.nextToken = mailbox.next_page_token
      source.unshown = mailbox.messages.filter((item) => !after || newestFirst(after, item) < 0).sort(newestFirst)
      // The messages of this page are still shown, but what follows them is unknown.
      if (source.nextToken !== null && source.readTokens.has(source.nextToken)) throw new Error(INVALID_PAGES)
      if (source.unshown.length === 0) {
        // New mail can push `after` onto a later Gmail page, so keep looking for it there.
        source.position = source.nextToken ? { pageToken: source.nextToken, after } : null
      }
    } catch (cause) {
      source.failed = true
      page.failures.push(accountFailure(source.request.account, cause))
    }
  }
}

/**
 * Load up to 50 messages that follow `start`, newest first across all accounts.
 *
 * Messages are taken one by one from the account with the newest unshown one, so an account's next Gmail page is
 * read only when its current one is used up. A failed account keeps its position, and there is no next page until
 * it loads: a later page could otherwise lead past its mail.
 */
export async function loadMergedPage(
  requests: MailRequest[], start: MailPositions, load: (request: MailRequest) => Promise<Mailbox>,
): Promise<MergedPage> {
  if (requests.length === 1) return loadSinglePage(requests[0], start, load)
  const page: MergedPage = { loaded: [], failures: [], messages: [], next: null }
  const sources = requests.map((request): Source => ({
    request, position: request.account in start ? start[request.account] : {}, unshown: [],
    nextToken: null, readTokens: new Set(), failed: false,
  }))
  while (page.messages.length < PAGE_SIZE) {
    await Promise.all(sources.map((source) => fill(source, page, load)))
    const [newest] = sources.filter((source) => source.unshown.length > 0)
      .sort((a, b) => newestFirst(a.unshown[0], b.unshown[0]))
    if (!newest) break
    const [message, ...rest] = newest.unshown
    const { account, id, received_at } = message
    page.messages.push(message)
    newest.unshown = rest
    if (rest.length > 0) newest.position = { ...newest.position, after: { account, id, received_at } }
    else newest.position = newest.nextToken ? { pageToken: newest.nextToken } : null
  }
  if (page.failures.length === 0 && sources.some((source) => source.position)) {
    page.next = Object.fromEntries(sources.map((source) => [source.request.account, source.position]))
  }
  return page
}

/** Add the rows that accounts already had to a page where those accounts failed to load. */
export function withKeptRows(messages: MailMessage[], kept: MailMessage[]): MailMessage[] {
  if (kept.length === 0) return messages
  const keys = new Set(messages.map(messageKey))
  return [...messages, ...kept.filter((item) => !keys.has(messageKey(item)))].sort(newestFirst).slice(0, PAGE_SIZE)
}
