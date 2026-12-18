import { accountFailure } from '@/lib/accountMailboxes'
import type { AccountFailure, ConnectedAccounts, DisconnectedAccount, Mailbox, MailboxResults, MailLabel, MailMessage, MailRequest, MessageDetail, MessageLabels } from '@/types/mail'

const backendBaseUrl = (import.meta.env.VITE_BACKEND_URL || 'http://127.0.0.1:8000').replace(/\/$/, '')

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMessage(value: unknown): value is MailMessage {
  return isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.account === 'string' &&
    typeof value.sender === 'string' &&
    typeof value.subject === 'string' &&
    typeof value.snippet === 'string' &&
    typeof value.received_at === 'string' &&
    typeof value.starred === 'boolean' &&
    Array.isArray(value.label_ids) && value.label_ids.every((id: unknown) => typeof id === 'string')
}

function isImageMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((address) =>
    typeof address === 'string' && address.startsWith('data:image/'))
}

async function request(path: string, signal?: AbortSignal, body?: object, method?: 'PATCH' | 'POST' | 'DELETE'): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(`${backendBaseUrl}${path}`, {
      signal,
      method: method ?? (body ? 'PATCH' : 'GET'),
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new Error('Cannot reach the mail backend. Check that it is running.', { cause: error })
  }
  const data: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const detail = isRecord(data) && typeof data.detail === 'string' ? data.detail : 'Gmail request failed.'
    throw new Error(detail)
  }
  return data
}

function viewParams(view: Partial<MailRequest>): string {
  const params = new URLSearchParams()
  if (view.account !== undefined) params.set('account', view.account)
  if (view.query !== undefined) params.set('q', view.query)
  else if (view.labelId) params.set('label_id', view.labelId)
  if (view.pageToken !== undefined) params.set('page_token', view.pageToken)
  return params.size ? `?${params.toString()}` : ''
}

export async function fetchMailbox(view: Partial<MailRequest>, signal?: AbortSignal): Promise<Mailbox> {
  const data = await request(`/api/mailbox${viewParams(view)}`, signal)
  if (!isRecord(data) || typeof data.account !== 'string' || (view.account !== undefined && data.account !== view.account) ||
    !Array.isArray(data.labels) || !data.labels.every((label: unknown) =>
      isRecord(label) && typeof label.id === 'string' && typeof label.name === 'string' &&
      (label.kind === 'user' || label.kind === 'system') &&
      typeof label.modifiable === 'boolean' && typeof label.deletable === 'boolean') ||
    !Array.isArray(data.messages) || data.messages.length > 50 || !data.messages.every(isMessage) ||
    !(data.next_page_token === null || (typeof data.next_page_token === 'string' && data.next_page_token.length > 0))) {
    throw new Error('The mail backend returned invalid inbox data.')
  }
  return { account: data.account, labels: data.labels, messages: data.messages, next_page_token: data.next_page_token }
}

/** Run one request for each account. One account's failure does not discard the others. */
async function forEachAccount<T>(
  requests: MailRequest[], run: (view: MailRequest) => Promise<T>,
): Promise<{ loaded: T[]; failures: AccountFailure[] }> {
  const results = await Promise.allSettled(requests.map(run))
  const loaded: T[] = []
  const failures: AccountFailure[] = []
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') loaded.push(result.value)
    else failures.push(accountFailure(requests[index].account, result.reason))
  })
  return { loaded, failures }
}

export function fetchMailboxes(requests: MailRequest[], signal?: AbortSignal): Promise<MailboxResults> {
  return forEachAccount(requests, (view) => fetchMailbox(view, signal))
}

/** Bring the backend's cached pages up to date with Gmail. Read them with `fetchMailbox` afterwards. */
export async function syncMailboxes(requests: MailRequest[]): Promise<AccountFailure[]> {
  const { failures } = await forEachAccount(requests, (view) =>
    request(`/api/mailbox/sync${viewParams(view)}`, undefined, undefined, 'POST'))
  return failures
}

export async function fetchMessage(messageId: string, account: string, signal?: AbortSignal): Promise<MessageDetail> {
  const data = await request(
    `/api/messages/${encodeURIComponent(messageId)}?account=${encodeURIComponent(account)}`, signal)
  const body = isRecord(data) ? data.body : undefined
  const html = isRecord(data) ? data.html : undefined
  const images = isRecord(data) ? data.inline_images : undefined
  if (!isMessage(data) || typeof body !== 'string' || !(html === null || typeof html === 'string') ||
    !isImageMap(images)) {
    throw new Error('The mail backend returned invalid message data.')
  }
  return { ...data, body, html, inline_images: images }
}

export async function setMessageLabel(
  messageId: string, account: string, labelId: string, present: boolean,
): Promise<MessageLabels> {
  const data = await request(`/api/messages/${encodeURIComponent(messageId)}/labels`, undefined, {
    account, label_id: labelId, present,
  })
  if (!isRecord(data) || data.id !== messageId || data.account !== account ||
    typeof data.starred !== 'boolean' || !Array.isArray(data.label_ids) ||
    !data.label_ids.every((id: unknown) => typeof id === 'string')) {
    throw new Error('The mail backend returned invalid label data.')
  }
  return { id: messageId, account, starred: data.starred, label_ids: data.label_ids }
}

export async function createGmailLabel(account: string, name: string): Promise<MailLabel> {
  const data = await request('/api/labels', undefined, { account, name }, 'POST')
  if (!isRecord(data) || typeof data.id !== 'string' || typeof data.name !== 'string' ||
    data.kind !== 'user' || data.modifiable !== true || data.deletable !== true) {
    throw new Error('The mail backend returned invalid label data.')
  }
  return { id: data.id, name: data.name, kind: 'user', modifiable: true, deletable: true }
}

export async function deleteGmailLabel(account: string, labelId: string): Promise<void> {
  await request(`/api/labels/${encodeURIComponent(labelId)}?account=${encodeURIComponent(account)}`, undefined, undefined, 'DELETE')
}

async function fetchConnectedAccounts(signal?: AbortSignal): Promise<ConnectedAccounts> {
  const data = await request('/api/accounts', signal)
  if (!isRecord(data) || !(data.current === null || typeof data.current === 'string') ||
    !Array.isArray(data.accounts) || !data.accounts.every((account: unknown) => typeof account === 'string')) {
    throw new Error('The mail backend returned invalid account data.')
  }
  return { current: data.current, accounts: data.accounts }
}

export async function connectedAddresses(signal?: AbortSignal): Promise<string[]> {
  const { accounts } = await fetchConnectedAccounts(signal)
  // With nothing stored, a mailbox read imports a legacy local grant or explains how to connect.
  return accounts.length > 0 ? accounts : [(await fetchMailbox({}, signal)).account]
}

export async function disconnectAccount(account: string): Promise<DisconnectedAccount> {
  const data = await request(`/api/accounts/${encodeURIComponent(account)}`, undefined, undefined, 'DELETE')
  if (!isRecord(data) || data.disconnected !== account || typeof data.revoked !== 'boolean' ||
    !(data.current === null || typeof data.current === 'string') ||
    !(data.accounts === null ||
      (Array.isArray(data.accounts) && data.accounts.every((item: unknown) => typeof item === 'string')))) {
    throw new Error('The mail backend returned invalid account data.')
  }
  return { disconnected: account, revoked: data.revoked, current: data.current, accounts: data.accounts }
}
