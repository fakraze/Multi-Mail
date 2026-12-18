import assert from 'node:assert/strict'
import test from 'node:test'

import { messageKey } from '../src/lib/accountMailboxes.ts'
import { loadMergedPage, withKeptRows } from '../src/lib/mergedPages.ts'

const START = Date.UTC(2026, 11, 1)
const mail = (account, id, minutesAgo) =>
  ({ account, id, received_at: new Date(START - minutesAgo * 60_000).toISOString() })
const mails = (account, count, minutesAgo) =>
  Array.from({ length: count }, (_, index) => mail(account, `${account}${String(index).padStart(4, '0')}`, minutesAgo(index)))
const requests = (mailbox) => Object.keys(mailbox).map((account) => ({ account }))
const keys = (messages) => messages.map(messageKey)

const token = (item) => `${START - Date.parse(item.received_at) + 2e9}/${item.id}`

/** Gmail stand-in: newest first, 50 per page, and page tokens that keep their place when mail arrives or leaves. */
function gmail(mailbox, { pageSize = 50, failing = new Set() } = {}) {
  const calls = []
  const load = async ({ account, pageToken }) => {
    calls.push(`${account}:${pageToken ?? 'first'}`)
    if (failing.has(account) || failing.has(`${account}:${pageToken}`)) throw new Error('Gmail is down.')
    const sorted = mailbox[account].toSorted((a, b) => token(a).localeCompare(token(b)))
    const older = pageToken === undefined ? sorted : sorted.filter((item) => token(item).localeCompare(pageToken) > 0)
    const messages = older.slice(0, pageSize)
    return { account, labels: [], messages, next_page_token: older.length > pageSize ? token(messages.at(-1)) : null }
  }
  return { calls, failing, load }
}

async function walk(mailbox, options) {
  const { calls, load } = gmail(mailbox, options)
  const starts = [{}]
  const pages = []
  for (;;) {
    const page = await loadMergedPage(requests(mailbox), starts.at(-1), load)
    pages.push(page)
    if (!page.next) return { pages, starts, calls, load }
    assert.ok(pages.length < 1000, 'the walk never ends')
    starts.push(page.next)
  }
}

function newest(mailbox) {
  return keys(Object.values(mailbox).flat().sort((a, b) => b.received_at.localeCompare(a.received_at)))
}

test('walking every page shows unevenly spread mail exactly once, newest first', async () => {
  const mailbox = {
    busy: mails('busy', 220, (index) => index),
    quiet: mails('quiet', 130, (index) => 200.5 + index * 3),
    tiny: mails('tiny', 7, (index) => 30.25 + index * 40),
  }
  const { pages } = await walk(mailbox)
  assert.deepEqual(pages.flatMap((page) => keys(page.messages)), newest(mailbox))
  assert.deepEqual(pages.map((page) => page.messages.length), [50, 50, 50, 50, 50, 50, 50, 7])
})

test('walking works for many random mailboxes and short Gmail pages', async () => {
  let seed = 7
  const random = (limit) => { seed = (seed * 48271) % 2147483647; return seed % limit }
  for (let round = 0; round < 60; round += 1) {
    const mailbox = Object.fromEntries(['a', 'b', 'c', 'd'].slice(0, 2 + random(3)).map((account, place) => {
      const age = random(400)
      const gap = 1 + random(9)
      return [account, mails(account, random(180), (index) => age + index * gap + place / 10)]
    }))
    const { pages } = await walk(mailbox, { pageSize: 1 + random(50) })
    assert.deepEqual(pages.flatMap((page) => keys(page.messages)), newest(mailbox))
    assert.ok(pages.slice(0, -1).every((page) => page.messages.length === 50))
  }
})

test('keeps paging after one account has no more mail', async () => {
  const mailbox = { one: mails('one', 120, (index) => index), two: mails('two', 3, (index) => index + 0.5) }
  const { pages, starts, calls } = await walk(mailbox)
  assert.deepEqual(pages.map((page) => page.messages.length), [50, 50, 23])
  assert.equal(starts[1].two, null)
  assert.equal(calls.filter((call) => call.startsWith('two')).length, 1)
})

