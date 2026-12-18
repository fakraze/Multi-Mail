import assert from 'node:assert/strict'
import test from 'node:test'

import { readHiddenAccounts, saveHiddenAccounts } from '../src/lib/hiddenAccounts.ts'

function useStorage(initial) {
  let value = initial
  globalThis.window = { localStorage: { getItem: () => value, setItem: (_, next) => { value = next } } }
}

test('remembers the hidden accounts', () => {
  useStorage(null)
  assert.deepEqual(readHiddenAccounts(), [])
  saveHiddenAccounts(['one'])
  assert.deepEqual(readHiddenAccounts(), ['one'])
})

test('shows every account when the stored value or storage is unusable', () => {
  for (const value of ['not json', '{"a":1}', 'null']) {
    useStorage(value)
    assert.deepEqual(readHiddenAccounts(), [])
  }
  globalThis.window = { get localStorage() { throw new Error('blocked') } }
  assert.deepEqual(readHiddenAccounts(), [])
  assert.doesNotThrow(() => saveHiddenAccounts(['one']))
})
