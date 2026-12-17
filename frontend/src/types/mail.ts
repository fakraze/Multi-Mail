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

/** What to list in each active account; a search replaces the label filter. */
export type MailView = {
  labelId?: string
  query?: string
  pageToken?: string
}

export type MailboxResults = {
  loaded: Mailbox[]
  failures: { account: string; message: string }[]
}

export type MessageDetail = MailMessage & { body: string }

export type MessageLabels = Pick<MailMessage, 'id' | 'account' | 'label_ids' | 'starred'>

export type ConnectedAccounts = {
  current: string | null
  accounts: string[]
}

export type DisconnectedAccount = ConnectedAccounts & {
  disconnected: string
  revoked: boolean
}
