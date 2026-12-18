import type { AccountFailure, LabelEdit, Mailbox, MailLabel, MailMessage, MergedLabel } from '@/types/mail'

/** Gmail message IDs are unique only within one account. */
export function messageKey(item: Pick<MailMessage, 'account' | 'id'>): string {
  return `${item.account}:${item.id}`
}

export function accountFailure(account: string, cause: unknown): AccountFailure {
  return { account, message: cause instanceof Error ? cause.message : 'Could not load Gmail.' }
}

/** A label list read before a label was created or deleted lacks that edit, so apply it again. */
export function withLabelEdits(mailbox: Pick<Mailbox, 'account' | 'labels'>, edits: LabelEdit[]): MailLabel[] {
  return edits.filter((edit) => edit.account === mailbox.account).reduce((labels, { id, label }) => {
    const others = labels.filter((item) => item.id !== id)
    return label ? [...others, label].sort((a, b) => a.name.localeCompare(b.name)) : others
  }, mailbox.labels)
}

/** Labels of the given accounts, with the same name in several accounts shown as one. */
export function mergeLabels(accounts: string[], labels: Record<string, MailLabel[]>): MergedLabel[] {
  const merged = new Map<string, MergedLabel>()
  for (const account of accounts) {
    for (const { id, name, kind } of labels[account] ?? []) {
      const key = `${kind}:${name}`
      const label = merged.get(key) ?? { name, kind, ids: {} }
      label.ids[account] = id
      merged.set(key, label)
    }
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** A bulk change needs the label in the account of every selected message. */
export function bulkEditableLabels(messages: MailMessage[], labels: Record<string, MailLabel[]>): MergedLabel[] {
  const accounts = [...new Set(messages.map((item) => item.account))]
  const editable = Object.fromEntries(accounts.map((account) =>
    [account, (labels[account] ?? []).filter((label) => label.modifiable)]))
  return mergeLabels(accounts, editable).filter((label) => accounts.every((account) => account in label.ids))
}
