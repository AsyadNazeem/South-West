import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const dist = new URL('../../../dist-staging/', import.meta.url)
const require = createRequire(new URL('../../../../Customer/package.json', import.meta.url))
const origin = 'https://admin-fixture.invalid'

test('compiled notifications show masked retry eligibility and require authorized confirmation', {
  skip: !process.env.CHROME_BIN, timeout: 60000
}, async t => {
  const { chromium } = require('playwright-core')
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN, args: ['--disable-background-networking']
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(8000)
  let actor = { id: 7, permissions: ['payments.view', 'payments.update'] }
  const rows = [
    { paymentId: '22', orderReference: 'SWO-NOTIFICATION-FIXTURE', paymentReference: 'SWP-NOTIFICATION-FIXTURE' },
    { paymentId: '23', orderReference: 'SWO-REVIEW-FIXTURE', paymentReference: 'SWP-REVIEW-FIXTURE' }
  ]
  const attempts = []
  const timestamp = '2026-12-15T03:00:00Z'
  await page.addInitScript(() => {
    localStorage.setItem('token', 'fixture-token')
    localStorage.setItem('admin_last_activity', String(Date.now()))
  })
  await page.route('**/*', async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin === origin && req.resourceType() === 'document') {
      return route.fulfill({ path: fileURLToPath(new URL('index.html', dist)) })
    }
    if (url.origin === origin && (url.pathname.startsWith('/assets/') || url.pathname === '/SWLogo.png')) {
      return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), dist)) })
    }
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS' }
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ headers, json: {
      data: { ...actor, email: 'operator@example.invalid' }
    } })
    if (url.pathname.endsWith('/operations/notifications')) {
      return route.fulfill({ headers, json: { rows: rows.map((payment, index) => ({ ...payment,
        maskedRecipient: 's***@***', eventType: 'card_payment_confirmed', notificationStatus: 'failed',
        deliveryAttempts: index ? 1 : 5, lastAttemptAt: timestamp,
        failureCategory: index ? 'acceptance_unknown' : 'not_accepted'
      })), hasMore: false } })
    }
    const retry = /notification-retries\/(22|23)$/.exec(url.pathname)
    if (retry) {
      const [, id] = retry
      const payment = rows.find(row => row.paymentId === id)
      if (req.method() === 'POST') {
        const body = req.postDataJSON()
        assert.equal(id, '22')
        assert.equal(body.confirmed, true)
        assert.match(body.idempotencyKey, /^[0-9a-f-]{36}$/)
        attempts.push(body)
        return route.fulfill({ headers, json: { paymentId: id, scheduledAt: timestamp, auditId: '1' } })
      }
      const pending = id === '22' && attempts.length > 0
      return route.fulfill({ headers, json: { ...payment, event: 'card_payment_confirmed',
        recipientMasked: 's***@***', attempts: 5, lastAttemptAt: timestamp,
        status: pending ? 'pending' : 'failed', failureCategory: id === '23' ? 'acceptance_unknown' : 'not_accepted',
        canRetry: id === '22' && !pending,
        reason: id === '23' ? 'acceptance_unknown' : pending ? 'manual_retry_scheduled' : 'eligible',
        nextRetryAt: pending ? timestamp : null,
        audit: pending ? [{ id: '1', operatorId: '7', requestedAt: timestamp, previousStatus: 'failed',
          previousFailure: 'not_accepted', previousAttempts: 5, scheduledAt: timestamp, correlationId: attempts[0].idempotencyKey }] : []
      } })
    }
    return route.fulfill({ headers, json: { data: [] } })
  })
  async function capture(file) {
    if (!process.env.NOTIFICATION_SCREENSHOTS) return
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.waitForFunction(() => {
      const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect()
      const content = document.querySelector('.main-section')?.getBoundingClientRect()
      return window.scrollY <= 1 && sidebar && content &&
        (window.innerWidth <= 768 ? sidebar.right <= 1 : content.left >= sidebar.right - 1)
    })
    await mkdir(process.env.NOTIFICATION_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.NOTIFICATION_SCREENSHOTS, file), fullPage: true, animations: 'disabled' })
  }

  const detail = page.getByRole('region', { name: 'Notification delivery and retry' })
  async function open(reference) {
    await page.getByRole('row').filter({ hasText: reference }).getByRole('button', { name: 'Inspect' }).click()
    await detail.getByText(reference, { exact: false }).waitFor()
  }

  await page.goto(origin + '/admin/gateway/notifications')
  await open('SWO-REVIEW-FIXTURE')
  await detail.getByText(/Delivery acceptance is unknown/).waitFor()
  assert.equal(await detail.getByRole('button', { name: 'Retry Notification' }).count(), 0)

  await open('SWO-NOTIFICATION-FIXTURE')
  await detail.getByText('s***@***', { exact: true }).waitFor()
  await capture('notification-retry-desktop.png')
  await detail.getByRole('button', { name: 'Retry Notification' }).click()
  await detail.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(attempts.length, 0)
  await detail.getByRole('button', { name: 'Retry Notification' }).click()
  await detail.getByRole('button', { name: 'Confirm retry' }).click()
  await detail.getByText('Notification retry queued.').waitFor()
  await detail.getByText(/Operator 7/).waitFor()
  assert.equal(attempts.length, 1)

  await page.setViewportSize({ width: 390, height: 844 })
  const bounds = await detail.evaluate(panel => [panel.scrollWidth, panel.clientWidth])
  assert.ok(bounds[0] <= bounds[1] + 2, JSON.stringify(bounds))
  await capture('notification-retry-mobile.png')

  actor = { id: 8, permissions: ['payments.view'] }
  attempts.length = 0
  await page.reload()
  await open('SWO-NOTIFICATION-FIXTURE')
  await detail.getByText(/One additional attempt is available/).waitFor()
  assert.equal(await detail.getByRole('button', { name: 'Retry Notification' }).count(), 0)
})
