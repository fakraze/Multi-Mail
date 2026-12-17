import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Inbox, Plus, RefreshCw, Search, Star, Tag, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import SearchHighlight from '@/components/SearchHighlight'
import { searchHighlightTerms } from '@/lib/searchHighlight'
import { createGmailLabel, deleteGmailLabel, disconnectAccount, fetchConnectedAccounts, fetchMailbox, fetchMessage, setMessageLabel, syncMailbox } from '@/services/mailbox'
import type { Mailbox, MailLabel, MailMessage, MessageDetail, MessageLabels } from '@/types/mail'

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

type Notice = { title: string; description: string }

function MainMailPage({ onConnect, onAllDisconnected }: { onConnect: () => void; onAllDisconnected: () => void }) {
  const [mailbox, setMailbox] = useState<Mailbox | null>(null)
  const [message, setMessage] = useState<MessageDetail | null>(null)
  const [folder, setFolder] = useState('INBOX')
  const folderRef = useRef(folder)
  const [searchText, setSearchText] = useState('')
  const [activeQuery, setActiveQuery] = useState<string | null>(null)
  const [displayedQuery, setDisplayedQuery] = useState<string | null>(null)
  const [labelTarget, setLabelTarget] = useState<MailMessage | null>(null)
  const [createLabelOpen, setCreateLabelOpen] = useState(false)
  const [newLabelName, setNewLabelName] = useState('')
  const [createLabelError, setCreateLabelError] = useState<string | null>(null)
  const [creatingLabel, setCreatingLabel] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<MailLabel | null>(null)
  const [deletingLabel, setDeletingLabel] = useState(false)
  const [deleteLabelError, setDeleteLabelError] = useState<string | null>(null)
  const messageQueues = useRef(new Map<string, MessageChangeQueue>())
  const labelOverrides = useRef(new Map<string, MessageLabels>())
  const labelRevision = useRef(0)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [bulkPendingCount, setBulkPendingCount] = useState(0)
  const [accountEnabled, setAccountEnabled] = useState(true)
  const [connectedAccounts, setConnectedAccounts] = useState<string[]>([])
  const [labelsExpanded, setLabelsExpanded] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [leaveAfterNotice, setLeaveAfterNotice] = useState(false)
  const [disconnectTarget, setDisconnectTarget] = useState<string | null>(null)
  const [disconnecting, setDisconnecting] = useState(false)
  const [disconnectError, setDisconnectError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [messageLoading, setMessageLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [loadedPage, setLoadedPage] = useState(1)
  const [pageTokens, setPageTokens] = useState<(string | null)[]>([null])
  const [loadRevision, setLoadRevision] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const [syncCycle, setSyncCycle] = useState(0)
  const syncTask = useRef<Promise<void> | null>(null)
  const requestedPageToken = pageTokens[page - 1] ?? undefined
  const viewKey = `${folder}:${activeQuery ?? ''}:${page}:${requestedPageToken ?? ''}`
  const viewKeyRef = useRef(viewKey)

  useEffect(() => { viewKeyRef.current = viewKey }, [viewKey])

  const visibleMessages = mailbox && accountEnabled ? mailbox.messages : []
  const otherAccounts = connectedAccounts.filter((account) => account !== mailbox?.account)
  const highlightTerms = displayedQuery ? searchHighlightTerms(displayedQuery) : []
  const userLabels = mailbox?.labels.filter((label) => label.kind === 'user') ?? []
  const editableLabels = mailbox?.labels.filter((label) => label.modifiable) ?? []
  const appliedLabels = editableLabels.filter((label) => labelTarget?.label_ids.includes(label.id))
  const allSelected = visibleMessages.length > 0 && visibleMessages.every((item) => selectedIds.includes(item.id))
  const someSelected = visibleMessages.some((item) => selectedIds.includes(item.id))
  const selectedMessages = visibleMessages.filter((item) => selectedIds.includes(item.id))
  const selectionOutsideInbox = selectedMessages.some((item) => !item.label_ids.includes('INBOX'))
  const bulkUnavailable = loading || selectionOutsideInbox
  const showBulkActions = !message && selectedMessages.length > 0
  const bulkStatus = bulkPendingCount > 0 ? 'Updating…' : selectionOutsideInbox ? 'Only inbox messages can be changed.' : ''

  function withLabelOverride<T extends MailMessage>(item: T): T {
    const labels = labelOverrides.current.get(item.id)
    return labels && labels.account === item.account
      ? { ...item, label_ids: labels.label_ids, starred: labels.starred }
      : item
  }

  function updateVisibleMessage(labels: MessageLabels, removeFromFilter = false) {
    const update = <T extends MailMessage>(item: T): T => item.id === labels.id && item.account === labels.account
      ? { ...item, label_ids: labels.label_ids, starred: labels.starred }
      : item
    setMailbox((current) => current && {
      ...current,
      messages: current.messages.map(update).filter((item) => !removeFromFilter ||
        activeQuery !== null || folder === 'INBOX' || item.label_ids.includes(folder)),
    })
    setMessage((current) => current ? update(current) : null)
    setLabelTarget((current) => current ? update(current) : null)
  }

  function reload() {
    setLoading(true)
    setError(null)
    setMessage(null)
    setSelectedIds([])
    setPage(1)
    setPageTokens([null])
    setLoadRevision((current) => current + 1)
  }

  async function refreshMail(manual: boolean) {
    if (!mailbox) return
    if (manual) {
      setSyncCycle((current) => current + 1)
      setSyncing(true)
    }
    if (syncTask.current) {
      try { await syncTask.current } finally { if (manual) setSyncing(false) }
      return
    }
    const originalView = viewKey
    const originalLabelRevision = labelRevision.current
    const task = (async () => {
      try {
        await syncMailbox(activeQuery ? undefined : folder === 'INBOX' ? undefined : folder,
          activeQuery ?? undefined, requestedPageToken)
        if (viewKeyRef.current === originalView) {
          const result = await fetchMailbox(activeQuery ? undefined : folder === 'INBOX' ? undefined : folder,
            undefined, activeQuery ?? undefined, requestedPageToken)
          if (viewKeyRef.current === originalView) {
            if (labelRevision.current === originalLabelRevision && messageQueues.current.size === 0) labelOverrides.current.clear()
            setMailbox({ ...result, messages: result.messages.map(withLabelOverride) })
            setError(null)
          }
        }
      } catch (cause) {
        if (viewKeyRef.current === originalView) {
          setError(cause instanceof Error ? cause.message : 'Could not synchronize Gmail.')
        }
      }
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
  // The timer resets on manual refresh and when the active mailbox view changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncCycle, viewKey, mailbox?.account])

  useEffect(() => {
    const controller = new AbortController()
    fetchMailbox(activeQuery ? undefined : folder === 'INBOX' ? undefined : folder,
      controller.signal, activeQuery ?? undefined, requestedPageToken)
      .then((result) => {
        if (controller.signal.aborted) return
        setMailbox({ ...result, messages: result.messages.map(withLabelOverride) })
        setDisplayedQuery(activeQuery)
        setLoadedPage(page)
        setError(null)
        setLoading(false)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : 'Could not load Gmail.')
        setLoading(false)
      })
    return () => controller.abort()
  }, [folder, activeQuery, page, requestedPageToken, loadRevision])

  useEffect(() => {
    if (!mailbox?.account) return
    const controller = new AbortController()
    fetchConnectedAccounts(controller.signal)
      .then((result) => { if (!controller.signal.aborted) setConnectedAccounts(result.accounts) })
      .catch(() => { if (!controller.signal.aborted) setConnectedAccounts([]) })
    return () => controller.abort()
  }, [mailbox?.account])

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const query = searchText.trim() ? searchText : null
    setMessage(null)
    setSelectedIds([])
    setError(null)
    setLoading(true)
    if (query === activeQuery && (query !== null || folder === 'INBOX')) {
      reload()
      return
    }
    if (query === null) setFolder('INBOX')
    setActiveQuery(query)
    setPage(1)
    setPageTokens([null])
  }

  function selectFolder(nextFolder: string) {
    if (nextFolder === folder && activeQuery === null) {
      setMessage(null)
      setSelectedIds([])
      void refreshMail(true)
      return
    }
    folderRef.current = nextFolder
    setFolder(nextFolder)
    setActiveQuery(null)
    setSearchText('')
    setMessage(null)
    setSelectedIds([])
    setError(null)
    setLoading(true)
    setPage(1)
    setPageTokens([null])
  }

  function changePage(nextPage: number) {
    if (loading || nextPage < 1 || nextPage > loadedPage + 1 ||
        (nextPage > loadedPage && !mailbox?.next_page_token)) return
    const nextToken = mailbox?.next_page_token
    if (nextPage > loadedPage && nextToken) {
      setPageTokens((current) => [...current.slice(0, loadedPage), nextToken])
    }
    setPage(nextPage)
    setMessage(null)
    setSelectedIds([])
    setError(null)
    setLoading(true)
  }

  function changeLabel(item: MailMessage, labelId: string, present: boolean,
    preserveInView = false, startNow = true): Promise<boolean> {
    let queue = messageQueues.current.get(item.id)
    if (!queue) {
      queue = { base: { id: item.id, account: item.account,
        label_ids: [...item.label_ids], starred: item.starred }, pending: [], processing: false, preserveInView }
      messageQueues.current.set(item.id, queue)
    }
    if (preserveInView) queue.preserveInView = true
    const result = new Promise<boolean>((resolve) => queue.pending.push({ labelId, present, resolve }))
    labelRevision.current += 1
    setError(null)
    const optimistic = applyPendingLabels(queue.base, queue.pending)
    labelOverrides.current.set(item.id, optimistic)
    updateVisibleMessage(optimistic)
    if (startNow && !queue.processing) void processMessageChanges(item.id, queue)
    return result
  }

  async function processMessageChanges(messageId: string, queue: MessageChangeQueue) {
    queue.processing = true
    while (queue.pending.length > 0) {
      const change = queue.pending[0]
      let success = false
      try {
        queue.base = await setMessageLabel(messageId, queue.base.account, change.labelId, change.present)
        success = true
      } catch (cause) {
        // A request can fail after Gmail applied it. Read Gmail once before rolling back.
        try {
          const current = await fetchMessage(messageId)
          if (current.account === queue.base.account) {
            queue.base = { id: current.id, account: current.account,
              label_ids: current.label_ids, starred: current.starred }
          }
        } catch {
          // Keep the last confirmed state until a later sync.
        }
        setError(cause instanceof Error ? cause.message : 'Could not change the Gmail label.')
      }
      queue.pending.shift()
      labelRevision.current += 1
      const displayed = applyPendingLabels(queue.base, queue.pending)
      labelOverrides.current.set(messageId, displayed)
      updateVisibleMessage(displayed, queue.pending.length === 0 && !queue.preserveInView)
      change.resolve(success)
    }
    messageQueues.current.delete(messageId)
    queue.processing = false
  }

  function applyBulkChange(labelId: string, present: boolean) {
    if (selectedMessages.length === 0 || bulkUnavailable) return
    const targets = [...selectedMessages]
    // Queue every optimistic edit before waiting for any Gmail response.
    const results = targets.map((item) => changeLabel(item, labelId, present, true, false))
    setBulkPendingCount((count) => count + 1)
    setError(null)
    void (async () => {
      let failures = 0
      try {
        for (const [index, item] of targets.entries()) {
          const queue = messageQueues.current.get(item.id)
          if (queue && !queue.processing) void processMessageChanges(item.id, queue)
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
    if (!mailbox || creatingLabel || !newLabelName.trim()) return
    setCreatingLabel(true)
    setCreateLabelError(null)
    try {
      const label = await createGmailLabel(mailbox.account, newLabelName.trim())
      setMailbox((current) => current && {
        ...current,
        labels: [...current.labels, label].sort((a, b) => a.name.localeCompare(b.name)),
      })
      setLabelsExpanded(true)
      setCreateLabelOpen(false)
      setNewLabelName('')
    } catch (cause) {
      setCreateLabelError(cause instanceof Error ? cause.message : 'Could not create the Gmail label.')
    } finally {
      setCreatingLabel(false)
    }
  }

  async function confirmDeleteLabel() {
    if (!mailbox || !deleteTarget || deletingLabel) return
    setDeletingLabel(true)
    setDeleteLabelError(null)
    try {
      await deleteGmailLabel(mailbox.account, deleteTarget.id)
      const deletedId = deleteTarget.id
      setMailbox((current) => current && {
        ...current,
        labels: current.labels.filter((label) => label.id !== deletedId),
        messages: current.messages.map((mail) => ({
          ...mail, label_ids: mail.label_ids.filter((id) => id !== deletedId),
        })),
      })
      setMessage((current) => current && {
        ...current, label_ids: current.label_ids.filter((id) => id !== deletedId),
      })
      if (folderRef.current === deletedId) selectFolder('INBOX')
      setDeleteTarget(null)
    } catch (cause) {
      setDeleteLabelError(cause instanceof Error ? cause.message : 'Could not delete the Gmail label.')
    } finally {
      setDeletingLabel(false)
    }
  }

  async function confirmDisconnect() {
    if (!mailbox || !disconnectTarget || disconnecting) return
    setDisconnecting(true)
    setDisconnectError(null)
    try {
      const result = await disconnectAccount(disconnectTarget)
      setDisconnectTarget(null)
      setConnectedAccounts(result.accounts)
      const revokeNotice: Notice | null = result.revoked ? null : {
        title: `Disconnected ${result.disconnected}`,
        description: 'The account was removed from Multi Mail, but Google access could not be revoked. ' +
          'You can remove Multi Mail from the third-party connections in that Google Account.',
      }
      if (result.current === null) {
        if (revokeNotice) {
          setLeaveAfterNotice(true)
          setNotice(revokeNotice)
        } else {
          onAllDisconnected()
        }
        return
      }
      if (revokeNotice) setNotice(revokeNotice)
      if (result.current !== mailbox.account) {
        // The displayed account was removed: open the new current account's Inbox.
        folderRef.current = 'INBOX'
        setFolder('INBOX')
        setActiveQuery(null)
        setSearchText('')
        setAccountEnabled(true)
        reload()
      }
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

  async function openMessage(messageId: string) {
    setMessageLoading(true)
    setError(null)
    try {
      setMessage(withLabelOverride(await fetchMessage(messageId)))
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
          <h1><button type="button" className="mail-home-button" onClick={() => selectFolder('INBOX')}>Multi Mail</button></h1>
          <Button className="connect-button" onClick={onConnect}>Connect Gmail</Button>
          <nav className="mail-navigation" aria-label="Mail folders">
            <button type="button" className="navigation-item" aria-current={folder === 'INBOX' ? 'page' : undefined} onClick={() => selectFolder('INBOX')}>
              <Inbox aria-hidden="true" size={20} /> Inbox
            </button>
            <button type="button" className="navigation-item" aria-current={folder === 'STARRED' ? 'page' : undefined} onClick={() => selectFolder('STARRED')}>
              <Star aria-hidden="true" size={20} /> Starred
            </button>
            <button type="button" className="navigation-item" aria-current={folder === 'IMPORTANT' ? 'page' : undefined}
              onClick={() => selectFolder('IMPORTANT')}>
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
                aria-label="Create Gmail label" disabled={!mailbox}
                onClick={() => { setNewLabelName(''); setCreateLabelError(null); setCreateLabelOpen(true) }}>
                <Plus aria-hidden="true" size={16} />
              </Button>
            </div>
            {labelsExpanded && (
              <div className="label-navigation" id="mail-labels">
                {userLabels.map((label) => (
                  <div className="label-row" key={label.id}>
                    <button
                      type="button"
                      className="navigation-item label-item"
                      title={label.name}
                      aria-current={folder === label.id ? 'page' : undefined}
                      onClick={() => selectFolder(label.id)}
                    >
                      <span className="label-name">{label.name}</span>
                    </button>
                    {label.deletable && (
                      <Button variant="ghost" size="icon" className="label-delete-button"
                        aria-label={`Delete label ${label.name}`}
                        onClick={() => { setDeleteLabelError(null); setDeleteTarget(label) }}>
                        <Trash2 aria-hidden="true" size={16} />
                      </Button>
                    )}
                  </div>
                ))}
                {mailbox && userLabels.length === 0 && <span className="label-empty">No custom labels</span>}
              </div>
            )}
          </nav>
          <Separator />
          <div className="account-list" aria-label="Connected accounts">
            {mailbox && (
              <div className="account-row">
                <label className="account-toggle">
                  <Checkbox
                    checked={accountEnabled}
                    onCheckedChange={(checked) => {
                      setAccountEnabled(checked === true)
                      if (checked !== true) setMessage(null)
                    }}
                    aria-label={`Include ${mailbox.account}`}
                  />
                  <span title={mailbox.account}>{mailbox.account}</span>
                </label>
                <span className="account-current">Current</span>
                <Button
                  className="disconnect-button"
                  variant="link"
                  size="sm"
                  aria-label={`Disconnect ${mailbox.account}`}
                  onClick={() => openDisconnect(mailbox.account)}
                >
                  Disconnect
                </Button>
              </div>
            )}
            {mailbox && otherAccounts.map((account) => (
              <div className="account-row account-other" key={account}>
                <span className="connected-account" title={account}>{account}</span>
                <Button className="disconnect-button" variant="link" size="sm"
                  aria-label={`Disconnect ${account}`} onClick={() => openDisconnect(account)}>
                  Disconnect
                </Button>
              </div>
            ))}
            {mailbox && (
              <Button variant="ghost" size="sm" className="add-account-button" onClick={onConnect}>
                <Plus aria-hidden="true" size={16} /> Add another account
              </Button>
            )}
          </div>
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
                  setSelectedIds((current) => checked === true
                    ? [...new Set([...current, ...visibleMessages.map((item) => item.id)])]
                    : current.filter((id) => !visibleMessages.some((item) => item.id === id)))
                }
                aria-label="Select all visible emails"
              />
            )}
            <Button variant="ghost" size="icon" aria-label="Refresh mail" disabled={loading || syncing} onClick={() => void refreshMail(true)}>
              <RefreshCw aria-hidden="true" size={20} />
            </Button>
            {(syncing || loading && mailbox) && <span className="sync-status" role="status">Loading</span>}
            <form className="search-wrap" role="search" onSubmit={submitSearch}>
              <button type="submit" aria-label="Search mail" disabled={!accountEnabled || loading}>
                <Search aria-hidden="true" size={20} />
              </button>
              <Input
                aria-label="Search Gmail"
                placeholder="Search mail"
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
                disabled={!accountEnabled}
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
                    <DropdownMenuItem onSelect={() => void applyBulkChange('STARRED', true)}>Star selected</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => void applyBulkChange('STARRED', false)}>Unstar selected</DropdownMenuItem>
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
                        {editableLabels.map((label) => <DropdownMenuItem key={label.id}
                          onSelect={() => void applyBulkChange(label.id, true)}>{label.name}</DropdownMenuItem>)}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuSub>
                      <DropdownMenuSubTrigger>Remove label</DropdownMenuSubTrigger>
                      <DropdownMenuSubContent>
                        {editableLabels.map((label) => <DropdownMenuItem key={label.id}
                          onSelect={() => void applyBulkChange(label.id, false)}>{label.name}</DropdownMenuItem>)}
                      </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    {editableLabels.length === 0 && <DropdownMenuItem disabled>No editable labels</DropdownMenuItem>}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}
          </div>


          <ScrollArea className="message-list">
            {loading && !mailbox && <p className="empty-message" role="status">Loading Gmail mail…</p>}
            {error && <p className="empty-message error-message" role="alert">{error}</p>}
            {!loading && !mailbox && !error && (
              <div className="empty-message"><p>Connect Gmail to see your inbox.</p><Button onClick={onConnect}>Connect Gmail</Button></div>
            )}
            {mailbox && !message && visibleMessages.length === 0 && (
              <p className="empty-message">{!accountEnabled ? 'Select the account to show its mail.' : activeQuery ? 'No messages match this search.' : 'No messages in this view.'}</p>
            )}
            {!message && visibleMessages.map((item) => (
              <div className="message-row live-message-row" key={item.id}>
                <div className="message-actions">
                  <Checkbox
                    checked={selectedIds.includes(item.id)}
                    disabled={loading}
                    onCheckedChange={(checked) => setSelectedIds((current) => checked === true
                      ? [...new Set([...current, item.id])]
                      : current.filter((id) => id !== item.id))}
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
                <button type="button" className="message-open sender" disabled={loading} onClick={() => void openMessage(item.id)}>
                  <SearchHighlight text={item.sender} terms={highlightTerms} />
                </button>
                <button type="button" className="message-open message-copy" disabled={loading} onClick={() => void openMessage(item.id)}>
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
                <pre className="message-body">{message.body}</pre>
              </article>
            )}
          </ScrollArea>
          {mailbox && accountEnabled && !message && (
            <nav className="mail-pagination" aria-label="Mail pages">
              <Button variant="ghost" size="icon" aria-label="Previous page"
                disabled={loading || loadedPage === 1}
                onClick={() => changePage(loadedPage - 1)}>
                <ChevronLeft aria-hidden="true" size={20} />
              </Button>
              <span aria-current="page">{loadedPage}</span>
              <Button variant="ghost" size="icon" aria-label="Next page"
                disabled={loading || !mailbox.next_page_token}
                onClick={() => changePage(loadedPage + 1)}>
                <ChevronRight aria-hidden="true" size={20} />
              </Button>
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
              This removes the label from Gmail and from every message that uses it. Messages will not be deleted.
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
