import assert from 'node:assert/strict'
import test from 'node:test'

import { bulkEditableLabels, mergeLabels, withLabelEdits } from '../src/lib/accountMailboxes.ts'

const mail = (account, id, received_at) => ({ account, id, received_at })

const important = { id: 'IMPORTANT', name: 'Important', kind: 'system', modifiable: true }
const userLabel = (id, name) => ({ id, name, kind: 'user', modifiable: true })

test('shows labels with the same name as one and keeps the ID of each account', () => {
  const labels = {
    one: [userLabel('Label_1', 'Work'), userLabel('Label_2', 'Home')],
    two: [userLabel('Label_1', 'School'), userLabel('Label_9', 'Work')],
    hidden: [userLabel('Label_5', 'Work')],
  }
  assert.deepEqual(mergeLabels(['one', 'two', 'unknown'], labels), [
    { name: 'Home', kind: 'user', ids: { one: 'Label_2' } },
    { name: 'School', kind: 'user', ids: { two: 'Label_1' } },
    { name: 'Work', kind: 'user', ids: { one: 'Label_1', two: 'Label_9' } },
  ])
})

test('offers bulk labels that exist in the account of every selected message', () => {
  const labels = {
    one: [important, userLabel('Label_1', 'Home'), userLabel('Label_2', 'Work')],
    two: [important, userLabel('Label_1', 'School'), userLabel('Label_9', 'Work')],
  }
  const names = (messages) => bulkEditableLabels(messages, labels).map((label) => label.name)
  assert.deepEqual(names([mail('one', 'a'), mail('one', 'b')]), ['Home', 'Important', 'Work'])
  assert.deepEqual(names([mail('one', 'a'), mail('two', 'a')]), ['Important', 'Work'])
  assert.deepEqual(names([]), [])
})

test('an older label list keeps labels created and drops labels deleted after it was read', () => {
  const label = (id, name) => ({ id, name, kind: 'user', modifiable: true, deletable: true })
  const old = { account: 'one', labels: [label('1', 'Bills'), label('2', 'Travel')] }
  const created = { account: 'one', id: '3', label: label('3', 'Music') }
  const deleted = { account: 'one', id: '2', label: null }
  const elsewhere = { account: 'two', id: '1', label: null }
  const names = (edits) => withLabelEdits(old, edits).map((item) => item.name)
  assert.deepEqual(names([created, deleted, elsewhere]), ['Bills', 'Music'])
  assert.deepEqual(names([created, { ...created, label: null }]), ['Bills', 'Travel'])
  assert.deepEqual(names([created, created]), ['Bills', 'Music', 'Travel'])
})
