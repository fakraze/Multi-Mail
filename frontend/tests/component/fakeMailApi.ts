/** The backend's JSON, written out here so the tests do not depend on the page's own types. */
type Label = { id: string; name: string; kind: 'user' | 'system'; modifiable: boolean; deletable: boolean }
type Message = {
  id: string; account: string; sender: string; subject: string; snippet: string
  received_at: string; starred: boolean; label_ids: string[]
}

export type ApiRequest = {
  method: string
  path: string
  /** The account named in the query, the body, or the path. */
  account: string | null
  params: URLSearchParams
  body: Record<string, unknown>
}

type Reply = { status: number; json: string | null }
type Answer = () => Reply | Promise<Reply>
type Rule = {
  matches: (request: ApiRequest) => boolean
  answer: (normal: Answer, request: ApiRequest) => Reply | Promise<Reply>
}

const PAGE_SIZE = 50
const IMPORTANT: Label = { id: 'IMPORTANT', name: 'Important', kind: 'system', modifiable: true, deletable: false }

// The reply is serialized at once, so later changes to the mail do not reach a reply that is held back.
const ok = (data: unknown): Reply => ({ status: 200, json: JSON.stringify(data) })
const noContent: Reply = { status: 204, json: null }
const failure = (status: number, detail: string): Reply => ({ status, json: JSON.stringify({ detail }) })

/**
 * A small in-memory version of the backend that answers the page's `fetch` calls.
 * Message and label IDs repeat across accounts, as they can in Gmail.
 */
export class FakeMailApi {
  readonly requests: ApiRequest[] = []
  /** Whether Google accepts the revoke when an account is disconnected. */
  revokeSucceeds = true
  private readonly accounts: string[]
  private readonly mailboxes: Record<string, { labels: Label[]; labelsMade: number; messages: Message[] }>
  private readonly inFlight = new Set<Promise<unknown>>()
  private rules: Rule[] = []
  private mailCount = 0

  /** The first account is the current one. */
  constructor(accounts: string[]) {
    this.accounts = [...accounts]
    this.mailboxes = Object.fromEntries(accounts.map((account) => [account, { labels: [], labelsMade: 0, messages: [] }]))
  }

  // The mailbox behind the API

  addLabel(account: string, name: string): Label {
    const mailbox = this.mailboxes[account]
    const label: Label = { id: `Label_${++mailbox.labelsMade}`, name, kind: 'user', modifiable: true, deletable: true }
    mailbox.labels.push(label)
    return label
  }

  labelNames(account: string): string[] {
    return this.mailboxes[account].labels.map((label) => label.name)
  }

  /** Add an Inbox message that is newer than all earlier ones. */
  addMail(account: string, subject: string): Message {
    const { messages } = this.mailboxes[account]
    const message: Message = {
      id: `message-${messages.length + 1}`, account, sender: 'Sender', subject, snippet: `About ${subject}`,
      received_at: new Date(Date.UTC(2026, 0, 1, 0, this.mailCount++)).toISOString(), starred: false, label_ids: ['INBOX'],
    }
    messages.push(message)
    return message
  }

  isStarred({ account, id }: Message): boolean {
    return this.mailboxes[account].messages.some((message) => message.id === id && message.starred)
  }

  // Failures and timing

  /** Answer matching requests in another way until the returned function is called. `normal` gives the usual reply. */
  intercept(matches: Rule['matches'], answer: Rule['answer']): () => void {
    const rule = { matches, answer }
    this.rules.push(rule)
    return () => { this.rules = this.rules.filter((item) => item !== rule) }
  }

  /** The request is refused and nothing changes. */
  refuse(matches: Rule['matches'], detail: string): () => void {
    return this.intercept(matches, () => failure(502, detail))
  }

  /** The backend applies the request, but the page never receives the reply. */
  loseReply(matches: Rule['matches']): () => void {
    return this.intercept(matches, async (normal) => {
      await normal()
      throw new TypeError('Failed to fetch')
    })
  }

  /** Handle matching requests when they arrive, but deliver their replies only after `release`. */
  holdReplies(matches: Rule['matches']): { held: ApiRequest[]; release: () => void } {
    const held: ApiRequest[] = []
    let open = () => {}
    const opened = new Promise<void>((resolve) => { open = resolve })
    const stop = this.intercept(matches, async (normal, request) => {
      held.push(request)
      const reply = await normal()
      await opened
      return reply
    })
    return { held, release: () => { stop(); open() } }
  }

  /** Resolves once the page has handled every reply and started no further request. */
  async idle(): Promise<void> {
    do {
      await Promise.allSettled(this.inFlight)
      // One turn of the event loop: the page's promise chains run on to their next request first.
      await new Promise((resolve) => setTimeout(resolve))
    } while (this.inFlight.size > 0)
  }

  // The HTTP interface