test('reads another Gmail page only when the merged page needs it', async () => {
  const mailbox = { one: mails('one', 200, (index) => index), two: mails('two', 200, (index) => 1000 + index) }
  const { calls, load } = gmail(mailbox)
  const first = await loadMergedPage(requests(mailbox), {}, load)
  assert.deepEqual(calls, ['one:first', 'two:first'])
  assert.equal(first.next.two.pageToken, undefined)
  assert.equal(first.next.two.after, undefined)
  assert.notEqual(first.next.one.pageToken, undefined)
})

test('equal times at a page boundary are neither lost nor repeated', async () => {
  // 40 newer messages, then 30 with one shared time split over both accounts, then older mail.
  const tied = (account) => mails(account, 15, () => 100)
  const mailbox = {
    one: [...mails('x', 40, (index) => index).map((item) => ({ ...item, account: 'one' })), ...tied('one')],
    two: [...tied('two'), ...mails('y', 20, (index) => 200 + index).map((item) => ({ ...item, account: 'two' }))],
  }
  const { pages, starts, load } = await walk(mailbox)
  const shown = pages.flatMap((page) => keys(page.messages))
  assert.equal(shown.length, 90)
  assert.equal(new Set(shown).size, 90)
  assert.ok(shown.slice(40, 55).every((key) => key.startsWith('one:')), 'equal times are ordered by account')
  // The order inside a Gmail page may differ between reads; the boundary must not move with it.
  const shuffled = async (request) => {
    const box = await load(request)
    return { ...box, messages: box.messages.toReversed() }
  }
  const again = await loadMergedPage(requests(mailbox), starts[1], shuffled)
  assert.deepEqual(keys(again.messages), keys(pages[1].messages))
})

test('going back shows the same page again and leads to the same next page', async () => {
  const mailbox = { one: mails('one', 170, (index) => index), two: mails('two', 90, (index) => index * 2 + 0.5) }
  const { pages, starts, load } = await walk(mailbox)
  for (let index = pages.length - 1; index >= 0; index -= 1) {
    const page = await loadMergedPage(requests(mailbox), starts[index], load)
    assert.deepEqual(keys(page.messages), keys(pages[index].messages))
    assert.deepEqual(page.next, pages[index].next)
  }
})

test('mail that leaves or arrives between two pages moves no other message past the boundary', async () => {
  const one = mails('one', 150, (index) => index)
  const two = mails('two', 150, (index) => index + 0.5)
  const first = await loadMergedPage([{ account: 'one' }, { account: 'two' }], {}, gmail({ one, two }).load)
  const expected = newest({ one, two }).slice(50, 100)
  const changes = {
    'several shown messages left': [one.slice(5), two],
    'the last shown message left': [one.filter((item) => item.id !== first.next.one.after.id), two],
    'one message arrived': [[mail('one', 'new', -5), ...one], two],
    'more than a Gmail page arrived': [[...mails('new', 70, (index) => -100 + index).map((item) => ({ ...item, account: 'one' })), ...one], two],
  }
  for (const [name, [changedOne, changedTwo]] of Object.entries(changes)) {
    const { load } = gmail({ one: changedOne, two: changedTwo })
    const second = await loadMergedPage([{ account: 'one' }, { account: 'two' }], first.next, load)
    assert.deepEqual(keys(second.messages), expected, name)
  }
})

test('a failed account keeps the others visible, blocks the next page, and loses nothing once it loads', async () => {
  const mailbox = { one: mails('one', 120, (index) => index), two: mails('two', 120, (index) => index + 0.5) }
  const { failing, load } = gmail(mailbox, { failing: new Set(['two']) })
  const failed = await loadMergedPage(requests(mailbox), {}, load)
  assert.deepEqual(keys(failed.messages), keys(mailbox.one.slice(0, 50)))
  assert.deepEqual(failed.failures, [{ account: 'two', message: 'Gmail is down.' }])
  assert.equal(failed.next, null)
  failing.clear()
  const recovered = await loadMergedPage(requests(mailbox), {}, load)
  assert.deepEqual(keys(recovered.messages), newest(mailbox).slice(0, 50))
  assert.notEqual(recovered.next, null)
})

