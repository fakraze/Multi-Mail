import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Inbox, Plus, RefreshCw, Search, Star, Tag, Trash2 } from 'lucide-react'

import AccountList from '@/components/AccountList'
import MessageBody from '@/components/MessageBody'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import SearchHighlight from '@/components/SearchHighlight'
import { bulkEditableLabels, mergeLabels, messageKey, withLabelEdits } from '@/lib/accountMailboxes'
import { readHiddenAccounts, saveHiddenAccounts } from '@/lib/hiddenAccounts'
import { loadMergedPage, withKeptRows } from '@/lib/mergedPages'
import { searchHighlightTerms } from '@/lib/searchHighlight'
import { connectedAddresses, createGmailLabel, deleteGmailLabel, disconnectAccount, fetchMailbox, fetchMailboxes, fetchMessage, setMessageLabel, syncMailboxes } from '@/services/mailbox'
import type { AccountFailure, LabelEdit, Mailbox, MailLabel, MailMessage, MailPositions, MailRequest, MergedLabel, MergedPage, MessageDetail, MessageLabels } from '@/types/mail'

import '../App.css'

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

function formatListTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const today = new Date()
  const isToday = date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() && date.getDate() === today.getDate()
  return isToday
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString()
}

type PendingLabelChange = { labelId: string; present: boolean; resolve: (success: boolean) => void }
type MessageChangeQueue = { base: MessageLabels; pending: PendingLabelChange[]; processing: boolean; preserveInView: boolean }

function applyPendingLabels(base: MessageLabels, pending: PendingLabelChange[]): MessageLabels {
  const labelIds = new Set(base.label_ids)
  for (const change of pending) {
    if (change.present) labelIds.add(change.labelId)
    else labelIds.delete(change.labelId)
  }
  return { ...base, label_ids: [...labelIds], starred: labelIds.has('STARRED') }
}

type LabelOverrides = Map<string, MessageLabels>

function withLabelOverride<T extends MailMessage>(item: T, overrides: LabelOverrides): T {
  const labels = overrides.get(messageKey(item))
  return labels ? { ...item, label_ids: labels.label_ids, starred: labels.starred } : item
}

/** The page to load: the accounts and filter, and where the page starts in each account. */
type PageRequest = { number: number; view: MailRequest[]; start: MailPositions }

/** The page on screen. `view` is the serialized view it was loaded for, and `accounts` are those that loaded. */
type ShownPage = {
  number: number
  view: string
  accounts: string[]
  messages: MailMessage[]
  next: MailPositions | null
  waitingFor: string[]
}

type Notice = { title: string; description: string }

/** A user label is opened by name, because its Gmail ID differs in each account. */
type Folder = { kind: 'system'; id: 'INBOX' | 'STARRED' | 'IMPORTANT' } | { kind: 'user'; name: string }
type AccountLabels = Record<string, MailLabel[]>

const INBOX: Folder = { kind: 'system', id: 'INBOX' }
const STARRED: Folder = { kind: 'system', id: 'STARRED' }
const IMPORTANT: Folder = { kind: 'system', id: 'IMPORTANT' }

function sameFolder(a: Folder, b: Folder): boolean {
  return a.kind === 'user' ? b.kind === 'user' && a.name === b.name : b.kind === 'system' && a.id === b.id
}

/** The folder's Gmail label ID in one account, or undefined when that account does not have it. */
function folderLabelId(folder: Folder, account: string, labels: AccountLabels): string | undefined {
  return folder.kind === 'system' ? folder.id
    : labels[account]?.find((label) => label.kind === 'user' && label.name === folder.name)?.id
}

function accountsInView(folder: Folder, query: string | null, activeAccounts: string[], labels: AccountLabels): string[] {
  return query === null
    ? activeAccounts.filter((account) => folderLabelId(folder, account, labels) !== undefined)
    : activeAccounts
}

function failureText(failures: AccountFailure[], nameAccounts: boolean): string | null {
  if (failures.length === 0) return null
  return failures.map(({ account, message }) => nameAccounts ? `${account}: ${message}` : message).join(' ')
}