  readonly fetch = (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input))
    const body = typeof init.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {}
    const path = decodeURIComponent(url.pathname)
    const request: ApiRequest = {
      method: init.method ?? 'GET', path, params: url.searchParams, body,
      account: url.searchParams.get('account') ?? (typeof body.account === 'string' ? body.account : null) ??
        path.match(/^\/api\/accounts\/(.+)$/)?.[1] ?? null,
    }
    this.requests.push(request)
    const response = this.respond(request, init.signal ?? null)
    this.inFlight.add(response)
    const done = () => { this.inFlight.delete(response) }
    response.then(done, done)
    return response
  }

  private async respond(request: ApiRequest, signal: AbortSignal | null): Promise<Response> {
    signal?.throwIfAborted()
    const answer = this.rules.filter((rule) => rule.matches(request))
      .reduce<Answer>((normal, rule) => () => rule.answer(normal, request), () => this.reply(request))
    const aborted = new Promise<never>((_, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
    })
    const { status, json } = await Promise.race([answer(), aborted])
    return new Response(json, { status, headers: { 'Content-Type': 'application/json' } })
  }

  private reply(request: ApiRequest): Reply {
    const { method, path, body } = request
    if (method === 'GET' && path === '/api/accounts') return ok({ current: this.accounts[0] ?? null, accounts: this.accounts })
    const account = request.account ?? this.accounts[0]
    if (!this.accounts.includes(account)) return failure(409, 'The connected Gmail account changed. Refresh the page.')
    if (method === 'DELETE' && path === `/api/accounts/${account}`) return this.disconnect(account)
    if (method === 'GET' && path === '/api/mailbox') return this.listMail(account, request.params)
    if (method === 'POST' && path === '/api/mailbox/sync') return noContent
    if (method === 'POST' && path === '/api/labels') return this.createLabel(account, String(body.name))
    const [, kind, id, action] = path.match(/^\/api\/(labels|messages)\/([^/]+)(\/labels)?$/) ?? []
    if (method === 'DELETE' && kind === 'labels') return this.deleteLabel(account, id)
    const message = this.mailboxes[account].messages.find((item) => item.id === id)
    if (kind === 'messages' && !message) return failure(502, 'Gmail API request failed (HTTP 404).')
    if (method === 'GET' && message && !action) return ok({ ...message, body: message.snippet, html: null, inline_images: {} })
    if (method === 'PATCH' && message && action) return this.changeLabel(message, String(body.label_id), body.present === true)
    return failure(501, `The fake mail API has no route for ${method} ${path}.`)
  }

  private listMail(account: string, params: URLSearchParams): Reply {
    const labelId = params.get('label_id')
    const query = params.get('q')?.toLowerCase()
    const start = Number(params.get('page_token') ?? 0)
    const labels = [IMPORTANT, ...this.mailboxes[account].labels]
    if (labelId && labelId !== 'STARRED' && !labels.some((label) => label.id === labelId)) {
      return failure(400, 'Invalid mailbox label.')
    }
    const matching = this.mailboxes[account].messages
      .filter((message) => query !== undefined
        ? `${message.sender} ${message.subject} ${message.snippet}`.toLowerCase().includes(query)
        : message.label_ids.includes('INBOX') && (!labelId || message.label_ids.includes(labelId)))
      .sort((a, b) => b.received_at.localeCompare(a.received_at))
    const end = start + PAGE_SIZE
    return ok({ account, labels, messages: matching.slice(start, end), next_page_token: end < matching.length ? String(end) : null })
  }

  private changeLabel(message: Message, labelId: string, present: boolean): Reply {
    if (!message.label_ids.includes('INBOX')) return failure(409, 'This message is not in the inbox.')
    const others = message.label_ids.filter((id) => id !== labelId)
    message.label_ids = present ? [...others, labelId].sort() : others
    message.starred = message.label_ids.includes('STARRED')
    return ok({ id: message.id, account: message.account, label_ids: message.label_ids, starred: message.starred })
  }

  private createLabel(account: string, name: string): Reply {
    if (this.labelNames(account).includes(name)) return failure(409, 'A Gmail label with this name already exists.')
    return ok(this.addLabel(account, name))
  }

  private deleteLabel(account: string, id: string): Reply {
    const mailbox = this.mailboxes[account]
    if (!mailbox.labels.some((label) => label.id === id)) return failure(502, 'Only Gmail user labels can be deleted.')
    mailbox.labels = mailbox.labels.filter((label) => label.id !== id)
    for (const message of mailbox.messages) message.label_ids = message.label_ids.filter((item) => item !== id)
    return noContent
  }

  private disconnect(account: string): Reply {
    this.accounts.splice(this.accounts.indexOf(account), 1)
    return ok({
      disconnected: account, revoked: this.revokeSucceeds, current: this.accounts[0] ?? null, accounts: this.accounts,
    })
  }
}