test('an account that fails on its second Gmail page also blocks the next page', async () => {
  const mailbox = { one: mails('one', 60, (index) => index), two: mails('two', 200, (index) => 55.5 + index) }
  const second = token(mailbox.one[49])
  const { load } = gmail(mailbox, { failing: new Set([`one:${second}`]) })
  const first = await loadMergedPage(requests(mailbox), {}, load)
  assert.deepEqual(first.failures, [])
  const page = await loadMergedPage(requests(mailbox), first.next, load)
  assert.deepEqual(page.failures.map((failure) => failure.account), ['one'])
  assert.equal(page.messages.length, 50)
  assert.ok(page.messages.every((item) => item.account === 'two'))
  assert.equal(page.next, null)
})

test('an account whose pages never end is stopped, reported, and blocks the next page', { timeout: 5000 }, async () => {
  const other = mails('two', 3, (index) => index + 10)
  const mailbox = (messages, next_page_token) => ({ account: 'one', labels: [], messages, next_page_token })
  const broken = {
    'a new token after every empty page': [(read) => mailbox([], `token${read}`), 20, []],
    'an empty page that names itself': [() => mailbox([], 'same'), 2, []],
    'a page with mail that names itself': [(read) => mailbox([mail('one', `m${read}`, read)], 'same'), 2, ['one:m1', 'one:m2']],
    'two pages that name each other': [(read) => mailbox([], read % 2 ? 'odd' : 'even'), 3, []],
  }
  for (const [name, [answer, expectedReads, expectedRows]] of Object.entries(broken)) {
    let reads = 0
    const page = await loadMergedPage([{ account: 'one' }, { account: 'two' }], {}, async ({ account }) => {
      if (account === 'two') return { account, labels: [], messages: other, next_page_token: null }
      reads += 1
      return answer(reads)
    })
    assert.equal(reads, expectedReads, name)
    assert.deepEqual(page.failures, [{ account: 'one', message: 'Gmail returned invalid mail pages.' }], name)
    assert.deepEqual(keys(page.messages), [...expectedRows, ...keys(other)], name)
    assert.equal(page.next, null, name)
  }
})

test('empty Gmail pages before more mail are passed over', async () => {
  const last = mail('one', 'a', 0)
  const pages = { first: [[], 'x'], x: [[], 'y'], y: [[last], null] }
  const page = await loadMergedPage([{ account: 'one' }, { account: 'two' }], {}, async ({ account, pageToken }) => {
    const [messages, next_page_token] = account === 'one' ? pages[pageToken ?? 'first'] : [[], null]
    return { account, labels: [], messages, next_page_token }
  })
  assert.deepEqual(keys(page.messages), ['one:a'])
  assert.deepEqual(page.failures, [])
})

test('all accounts failing loads nothing and names each of them', async () => {
  const mailbox = { one: mails('one', 3, (index) => index), two: mails('two', 3, (index) => index) }
  const page = await loadMergedPage(requests(mailbox), {}, gmail(mailbox, { failing: new Set(['one', 'two']) }).load)
  assert.deepEqual(page.loaded, [])
  assert.deepEqual(page.failures.map((failure) => failure.account), ['one', 'two'])
})

test('one account shows exactly its Gmail pages, also short ones', async () => {
  const mailbox = { one: mails('one', 70, (index) => index) }
  const { pages, calls } = await walk(mailbox, { pageSize: 30 })
  assert.deepEqual(pages.map((page) => page.messages.length), [30, 30, 10])
  assert.equal(calls.length, 3)
  const messages = [mail('one', 'a', 5), mail('one', 'b', 5)]
  const page = await loadMergedPage([{ account: 'one' }], {}, async () => ({ account: 'one', labels: [], messages, next_page_token: null }))
  assert.equal(page.messages, messages)
})

test('kept rows of a failed account are merged without repeating a message', () => {
  const fresh = mails('one', 40, (index) => index)
  assert.equal(withKeptRows(fresh, []), fresh)
  const rows = withKeptRows(fresh, [mail('two', 'old', 2.5), fresh[0]])
  assert.equal(rows.length, 41)
  assert.equal(messageKey(rows[3]), 'two:old')
  assert.equal(withKeptRows(fresh, mails('two', 40, (index) => index + 0.5)).length, 50)
})
