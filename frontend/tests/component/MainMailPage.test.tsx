import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import MainMailPage from '@/pages/MainMailPage'

import { type ApiRequest, FakeMailApi } from './fakeMailApi'

const ONE = 'one@example.com'
const TWO = 'two@example.com'
const OFFLINE = 'Cannot reach the mail backend. Check that it is running.'

let api: FakeMailApi

beforeEach(() => {
  api = new FakeMailApi([ONE, TWO])
  vi.stubGlobal('fetch', api.fetch)
})

afterEach(() => {
  // Unmounting also stops the page's one-minute sync timer.
  cleanup()
  vi.unstubAllGlobals()
  window.localStorage.clear()
})

/** Let the page finish with every reply it has received. Do not call it while replies are held. */
async function settle() {
  await act(() => api.idle())
}

async function openPage(): Promise<UserEvent> {
  render(<MainMailPage onConnect={() => {}} onAllDisconnected={() => {}} />)
  await settle()
  return userEvent.setup()
}

const isLabelChange = ({ method, path }: ApiRequest) => method === 'PATCH' && path.startsWith('/api/messages/')
const isMessageRead = ({ method, path }: ApiRequest) => method === 'GET' && path.startsWith('/api/messages/')
const isMailList = ({ method, path }: ApiRequest) => method === 'GET' && path === '/api/mailbox'
const isLabelDeletion = ({ method, path }: ApiRequest) => method === 'DELETE' && path.startsWith('/api/labels/')

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const row = (subject: string) => screen.queryByRole('checkbox', { name: `Select ${subject}` })
const errorText = () => screen.queryByRole('alert')?.textContent ?? null

/** What the row's star button offers: a starred row can be unstarred. */
function showsStar(subject: string): boolean {
  return screen.getByRole('button', { name: new RegExp(`^(Star|Unstar) ${subject}$`) })
    .getAttribute('aria-label')!.startsWith('Unstar')
}

describe('when a star request fails', () => {
  test('keeps the star without an error if Gmail has it anyway', async () => {
    const mail = api.addMail(ONE, 'Lunch')
    const user = await openPage()
    api.loseReply(isLabelChange)

    await user.click(button('Star Lunch'))
    await settle()

    expect(api.requests.filter(isMessageRead)).toHaveLength(1)
    expect(api.isStarred(mail)).toBe(true)
    expect(showsStar('Lunch')).toBe(true)
    expect(errorText()).toBeNull()
  })

  test('rolls back and shows the error if Gmail does not have it', async () => {
    api.addMail(ONE, 'Lunch')
    const user = await openPage()
    api.refuse(isLabelChange, 'Gmail API request failed (HTTP 500).')
    const replies = api.holdReplies(isLabelChange)

    await user.click(button('Star Lunch'))
    expect(showsStar('Lunch')).toBe(true)
    expect(errorText()).toBeNull()

    replies.release()
    await settle()
    expect(showsStar('Lunch')).toBe(false)
    expect(errorText()).toBe('Gmail API request failed (HTTP 500).')
  })

  test('rolls back and shows the error if Gmail cannot be read either', async () => {
    api.addMail(ONE, 'Lunch')
    const user = await openPage()
    api.loseReply(isLabelChange)
    api.refuse(isMessageRead, 'Could not contact Gmail.')

    await user.click(button('Star Lunch'))
    await settle()

    expect(showsStar('Lunch')).toBe(false)
    expect(errorText()).toBe(OFFLINE)
  })
})

test('a bulk star that fails for one message rolls back only that row and keeps the selection', async () => {
  const selected = ['Lunch', 'Invoice', 'Trip', 'Minutes']
  api.addMail(ONE, 'Lunch')
  api.addMail(ONE, 'Invoice')
  api.addMail(ONE, 'Not selected')
  api.addMail(TWO, 'Trip')
  const refused = api.addMail(TWO, 'Minutes')
  const user = await openPage()
  api.refuse((request) => isLabelChange(request) && request.account === TWO && request.path.includes(refused.id),
    'Gmail API request failed (HTTP 500).')
  const replies = api.holdReplies(isLabelChange)

  for (const subject of selected) await user.click(row(subject)!)
  await user.click(button('Bulk star actions'))
  await user.click(screen.getByRole('menuitem', { name: 'Star selected' }))
  expect(selected.map(showsStar)).toEqual([true, true, true, true])

  replies.release()
  await settle()
  expect(selected.map(showsStar)).toEqual([true, true, true, false])
  expect(showsStar('Not selected')).toBe(false)
  expect(errorText()).toMatch(/1 of 4/)
  expect(screen.getByText('4 selected')).toBeTruthy()
  expect(screen.getAllByRole('checkbox', { name: /^Select /, checked: true }).map((box) => box.getAttribute('aria-label')).sort())
    .toEqual(selected.map((subject) => `Select ${subject}`).sort())
})

