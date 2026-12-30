import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const dist = new URL('../../../dist-staging/', import.meta.url)
const require = createRequire(new URL('../../../../Customer/package.json', import.meta.url))
const origin = 'https://admin-fixture.invalid'

test('compiled refund requests keep operational decisions and provider outcomes separate', {
  skip: !process.env.CHROME_BIN, timeout: 60000
}, async t => {
  const { chromium } = require('playwright-core')
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN, args: ['--disable-background-networking']
  })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' })
  page.setDefaultTimeout(8000)
  let actor = { id: 1, permissions: ['payments.view', 'payments.create'] }
  const payment = { paymentId: '22', orderReference: 'SWO-REFUND-FIXTURE', paymentReference: 'SWP-REFUND-FIXTURE', paymentStatus: 'paid' }
  const history = [
    { refundId: '20', state: 'requested', requestedBy: '1', requestedAt: '2026-12-15T02:00:00Z',
      reason: 'customer_return', amount: '15.00', refundReference: 'FIXTURE-REQUEST' },
    { refundId: '18', state: 'submitted', requestedBy: '3', approvedBy: '2', requestedAt: '2026-12-15T02:00:00Z',
      approvedAt: '2026-12-15T02:05:00Z', reason: 'billing_correction', amount: '6.00',
      refundReference: 'FIXTURE-AMBIGUOUS', providerStatus: 'unknown', failureCategory: 'ACCEPTANCE_UNKNOWN' },
    { refundId: '17', state: 'submitted', requestedBy: '3', approvedBy: '2', requestedAt: '2026-12-15T01:00:00Z',
      approvedAt: '2026-12-15T01:10:00Z', reason: 'customer_return', amount: '9.00',
      refundReference: 'FIXTURE-PENDING', providerStatus: 'pending' }
  ]
  const writes = []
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
    if (url.pathname.endsWith('/operations/transactions')) {
      assert.equal(url.searchParams.get('reference'), payment.orderReference)
      return route.fulfill({ headers, json: { rows: [payment], hasMore: false } })
    }
    if (url.pathname.endsWith('/operations/refunds')) return route.fulfill({ headers, json: { rows: [], hasMore: false } })
    if (url.pathname.endsWith('/refund-workflow/payments/22')) {
      if (req.method() === 'POST') {
        const body = req.postDataJSON()
        writes.push(body)
        history.unshift({ refundId: '21', state: 'requested', requestedBy: String(actor.id),
          requestedAt: '2026-12-15T02:15:00Z', reason: body.reason, amount: body.amount,
          providerStatus: null, refundReference: 'FIXTURE-NEW' })
        return route.fulfill({ headers, json: { refundId: '21', state: 'requested' } })
      }
      const reserved = history.filter(row => ['requested', 'approved', 'prepared'].includes(row.state) ||
        ['pending', 'unknown'].includes(row.providerStatus)).reduce((total, row) => total + Number(row.amount), 0)
      return route.fulfill({ headers, json: { ...payment, dispatchEnabled: false, currency: 'LKR', reason: null,
        balance: { originalAmount: '130.00', completedAmount: '0.00',
          reservedAmount: reserved.toFixed(2), availableAmount: (130 - reserved).toFixed(2) },
        requests: history } })
    }
    const action = /\/refund-workflow\/requests\/(\d+)\/(approve|reject|prepare)$/.exec(url.pathname)
    if (action && req.method() === 'POST') {
      const [, id, decision] = action
      assert.deepEqual(req.postDataJSON(), { confirmed: true })
      writes.push([id, decision])
      const row = history.find(row => row.refundId === id)
      row.state = { approve: 'approved', reject: 'rejected', prepare: 'prepared' }[decision]
      if (decision === 'approve') {
        row.approvedBy = String(actor.id)
        row.approvedAt = '2026-12-15T03:00:00Z'
      }
      return route.fulfill({ headers, json: row })
    }
    return route.fulfill({ headers, json: { data: [] } })
  })

  async function open() {
    await page.goto(origin + '/admin/gateway/refunds')
    await page.getByRole('searchbox', { name: 'Order or payment reference' }).fill(payment.orderReference)
    await page.getByRole('button', { name: 'Find payment' }).click()
    await page.getByRole('heading', { name: /SWO-REFUND-FIXTURE/ }).waitFor()
  }
  async function capture(file) {
    if (!process.env.REFUND_SCREENSHOTS) return
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.waitForFunction(() => {
      const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect()
      const content = document.querySelector('.main-section')?.getBoundingClientRect()
      return window.scrollY <= 1 && sidebar && content &&
        (window.innerWidth <= 768 ? sidebar.right <= 1 : content.left >= sidebar.right - 1)
    })
    await mkdir(process.env.REFUND_SCREENSHOTS, { recursive: true })
    await page.screenshot({ path: join(process.env.REFUND_SCREENSHOTS, file), fullPage: true, animations: 'disabled' })
  }
  function row(reference) {
    return page.locator('.refund-record').filter({ hasText: reference })
  }

  await open()
  assert.equal(await page.getByRole('button', { name: 'Approve', exact: true }).count(), 0)
  await page.getByLabel('Refund amount in LKR').fill('30.00')
  await page.getByLabel('Refund reason').selectOption('customer_return')
  assert.equal(await page.getByRole('button', { name: 'Submit refund request' }).isDisabled(), true)
  await page.getByRole('checkbox', { name: 'Confirm amount and reason' }).check()
  await page.getByRole('button', { name: 'Submit refund request' }).click()
  await row('FIXTURE-NEW').getByText(/Awaiting approval/).waitFor()
  assert.equal(writes[0].amount, '30.00')
  assert.match(writes[0].idempotencyKey, /^[0-9a-f-]{36}$/)
  await capture('refund-requests-desktop.png')

  actor = { id: 2, permissions: ['payments.view', 'payments.update'] }
  await open()
  assert.equal(await page.getByRole('button', { name: 'Submit refund request' }).count(), 0)
  await row('FIXTURE-NEW').getByRole('button', { name: 'Approve', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm decision' }).click()
  await row('FIXTURE-NEW').getByText(/^Approved ·/).waitFor()
  assert.equal(await row('FIXTURE-NEW').getByText('Verified completion').count(), 0)
  await row('FIXTURE-REQUEST').getByRole('button', { name: 'Reject', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm decision' }).click()
  await row('FIXTURE-REQUEST').getByText(/^Rejected ·/).waitFor()
  await row('FIXTURE-NEW').getByRole('button', { name: 'Prepare execution' }).click()
  await page.getByRole('button', { name: 'Confirm decision' }).click()
  await row('FIXTURE-NEW').getByText(/^Prepared for execution ·/).waitFor()
  await row('FIXTURE-AMBIGUOUS').getByText('Unknown provider outcome').waitFor()
  await row('FIXTURE-PENDING').getByText('Pending provider outcome').waitFor()
  assert.deepEqual(writes.slice(1), [['21', 'approve'], ['20', 'reject'], ['21', 'prepare']])

  await page.setViewportSize({ width: 390, height: 844 })
  const bounds = await page.locator('.refund-panel').evaluate(panel => [panel.scrollWidth, panel.clientWidth])
  assert.ok(bounds[0] <= bounds[1] + 2, JSON.stringify(bounds))
  await capture('refund-approval-mobile.png')
  actor = { id: 4, permissions: ['payments.view'] }
  await open()
  assert.equal(await page.getByRole('button', { name: /^(Approve|Reject|Withdraw|Prepare execution|Submit refund request)$/ }).count(), 0)
  assert.equal(writes.length, 4)
})
