import { test } from 'node:test'
import assert from 'node:assert/strict'
import { closeAction, isAppUrl, isWebUrl } from './windowPolicy'

test('closing hides the window on macOS, unless the app is quitting', () => {
  const s = { platform: 'darwin', quitting: false, fullScreen: false }
  assert.equal(closeAction(s), 'hide')
  assert.equal(closeAction({ ...s, fullScreen: true }), 'leave-full-screen')
  assert.equal(closeAction({ ...s, quitting: true, fullScreen: true }), 'close')
  assert.equal(closeAction({ ...s, platform: 'win32' }), 'close')
})

test('only http(s) links reach the system', () => {
  assert.ok(isWebUrl('https://jobs.example/1') && isWebUrl('http://jobs.example/1'))
  for (const u of ['file:///etc/hosts', 'ssh://host', 'javascript:alert(1)', 'mailto:a@example.com', 'nonsense', '']) {
    assert.equal(isWebUrl(u), false, u)
  }
})

test('in-app navigation: the export, or the dev server by exact origin', () => {
  const dev = 'http://localhost:3000'
  assert.ok(isAppUrl('app://-/index.html', null))
  assert.ok(isAppUrl('http://localhost:3000/x', dev))
  assert.equal(isAppUrl('http://localhost.evil.example/', dev), false)
  assert.equal(isAppUrl('http://localhost:3000/x', null), false)
})
