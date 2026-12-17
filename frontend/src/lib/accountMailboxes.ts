import type { Mailbox, MailLabel, MailMessage } from '@/types/mail'

/** One Gmail page per account always holds the newest messages of a merged list up to this length. */
export const MERGED_LIMIT = 50

/** Gmail message IDs are unique only within one account. */
export function messageKey(item: Pick<MailMessage, 'account' | 'id'>): string {
  return `${item.account}:${item.id}`
}

export function mergeNewest(mailboxes: Mailbox[]): MailMessage[] {
  if (mailboxes.length === 1) return mailboxes[0].messages
  return mailboxes.flatMap((mailbox) => mailbox.messages)
    .sort((a, b) => Date.parse(b.received_at) - Date.parse(a.received_at))
    .slice(0, MERGED_LIMIT)
}

export function hasOlderMail(mailboxes: Mailbox[]): boolean {
  return mailboxes.some((mailbox) => mailbox.next_page_token !== null) ||
    mailboxes.reduce((total, mailbox) => total + mailbox.messages.length, 0) > MERGED_LIMIT
}

/** User labels exist in one account only, so a mixed selection can share just the system labels. */
export function bulkEditableLabels(messages: MailMessage[], labels: Record<string, MailLabel[]>): MailLabel[] {
  const accounts = [...new Set(messages.map((item) => item.account))]
  const editable = (labels[accounts[0]] ?? []).filter((label) => label.modifiable)
  return accounts.length > 1 ? editable.filter((label) => label.kind === 'system') : editable
}
