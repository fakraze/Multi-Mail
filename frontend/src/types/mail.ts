export type MailMessage = {
  id: string
  account: string
  sender: string
  subject: string
  snippet: string
  received_at: string
  starred: boolean
  label_ids: string[]
}

export type MailLabel = {
  id: string
  name: string
  kind: 'user' | 'system'
  modifiable: boolean
  deletable: boolean
}

export type Mailbox = {
  account: string
  labels: MailLabel[]
  messages: MailMessage[]
  next_page_token: string | null
}

/** A label created or deleted on this page; `label` is null when it was deleted. */
export type LabelEdit = {
  account: string
  id: string
  label: MailLabel | null
}

/** One label name across accounts. Gmail label IDs differ per account, so `ids` is keyed by account. */
export type MergedLabel = {
  name: string
  kind: MailLabel['kind']
  ids: Record<string, string>
}

/** What to list in one account; a search replaces the label filter. */
export type MailRequest = {
  account: string
  labelId?: string
  query?: string
  pageToken?: string
}

export type AccountFailure = { account: string; message: string }

export type MailboxResults = {
  loaded: Mailbox[]
  failures: AccountFailure[]
}

/** Where one account continues: a Gmail page, and the last message of that page that was already shown. */
export type MailPosition = {
  pageToken?: string
  after?: Pick<MailMessage, 'account' | 'id' | 'received_at'>
}

/** Where a page of the list starts in each account. Null has no more mail; a missing account starts at its newest. */
export type MailPositions = Record<string, MailPosition | null>

/** One page of the mail list. `next` is null when no mail is left or an account failed to load. */
export type MergedPage = MailboxResults & {
  messages: MailMessage[]
  next: MailPositions | null
}

/**
 * `html` is untrusted email markup; show it only through `MessageBody`.
 * `inline_images` maps the Content-IDs it refers to onto `data:` image addresses.
 */
export type MessageDetail = MailMessage & { body: string; html: string | null; inline_images: Record<string, string> }

export type MessageLabels = Pick<MailMessage, 'id' | 'account' | 'label_ids' | 'starred'>

export type ConnectedAccounts = {
  current: string | null
  accounts: string[]
}

/** `accounts` is null when the account was removed but the remaining ones could not be read. */
export type DisconnectedAccount = {
  disconnected: string
  revoked: boolean
  current: string | null
  accounts: string[] | null
}