function MainMailPage({ onConnect, onAllDisconnected }: { onConnect: () => void; onAllDisconnected: () => void }) {
  const [accounts, setAccounts] = useState<string[]>([])
  const [activeAccounts, setActiveAccounts] = useState<string[]>([])
  const [shownPage, setShownPage] = useState<ShownPage | null>(null)
  const [accountLabels, setAccountLabels] = useState<AccountLabels>({})
  const [openedMessage, setMessage] = useState<MessageDetail | null>(null)
  const [folder, setFolder] = useState<Folder>(INBOX)
  const [searchText, setSearchText] = useState('')
  const [activeQuery, setActiveQuery] = useState<string | null>(null)
  const [displayedQuery, setDisplayedQuery] = useState<string | null>(null)
  const [labelTarget, setLabelTarget] = useState<MailMessage | null>(null)
  const [createLabelOpen, setCreateLabelOpen] = useState(false)
  const [newLabelName, setNewLabelName] = useState('')
  const [newLabelAccount, setNewLabelAccount] = useState('')
  const [createLabelError, setCreateLabelError] = useState<string | null>(null)
  const [creatingLabel, setCreatingLabel] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<MergedLabel | null>(null)
  const [deletingLabel, setDeletingLabel] = useState(false)
  const [deleteLabelError, setDeleteLabelError] = useState<string | null>(null)
  const messageQueues = useRef(new Map<string, MessageChangeQueue>())
  const labelOverrides = useRef<LabelOverrides>(new Map())
  const labelRevision = useRef(0)
  const labelEdits = useRef<LabelEdit[]>([])
  const [selectedKeys, setSelectedKeys] = useState<string[]>([])
  const [bulkPendingCount, setBulkPendingCount] = useState(0)
  const [labelsExpanded, setLabelsExpanded] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [leaveAfterNotice, setLeaveAfterNotice] = useState(false)
  const [disconnectTarget, setDisconnectTarget] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState(false)
  const [disconnectError, setDisconnectError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [messageLoading, setMessageLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Where each page up to the requested one starts; page 1 starts at every account's newest mail.
  const [pageStarts, setPageStarts] = useState<MailPositions[]>([{}])
  const [loadRevision, setLoadRevision] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const [syncCycle, setSyncCycle] = useState(0)
  const syncTask = useRef<Promise<void> | null>(null)
  const viewAccounts = accountsInView(folder, activeQuery, activeAccounts, accountLabels)
  const viewAccountsKey = viewAccounts.join('\n')
  const view = viewAccounts.map((account): MailRequest => {
    const labelId = folderLabelId(folder, account, accountLabels)
    return {
      account,
      labelId: activeQuery !== null || labelId === 'INBOX' ? undefined : labelId,
      query: activeQuery ?? undefined,
    }
  })
  const viewKey = JSON.stringify(view)
  const [pagedViewKey, setPagedViewKey] = useState(viewKey)
  const pageRequest: PageRequest = { number: pageStarts.length, view, start: pageStarts[pageStarts.length - 1] }
  const pageKey = JSON.stringify(pageRequest)
  // An account that was hidden since the page loaded has no known labels yet.
  const unknownLabelsKey = folder.kind === 'user' && activeQuery === null
    ? activeAccounts.filter((account) => !(account in accountLabels)).join('\n') : ''
  const pageKeyRef = useRef(pageKey)

  useEffect(() => { pageKeyRef.current = pageKey }, [pageKey])

  // The open label is gone: deleted, renamed in Gmail, or only in accounts that are now hidden.
  if (folder.kind === 'user' && activeQuery === null && activeAccounts.length > 0 &&
      viewAccounts.length === 0 && unknownLabelsKey === '') {
    setFolder(INBOX)
    setMessage(null)
    setSelectedKeys([])
  }

  // Positions belong to one set of accounts and one filter, so any other view starts at page 1.
  if (pagedViewKey !== viewKey) {
    setPagedViewKey(viewKey)
    setPageStarts([{}])
    setLoading(view.length > 0)
  }

  const message = openedMessage && activeAccounts.includes(openedMessage.account) ? openedMessage : null
  const displayedPage = shownPage?.accounts.some((account) => activeAccounts.includes(account)) ? shownPage : null
  const visibleMessages = (shownPage?.messages ?? []).filter((item) => activeAccounts.includes(item.account))
  // After a view failed to load, the rows on screen still belong to the previous one.
  const pagingUnavailable = loading || displayedPage?.view !== viewKey
  const highlightTerms = displayedQuery ? searchHighlightTerms(displayedQuery) : []
  const userLabels = mergeLabels(activeAccounts, accountLabels).filter((label) => label.kind === 'user')
  const editableLabels = labelTarget ? (accountLabels[labelTarget.account] ?? []).filter((label) => label.modifiable) : []
  const appliedLabels = editableLabels.filter((label) => labelTarget?.label_ids.includes(label.id))
  const allSelected = visibleMessages.length > 0 && visibleMessages.every((item) => selectedKeys.includes(messageKey(item)))
  const selectedMessages = visibleMessages.filter((item) => selectedKeys.includes(messageKey(item)))
  const someSelected = selectedMessages.length > 0
  const bulkLabels = bulkEditableLabels(selectedMessages, accountLabels)
  const selectionOutsideInbox = selectedMessages.some((item) => !item.label_ids.includes('INBOX'))
  const bulkUnavailable = loading || selectionOutsideInbox
  const showBulkActions = !message && selectedMessages.length > 0
  const bulkStatus = bulkPendingCount > 0 ? 'Updating…' : selectionOutsideInbox ? 'Only inbox messages can be changed.' : ''

  /** Show loaded label lists, keeping labels created or deleted since `editCount` was read at the request's start. */
  function storeLabels(loaded: Mailbox[], editCount: number) {
    const newer = labelEdits.current.slice(editCount)
    setAccountLabels((current) => ({
      ...current, ...Object.fromEntries(loaded.map((mailbox) => [mailbox.account, withLabelEdits(mailbox, newer)])),
    }))
  }

  function applyLabelEdit(edit: LabelEdit) {
    labelEdits.current.push(edit)
    setAccountLabels((current) => ({
      ...current, [edit.account]: withLabelEdits({ account: edit.account, labels: current[edit.account] ?? [] }, [edit]),
    }))
  }

  function updateVisibleMessage(labels: MessageLabels, removeFromFilter = false) {
    const update = <T extends MailMessage>(item: T): T => item.id === labels.id && item.account === labels.account
      ? { ...item, label_ids: labels.label_ids, starred: labels.starred }
      : item
    const folderId = folderLabelId(folder, labels.account, accountLabels)
    const filtered = removeFromFilter && activeQuery === null && folderId !== undefined && folderId !== 'INBOX'
    setShownPage((current) => current && {
      ...current,
      messages: current.messages.map(update).filter((item) =>
        !filtered || item.account !== labels.account || item.label_ids.includes(folderId)),
    })
    setMessage((current) => current ? update(current) : null)
    setLabelTarget((current) => current ? update(current) : null)
  }

  /** Show a loaded page. When no account loaded, the previous rows stay. */
  function showPage({ number, view }: PageRequest, result: MergedPage) {
    if (result.loaded.length === 0) return
    const viewKey = JSON.stringify(view)
    const failed = result.failures.map((failure) => failure.account)
    const messages = result.messages.map((item) => withLabelOverride(item, labelOverrides.current))
    setDisplayedQuery(view[0].query ?? null)
    setShownPage((current) => ({
      number,
      view: viewKey,
      accounts: result.loaded.map((mailbox) => mailbox.account),
      // Refreshing a page keeps the rows of an account that failed.
      messages: withKeptRows(messages, current?.view === viewKey && current.number === number
        ? current.messages.filter((item) => failed.includes(item.account)) : []),
      next: result.next,
      waitingFor: failed,
    }))
  }

  function reload() {
    setLoading(viewAccounts.length > 0)
    setError(null)
    setMessage(null)
    setSelectedKeys([])
    setPageStarts([{}])
    setLoadRevision((current) => current + 1)
  }

  /** Apply a new set of connected and active accounts, reloading only when the accounts in view change. */
  function showAccounts(nextAccounts: string[], nextActive: string[]) {
    const nextView = accountsInView(folder, activeQuery, nextActive, accountLabels)
    saveHiddenAccounts(nextAccounts.filter((account) => !nextActive.includes(account)))
    setAccounts(nextAccounts)
    setActiveAccounts(nextActive)
    setShownPage((current) => current?.accounts.some((account) => nextAccounts.includes(account)) ? current : null)
    setSelectedKeys((current) => current.filter((key) => nextActive.some((account) => key.startsWith(`${account}:`))))
    setMessage((current) => current && nextActive.includes(current.account) ? current : null)
    if (nextView.join('\n') !== viewAccountsKey) setError(null)
  }

  function toggleAccount(account: string, active: boolean) {
    showAccounts(accounts, accounts.filter((item) => item === account ? active : activeAccounts.includes(item)))
  }

  async function refreshMail(manual: boolean) {
    if (viewAccounts.length === 0) return
    if (manual) {
      setSyncCycle((current) => current + 1)
      setSyncing(true)
    }
    if (syncTask.current) {
      try { await syncTask.current } finally { if (manual) setSyncing(false) }
      return
    }
    const originalLabelRevision = labelRevision.current
    const editCount = labelEdits.current.length
    const task = (async () => {
      const syncFailures = await syncMailboxes(view.map((request) =>
        ({ ...request, pageToken: pageRequest.start[request.account]?.pageToken })))
      if (pageKeyRef.current !== pageKey) return
      // A sync names one Gmail page and can expire the others, so read every Gmail page of this list page again.
      const result = await loadMergedPage(view, pageRequest.start, (request) => fetchMailbox(request))
      if (pageKeyRef.current !== pageKey) return
      const unsynced = syncFailures.map((failure) => failure.account)
      if (labelRevision.current === originalLabelRevision && messageQueues.current.size === 0) {
        for (const [key, { account }] of labelOverrides.current) {
          if (!unsynced.includes(account)) labelOverrides.current.delete(key)
        }
      }
      storeLabels(result.loaded, editCount)
      showPage(pageRequest, result)
      setError(failureText([
        ...syncFailures, ...result.failures.filter((failure) => !unsynced.includes(failure.account)),
      ], view.length > 1))
    })()
    syncTask.current = task
    try { await task } finally {
      syncTask.current = null
      if (manual) setSyncing(false)
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => { void refreshMail(false) }, 60_000)
    return () => window.clearInterval(timer)
  // The timer resets on manual refresh and when the requested page changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncCycle, pageKey])

  useEffect(() => {
    const controller = new AbortController()
    connectedAddresses(controller.signal)
      .then((addresses) => {
        if (controller.signal.aborted) return
        setAccounts(addresses)
        const hidden = readHiddenAccounts()
        const active = addresses.filter((account) => !hidden.includes(account))
        setActiveAccounts(active)
        if (active.length === 0) setLoading(false)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : 'Could not read connected accounts.')
        setLoading(false)
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const requested = JSON.parse(pageKey) as PageRequest
    if (requested.view.length === 0) return
    const controller = new AbortController()
    const editCount = labelEdits.current.length
    void loadMergedPage(requested.view, requested.start, (request) => fetchMailbox(request, controller.signal))
      .then((result) => {
        if (controller.signal.aborted) return
        storeLabels(result.loaded, editCount)
        showPage(requested, result)
        setError(failureText(result.failures, requested.view.length > 1))
        setLoading(false)
      })
    return () => controller.abort()
  }, [pageKey, loadRevision])

  useEffect(() => {
    if (!unknownLabelsKey) return
    const controller = new AbortController()
    const editCount = labelEdits.current.length
    void fetchMailboxes(unknownLabelsKey.split('\n').map((account) => ({ account })), controller.signal)
      .then(({ loaded, failures }) => {
        if (controller.signal.aborted) return
        storeLabels(loaded, editCount)
        if (failures.length === 0) return
        setAccountLabels((current) => ({ ...Object.fromEntries(failures.map(({ account }) => [account, []])), ...current }))
        setError(failureText(failures, true))
      })
    return () => controller.abort()
  }, [unknownLabelsKey])

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const query = searchText.trim() ? searchText : null
    setMessage(null)
    setSelectedKeys([])
    setError(null)
    setLoading(true)
    if (query === activeQuery && (query !== null || sameFolder(folder, INBOX))) {
      reload()
      return
    }
    if (query === null) setFolder(INBOX)
    setActiveQuery(query)
  }

  function selectFolder(nextFolder: Folder) {
    if (sameFolder(nextFolder, folder) && activeQuery === null) {
      setMessage(null)
      setSelectedKeys([])
      void refreshMail(true)
      return
    }
    setFolder(nextFolder)
    setActiveQuery(null)
    setSearchText('')
    setMessage(null)
    setSelectedKeys([])
    setError(null)
  }

  function changePage(nextPage: number) {
    if (pagingUnavailable || !displayedPage || nextPage < 1) return
    if (nextPage > displayedPage.number) {
      const { number, next } = displayedPage
      if (!next) return
      setPageStarts((current) => [...current.slice(0, number), next])
    } else {
      setPageStarts((current) => current.slice(0, nextPage))
    }
    // Also load again when this page was already requested but failed.
    setLoadRevision((current) => current + 1)
    setMessage(null)
    setSelectedKeys([])
    setError(null)
    setLoading(true)
  }

  function changeLabel(item: MailMessage, labelId: string, present: boolean,
    preserveInView = false, startNow = true): Promise<boolean> {
    const key = messageKey(item)
    let queue = messageQueues.current.get(key)
    if (!queue) {
      queue = { base: { id: item.id, account: item.account,
        label_ids: [...item.label_ids], starred: item.starred }, pending: [], processing: false, preserveInView }
      messageQueues.current.set(key, queue)
    }
    if (preserveInView) queue.preserveInView = true
    const result = new Promise<boolean>((resolve) => queue.pending.push({ labelId, present, resolve }))
    labelRevision.current += 1
    setError(null)
    const optimistic = applyPendingLabels(queue.base, queue.pending)
    labelOverrides.current.set(key, optimistic)
    updateVisibleMessage(optimistic)
    if (startNow && !queue.processing) void processMessageChanges(key, queue)
    return result
  }

  async function processMessageChanges(key: string, queue: MessageChangeQueue) {
    queue.processing = true
    const { id, account } = queue.base
    while (queue.pending.length > 0) {
      const change = queue.pending[0]
      let success = false
      try {
        queue.base = await setMessageLabel(id, account, change.labelId, change.present)
        success = true
      } catch (cause) {
        // A request can fail after Gmail applied it. Read Gmail once; its state decides the outcome.
        try {
          const current = await fetchMessage(id, account)
          if (current.account === account) {
            queue.base = { id: current.id, account: current.account,
              label_ids: current.label_ids, starred: current.starred }
            success = current.label_ids.includes(change.labelId) === change.present
          }
        } catch {
          // Keep the last confirmed state until a later sync.
        }
        if (!success) setError(cause instanceof Error ? cause.message : 'Could not change the Gmail label.')
      }
      queue.pending.shift()
      labelRevision.current += 1
      const displayed = applyPendingLabels(queue.base, queue.pending)
      labelOverrides.current.set(key, displayed)
      updateVisibleMessage(displayed, queue.pending.length === 0 && !queue.preserveInView)
      change.resolve(success)
    }
    messageQueues.current.delete(key)
    queue.processing = false
  }

  function applyBulkChange(labelIdFor: (account: string) => string, present: boolean) {
    if (selectedMessages.length === 0 || bulkUnavailable) return
    const targets = [...selectedMessages]
    // Queue every optimistic edit before waiting for any Gmail response.
    const results = targets.map((item) => changeLabel(item, labelIdFor(item.account), present, true, false))
    setBulkPendingCount((count) => count + 1)
    setError(null)
    void (async () => {
      let failures = 0
      try {
        for (const [index, item] of targets.entries()) {
          const key = messageKey(item)
          const queue = messageQueues.current.get(key)
          if (queue && !queue.processing) void processMessageChanges(key, queue)
          if (!await results[index]) failures += 1
        }
        if (failures > 0) setError(`Could not update ${failures} of ${targets.length} selected messages. Check their current Gmail state and try again.`)
      } finally {
        setBulkPendingCount((count) => count - 1)
      }
    })()
  }

  async function submitNewLabel(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const account = newLabelAccount
    if (!activeAccounts.includes(account) || creatingLabel || !newLabelName.trim()) return
    setCreatingLabel(true)
    setCreateLabelError(null)
    try {
      const label = await createGmailLabel(account, newLabelName.trim())
      applyLabelEdit({ account, id: label.id, label })
      setLabelsExpanded(true)
      setCreateLabelOpen(false)
      setNewLabelName('')
    } catch (cause) {
      setCreateLabelError(cause instanceof Error ? cause.message : 'Could not create the Gmail label.')
    } finally {
      setCreatingLabel(false)
    }
  }

  /** Delete the label in every shown account that has it; accounts that fail stay in the dialog. */
  async function confirmDeleteLabel() {
    if (!deleteTarget || deletingLabel) return
    setDeletingLabel(true)
    setDeleteLabelError(null)
    const failed: Record<string, string> = {}
    const failures: AccountFailure[] = []
    for (const [account, deletedId] of Object.entries(deleteTarget.ids)) {
      try {
        await deleteGmailLabel(account, deletedId)
        removeLabel(account, deletedId)
      } catch (cause) {
        failed[account] = deletedId
        failures.push({ account, message: cause instanceof Error ? cause.message : 'Could not delete the Gmail label.' })
      }
    }
    setDeleteTarget(failures.length > 0 ? { ...deleteTarget, ids: failed } : null)
    setDeleteLabelError(failureText(failures, true))
    setDeletingLabel(false)
  }

  function removeLabel(account: string, deletedId: string) {
    const withoutLabel = <T extends MailMessage>(mail: T): T => mail.account === account
      ? { ...mail, label_ids: mail.label_ids.filter((id) => id !== deletedId) }
      : mail
    applyLabelEdit({ account, id: deletedId, label: null })
    setShownPage((current) => current && { ...current, messages: current.messages.map(withoutLabel) })
    setMessage((current) => current && withoutLabel(current))
  }

  async function confirmDisconnect() {
    if (!disconnectTarget || disconnecting) return
    setDisconnecting(true)
    setDisconnectError(null)
    try {
      const result = await disconnectAccount(disconnectTarget)
      setDisconnectTarget(null)
      const revokeNotice: Notice | null = result.revoked ? null : {
        title: `Disconnected ${result.disconnected}`,
        description: 'The account was removed from Multi Mail, but Google access could not be revoked. ' +
          'You can remove Multi Mail from the third-party connections in that Google Account.',
      }
      const remaining = result.accounts ?? accounts.filter((account) => account !== result.disconnected)
      if (remaining.length === 0) {
        saveHiddenAccounts([])
        if (revokeNotice) {
          setLeaveAfterNotice(true)
          setNotice(revokeNotice)
        } else {
          onAllDisconnected()
        }
        return
      }
      if (revokeNotice) setNotice(revokeNotice)
      const stillActive = activeAccounts.filter((account) => remaining.includes(account))
      showAccounts(remaining, stillActive.length > 0 ? stillActive : [result.current ?? remaining[0]])
    } catch (cause) {
      setDisconnectError(cause instanceof Error ? cause.message : 'Could not disconnect the Gmail account.')
    } finally {
      setDisconnecting(false)
    }
  }

  function openDisconnect(account: string) {
    setDisconnectError(null)
    setDisconnectTarget(account)
  }

  function closeNotice() {
    setNotice(null)
    if (leaveAfterNotice) onAllDisconnected()
  }

  async function openMessage(item: MailMessage) {
    setMessageLoading(true)
    setError(null)
    try {
      setMessage(withLabelOverride(await fetchMessage(item.id, item.account), labelOverrides.current))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open the message.')
    } finally {
      setMessageLoading(false)
    }
  }

  return (
    <main className="app-shell">
      <section className="mail-frame" aria-label="Main mail page">
        <aside className="mail-sidebar">
          <h1><button type="button" className="mail-home-button" onClick={() => selectFolder(INBOX)}>Multi Mail</button></h1>
          <Button className="connect-button" onClick={onConnect}>Connect Gmail</Button>
          <nav className="mail-navigation" aria-label="Mail folders">
            <button type="button" className="navigation-item" aria-current={sameFolder(folder, INBOX) ? 'page' : undefined} onClick={() => selectFolder(INBOX)}>
              <Inbox aria-hidden="true" size={20} /> Inbox
            </button>
            <button type="button" className="navigation-item" aria-current={sameFolder(folder, STARRED) ? 'page' : undefined} onClick={() => selectFolder(STARRED)}>
              <Star aria-hidden="true" size={20} /> Starred
            </button>
            <button type="button" className="navigation-item" aria-current={sameFolder(folder, IMPORTANT) ? 'page' : undefined}
              onClick={() => selectFolder(IMPORTANT)}>
              <Tag aria-hidden="true" size={20} /> Important
            </button>
            <div className="label-navigation-heading">
              <button
                type="button"
                className="navigation-item"
                aria-expanded={labelsExpanded}
                aria-controls="mail-labels"
                onClick={() => setLabelsExpanded((expanded) => !expanded)}
              >
                <Tag aria-hidden="true" size={20} /> Labels
                <ChevronDown className="navigation-chevron" aria-hidden="true" size={16} />
              </button>
              <Button variant="ghost" size="icon" className="label-create-button"
                aria-label="Create Gmail label" disabled={activeAccounts.length === 0}
                onClick={() => { setNewLabelName(''); setNewLabelAccount(viewAccounts[0] ?? activeAccounts[0]); setCreateLabelError(null); setCreateLabelOpen(true) }}>
                <Plus aria-hidden="true" size={16} />
              </Button>
            </div>
            {labelsExpanded && (
              <div className="label-navigation" id="mail-labels">
                {userLabels.map((label) => {
                  const owners = Object.keys(label.ids)
                  return (
                    <div className="label-row" key={label.name}>
                      <button
                        type="button"
                        className="navigation-item label-item"
                        title={activeAccounts.length > 1 ? `${label.name} (${owners.join(', ')})` : label.name}
                        aria-current={sameFolder(folder, { kind: 'user', name: label.name }) ? 'page' : undefined}
                        onClick={() => selectFolder({ kind: 'user', name: label.name })}
                      >
                        <span className="label-name">{label.name}</span>
                        {activeAccounts.length > 1 && (
                          <span className="label-account">
                            {owners.length > 1 ? `${owners.length} accounts` : owners[0].split('@', 1)[0]}
                          </span>
                        )}
                      </button>
                      <Button variant="ghost" size="icon" className="label-delete-button"
                        aria-label={`Delete label ${label.name} from ${owners.join(' and ')}`}
                        onClick={() => { setDeleteLabelError(null); setDeleteTarget(label) }}>
                        <Trash2 aria-hidden="true" size={16} />
                      </Button>
                    </div>
                  )
                })}
                {displayedPage && userLabels.length === 0 && <span className="label-empty">No custom labels</span>}
              </div>
            )}
          </nav>
          <Separator />
          <AccountList accounts={accounts} activeAccounts={activeAccounts}
            onToggle={toggleAccount} onDisconnect={openDisconnect} onConnect={onConnect} />
        </aside>

        <section className="mail-panel" aria-label="Mail">
          <div className="mail-toolbar">
            {message ? (
              <Button variant="ghost" size="icon" aria-label="Back to inbox" onClick={() => setMessage(null)}>
                <ArrowLeft aria-hidden="true" size={20} />
              </Button>
            ) : (
              <Checkbox
                checked={allSelected ? true : someSelected ? 'indeterminate' : false}
                onCheckedChange={(checked) =>
                  setSelectedKeys((current) => checked === true
                    ? [...new Set([...current, ...visibleMessages.map(messageKey)])]
                    : current.filter((key) => !visibleMessages.some((item) => messageKey(item) === key)))
                }
                aria-label="Select all visible emails"
              />
            )}
            <Button variant="ghost" size="icon" aria-label="Refresh mail" disabled={loading || syncing || activeAccounts.length === 0} onClick={() => void refreshMail(true)}>
              <RefreshCw aria-hidden="true" size={20} />
            </Button>
            {(syncing || loading && shownPage) && <span className="sync-status" role="status">Loading</span>}
            <form className="search-wrap" role="search" onSubmit={submitSearch}>
              <button type="submit" aria-label="Search mail" disabled={activeAccounts.length === 0 || loading}>
                <Search aria-hidden="true" size={20} />
              </button>
              <Input
                aria-label="Search Gmail"
                placeholder="Search mail"
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                disabled={activeAccounts.length === 0}
              />
            </form>
            {(showBulkActions || bulkStatus) && <span className="sync-status bulk-status" role="status">{bulkStatus}</span>}
            {showBulkActions && (
              <div className="bulk-actions" aria-label="Bulk mail actions">
                <span className="bulk-count">{selectedMessages.length} selected</span>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" disabled={bulkUnavailable} aria-label="Bulk star actions">
                      <Star aria-hidden="true" size={16} /> Star <ChevronDown aria-hidden="true" size={16} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => void applyBulkChange(() => 'STARRED', true)}>Star selected</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void applyBulkChange(() => 'STARRED', false)}>Unstar selected</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="sm" disabled={bulkUnavailable} aria-label="Bulk label actions">
                      <Tag aria-hidden="true" size={16} /> Label <ChevronDown aria-hidden="true" size={16} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>Add label</DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        {bulkLabels.map((label) => <DropdownMenuItem key={label.name}
                          onSelect={() => void applyBulkChange((account) => label.ids[account], true)}>{label.name}</DropdownMenuItem>)}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>Remove label</DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        {bulkLabels.map((label) => <DropdownMenuItem key={label.name}
                          onSelect={() => void applyBulkChange((account) => label.ids[account], false)}>{label.name}</DropdownMenuItem>)}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    {bulkLabels.length === 0 && <DropdownMenuItem disabled>No editable labels</DropdownMenuItem>}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>


          {/* A new key starts an opened email at its top instead of at the list's scroll position. */}
          <ScrollArea key={message ? messageKey(message) : 'list'} className="message-list">
            {loading && !shownPage && <p className="empty-message" role="status">Loading Gmail mail…</p>}
            {error && <p className="empty-message error-message" role="alert">{error}</p>}
            {!loading && accounts.length === 0 && !error && (
              <div className="empty-message"><p>Connect Gmail to see your inbox.</p><Button onClick={onConnect}>Connect Gmail</Button></div>
            )}
            {accounts.length > 0 && activeAccounts.length === 0 && (
              <p className="empty-message">Select an account to show its mail.</p>
            )}
            {displayedPage && !message && visibleMessages.length === 0 && (
              <p className="empty-message">{activeQuery ? 'No messages match this search.' : 'No messages in this view.'}</p>
            )}
            {!message && visibleMessages.map((item) => (
              <div className="message-row live-message-row" key={messageKey(item)}>
                <div className="message-actions">
                  <Checkbox
                    checked={selectedKeys.includes(messageKey(item))}
                    disabled={loading}
                    onCheckedChange={(checked) => setSelectedKeys((current) => checked === true
                      ? [...new Set([...current, messageKey(item)])]
                      : current.filter((key) => key !== messageKey(item)))}
                    aria-label={`Select ${item.subject}`}
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    className={item.starred ? 'marked-action' : undefined}
                    aria-label={`${item.starred ? 'Unstar' : 'Star'} ${item.subject}`}
                    disabled={loading || !item.label_ids.includes('INBOX')}
                    onClick={() => void changeLabel(item, 'STARRED', !item.starred)}
                  >
                    <Star aria-hidden="true" size={16} fill={item.starred ? 'currentColor' : 'none'} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Labels for ${item.subject}`}
                    disabled={loading || !item.label_ids.includes('INBOX')}
                    onClick={() => setLabelTarget(item)}
                  >
                    <Tag aria-hidden="true" size={16} />
                  </Button>
                </div>
                <button type="button" className="message-open sender" disabled={loading} onClick={() => void openMessage(item)}>
                  <SearchHighlight text={item.sender} terms={highlightTerms} />
                </button>
                <button type="button" className="message-open message-copy" disabled={loading} onClick={() => void openMessage(item)}>
                  <span className="subject"><SearchHighlight text={item.subject} terms={highlightTerms} /></span>
                  <span className="snippet"><SearchHighlight text={item.snippet} terms={highlightTerms} /></span>
                </button>
                <span className="account-chip" title={item.account}>{item.account.split('@', 1)[0]}</span>
                <time className="time" dateTime={item.received_at} title={formatTime(item.received_at)}>
                  {formatListTime(item.received_at)}
                </time>
              </div>
            ))}
            {messageLoading && <p className="empty-message" role="status">Opening message…</p>}
            {message && !messageLoading && (
              <article className="message-detail">
                <h2>{message.subject}</h2>
                <div className="detail-actions">
                  <Button variant="ghost" size="sm" disabled={!message.label_ids.includes('INBOX')}
                    onClick={() => void changeLabel(message, 'STARRED', !message.starred)}>
                    <Star aria-hidden="true" size={16} fill={message.starred ? 'currentColor' : 'none'} />
                    {message.starred ? 'Unstar' : 'Star'}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={!message.label_ids.includes('INBOX')}
                    onClick={() => setLabelTarget(message)}>
                    <Tag aria-hidden="true" size={16} /> Labels
                  </Button>
                </div>
                <p className="message-meta">From: {message.sender}</p>
                <p className="message-meta">Account: {message.account}</p>
                <time className="message-meta" dateTime={message.received_at}>{formatTime(message.received_at)}</time>
                <MessageBody html={message.html} images={message.inline_images} text={message.body} />
              </article>
            )}
          </ScrollArea>
          {displayedPage && !message && (
            <nav className="mail-pagination" aria-label="Mail pages">
              <Button variant="ghost" size="icon" aria-label="Previous page"
                disabled={pagingUnavailable || displayedPage.number === 1}
                onClick={() => changePage(displayedPage.number - 1)}>
                <ChevronLeft aria-hidden="true" size={20} />
              </Button>
              <span aria-current="page">{displayedPage.number}</span>
              <Button variant="ghost" size="icon" aria-label="Next page"
                disabled={pagingUnavailable || !displayedPage.next}
                onClick={() => changePage(displayedPage.number + 1)}>
                <ChevronRight aria-hidden="true" size={20} />
              </Button>
              {!pagingUnavailable && displayedPage.waitingFor.length > 0 && (
                <p>The next page is available after {displayedPage.waitingFor.join(' and ')} loads.</p>
              )}
            </nav>
          )}
        </section>
      </section>

      <Dialog open={notice !== null} onOpenChange={(open) => !open && closeNotice()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{notice?.title}</DialogTitle>
            <DialogDescription>{notice?.description}</DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>
      <Dialog open={disconnectTarget !== null}
        onOpenChange={(open) => !open && !disconnecting && setDisconnectTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect {disconnectTarget}?</DialogTitle>
            <DialogDescription>
              Multi Mail removes this account's saved Google access and cached mail from this computer and asks
              Google to revoke its access. Gmail messages and labels are not changed.
            </DialogDescription>
          </DialogHeader>
          {disconnectError && <p className="error-message" role="alert">{disconnectError}</p>}
          <div className="label-delete-actions">
            <Button variant="outline" disabled={disconnecting} onClick={() => setDisconnectTarget(null)}>Cancel</Button>
            <Button variant="outline" className="label-delete-confirm" disabled={disconnecting}
              onClick={() => void confirmDisconnect()}>
              {disconnecting ? 'Disconnecting…' : 'Disconnect'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={labelTarget !== null} onOpenChange={(open) => !open && setLabelTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Labels for {labelTarget?.subject}</DialogTitle>
            <DialogDescription>Select labels to add or remove in Gmail.</DialogDescription>
          </DialogHeader>
          {error && <p className="error-message" role="alert">{error}</p>}
          {labelTarget && appliedLabels.length === 0 && <p>No labels applied.</p>}
          <div className="label-options">
            {editableLabels.map((label) => (
              <label className="label-option" key={label.id}>
                <Checkbox
                  checked={labelTarget?.label_ids.includes(label.id) ?? false}
                  onCheckedChange={(checked) => {
                    if (labelTarget) void changeLabel(labelTarget, label.id, checked === true)
                  }}
                />
                <span>{label.name}</span>
              </label>
            ))}
            {editableLabels.length === 0 && <p>No editable Gmail labels.</p>}
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={createLabelOpen} onOpenChange={(open) => !open && !creatingLabel && setCreateLabelOpen(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create Gmail label</DialogTitle>
            <DialogDescription>The new label will be available in Gmail and in this sidebar.</DialogDescription>
          </DialogHeader>
          <form className="create-label-form" onSubmit={(event) => void submitNewLabel(event)}>
            <Input aria-label="New label name" placeholder="Label name" value={newLabelName}
              maxLength={225} disabled={creatingLabel}
              onChange={(event) => setNewLabelName(event.target.value)} />
            {activeAccounts.length > 1 && (
              <label className="label-account-choice">
                Account
                <select value={newLabelAccount} disabled={creatingLabel}
                  onChange={(event) => setNewLabelAccount(event.target.value)}>
                  {activeAccounts.map((account) => <option key={account} value={account}>{account}</option>)}
                </select>
              </label>
            )}
            {createLabelError && <p className="error-message" role="alert">{createLabelError}</p>}
            <Button type="submit" disabled={creatingLabel || !newLabelName.trim()}>
              {creatingLabel ? 'Creating…' : 'Create label'}
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && !deletingLabel && setDeleteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete label {deleteTarget?.name}?</DialogTitle>
            <DialogDescription>
              This removes the label from {Object.keys(deleteTarget?.ids ?? {}).join(' and ')} and from every message there that uses it. Messages will not be deleted.
            </DialogDescription>
          </DialogHeader>
          {deleteLabelError && <p className="error-message" role="alert">{deleteLabelError}</p>}
          <div className="label-delete-actions">
            <Button variant="outline" disabled={deletingLabel} onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button variant="outline" className="label-delete-confirm" disabled={deletingLabel} onClick={() => void confirmDeleteLabel()}>
              {deletingLabel ? 'Deleting…' : 'Delete label'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </main>
  )
}

export default MainMailPage
