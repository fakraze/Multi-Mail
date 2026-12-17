import assert from 'node:assert/strict'
import test from 'node:test'

import { bulkEditableLabels, hasOlderMail, mergeNewest, messageKey } from '../src/lib/accountMailboxes.ts'

const mail = (account, id, received_at) => ({ account, id, received_at })
const mailbox = (account, messages, next_page_token = null) => ({ account, labels: [], messages, next_page_token })

test('merges accounts into one list, newest first', () => {
  const merged = mergeNewest([
    mailbox('one', [mail('one', 'a', '2026-12-17T03:00:00+00:00'), mail('one', 'b', '2026-12-17T01:00:00+00:00')]),
    mailbox('two', [mail('two', 'a', '2026-12-17T02:00:00.500000+00:00')]),
  ])
  assert.deepEqual(merged.map(messageKey), ['one:a', 'two:a', 'one:b'])
})

test('keeps only the newest 50 messages of a merged list', () => {
  const page = (account, offset) => Array.from({ length: 50 }, (_, index) =>
    mail(account, String(index), new Date(Date.UTC(2026, 0, 100 - index * 2 - offset)).toISOString()))
  const boxes = [mailbox('one', page('one', 0)), mailbox('two', page('two', 1))]
  const merged = mergeNewest(boxes)
  assert.equal(merged.length, 50)
  assert.equal(merged.filter((item) => item.account === 'one').length, 25)
  assert.equal(hasOlderMail(boxes), true)
})

test('leaves one account unchanged and reports older mail only when there is some', () => {
  const single = mailbox('one', [mail('one', 'a', '2026-12-17T03:00:00+00:00')])
  assert.equal(mergeNewest([single]), single.messages)
  assert.deepEqual(mergeNewest([]), [])
  assert.equal(hasOlderMail([single]), false)
  assert.equal(hasOlderMail([single, mailbox('two', [], 'next')]), true)
})

test('offers user labels only when every selected message is from one account', () => {
  const important = { id: 'IMPORTANT', kind: 'system', modifiable: true }
  const labels = {
    one: [important, { id: 'Label_1', kind: 'user', modifiable: true }],
    two: [important, { id: 'Label_1', kind: 'user', modifiable: true }],
  }
  const ids = (messages) => bulkEditableLabels(messages, labels).map((label) => label.id)
  assert.deepEqual(ids([mail('one', 'a'), mail('one', 'b')]), ['IMPORTANT', 'Label_1'])
  assert.deepEqual(ids([mail('one', 'a'), mail('two', 'a')]), ['IMPORTANT'])
  assert.deepEqual(ids([]), [])
})