describe('when a refresh read the labels before they changed', () => {
  /** Start a refresh whose mail lists are read now and arrive only after `finish`. */
  async function startSlowRefresh(user: UserEvent) {
    api.addMail(ONE, 'Came with the refresh')
    const replies = api.holdReplies(isMailList)
    await user.click(button('Refresh mail'))
    await waitFor(() => expect(new Set(replies.held.map(({ account }) => account))).toEqual(new Set([ONE, TWO])))
    return async function finish() {
      expect(row('Came with the refresh')).toBeNull()
      replies.release()
      await settle()
      // The old lists were really shown.
      expect(row('Came with the refresh')).toBeTruthy()
    }
  }

  async function createLabel(user: UserEvent, account: string, name: string) {
    await user.click(button('Create Gmail label'))
    await user.selectOptions(screen.getByRole('combobox'), account)
    await user.type(screen.getByRole('textbox', { name: 'New label name' }), name)
    await user.click(button('Create label'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }

  test('keeps a label created in both accounts', async () => {
    api.addLabel(TWO, 'Travel')
    const user = await openPage()
    const finish = await startSlowRefresh(user)
    await createLabel(user, ONE, 'Receipts')
    await createLabel(user, TWO, 'Receipts')
    expect(button(`Delete label Receipts from ${ONE} and ${TWO}`)).toBeTruthy()

    await finish()
    expect(button(`Delete label Receipts from ${ONE} and ${TWO}`)).toBeTruthy()
    expect(button(`Delete label Travel from ${TWO}`)).toBeTruthy()
  })

  test('does not bring back a label deleted from both accounts', async () => {
    api.addLabel(ONE, 'Receipts')
    api.addLabel(TWO, 'Travel')
    api.addLabel(TWO, 'Receipts')
    const user = await openPage()
    await user.click(button('Labels'))
    const finish = await startSlowRefresh(user)
    await user.click(button(`Delete label Receipts from ${ONE} and ${TWO}`))
    await user.click(button('Delete label'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByRole('button', { name: /^Delete label Receipts/ })).toBeNull()

    await finish()
    expect(screen.queryByRole('button', { name: /^Delete label Receipts/ })).toBeNull()
    expect(button(`Delete label Travel from ${TWO}`)).toBeTruthy()
  })
})

test('deleting a label that fails in one account keeps only that account for the retry', async () => {
  api.addLabel(ONE, 'Receipts')
  api.addLabel(TWO, 'Travel')
  api.addLabel(TWO, 'Receipts')
  const user = await openPage()
  const recover = api.refuse((request) => isLabelDeletion(request) && request.account === TWO, 'Could not contact Gmail.')

  await user.click(button('Labels'))
  await user.click(button(`Delete label Receipts from ${ONE} and ${TWO}`))
  const dialog = screen.getByRole('dialog', { name: 'Delete label Receipts?' })
  expect(dialog.textContent).toContain(`from ${ONE} and ${TWO} and`)
  await user.click(button('Delete label'))
  await settle()

  expect(api.labelNames(ONE)).toEqual([])
  expect(api.labelNames(TWO)).toEqual(['Travel', 'Receipts'])
  expect(screen.getByRole('dialog', { name: 'Delete label Receipts?' }).textContent).toContain(`from ${TWO} and`)
  expect(screen.getByRole('dialog').textContent).not.toContain(ONE)
  expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe(`${TWO}: Could not contact Gmail.`)

  recover()
  await user.click(button('Delete label'))
  await settle()

  expect(screen.queryByRole('dialog')).toBeNull()
  expect(errorText()).toBeNull()
  expect(api.requests.filter(isLabelDeletion).map(({ account }) => account)).toEqual([ONE, TWO, TWO])
  expect(api.labelNames(TWO)).toEqual(['Travel'])
  expect(screen.queryByRole('button', { name: /^Delete label Receipts/ })).toBeNull()
  expect(button(`Delete label Travel from ${TWO}`)).toBeTruthy()
})

test('an account that was switched off stays off when the page is opened again', async () => {
  api.addMail(ONE, 'Lunch')
  api.addMail(TWO, 'Trip')
  const user = await openPage()
  expect(row('Lunch')).toBeTruthy()
  expect(row('Trip')).toBeTruthy()

  await user.click(screen.getByRole('checkbox', { name: `Include ${TWO}` }))
  await settle()
  expect(row('Trip')).toBeNull()

  cleanup()
  await openPage()
  expect(screen.getByRole('checkbox', { name: `Include ${ONE}`, checked: true })).toBeTruthy()
  expect(screen.getByRole('checkbox', { name: `Include ${TWO}`, checked: false })).toBeTruthy()
  expect(row('Lunch')).toBeTruthy()
  expect(row('Trip')).toBeNull()
})

describe('disconnecting one of two accounts', () => {
  async function disconnectTwo() {
    api.addMail(ONE, 'Lunch')
    api.addMail(TWO, 'Trip')
    const user = await openPage()
    expect(row('Trip')).toBeTruthy()
    await user.click(button(`Disconnect ${TWO}`))
    await user.click(within(screen.getByRole('dialog', { name: `Disconnect ${TWO}?` })).getByRole('button', { name: 'Disconnect' }))
    await settle()
    return user
  }

  function expectOnlyOneLeft() {
    expect(row('Lunch')).toBeTruthy()
    expect(row('Trip')).toBeNull()
    expect(screen.getAllByRole('checkbox', { name: /^Include / }).map((box) => box.getAttribute('aria-label')))
      .toEqual([`Include ${ONE}`])
    expect(errorText()).toBeNull()
  }

  test('removes its rows and keeps the other account', async () => {
    await disconnectTwo()
    expect(screen.queryByRole('dialog')).toBeNull()
    expectOnlyOneLeft()
  })

  test('shows a notice when Google did not revoke the access', async () => {
    api.revokeSucceeds = false
    const user = await disconnectTwo()
    const notice = screen.getByRole('dialog', { name: `Disconnected ${TWO}` })
    expect(notice.textContent).toContain('Google access could not be revoked')

    await user.click(within(notice).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expectOnlyOneLeft()
  })
})
