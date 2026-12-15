import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const dist = new URL('../../../dist-staging/', import.meta.url)
const require = createRequire(new URL('../../../../Customer/package.json', import.meta.url))
const options = { skip: !process.env.CHROME_BIN, timeout: 60000 }
const origin = 'https://admin-fixture.invalid'

test('compiled admin gateway navigation, details, filters and operational review', options, async t => {
  const { chromium } = require('playwright-core')
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1440, height: 1050 }, serviceWorkers: 'block' })
  await page.addInitScript(() => {
    localStorage.setItem('token', 'fixture-token')
    localStorage.setItem('admin_last_activity', String(Date.now()))
  })
  const payment = {
    paymentId: '22', orderId: '13', orderReference: 'SWO-FIXTURE', paymentReference: 'SWP-FIXTURE',
    customer: 'guest', amount: '130.00', paymentStatus: 'paid', attemptStatus: 'confirmed',
    reservationState: 'consumed', initiatedAt: '2026-12-15T08:00:00Z', reconciliationRequired: 1,
    notificationStatus: 'failed', deliveryAttempts: 2, maskedRecipient: 'g***@***',
    failureCategory: 'acceptance_unknown', eventType: 'card_payment_confirmed', merchantReference: 'SWI-FIXTURE'
  }
  const unresolvedPayment = {
    paymentId: '23',
    orderId: '14',
    attemptId: '32',
    orderReference: 'SWO-PENDING-FIXTURE',
    paymentReference: 'SWP-PENDING-FIXTURE',
    merchantReference: 'SWI-PENDING-FIXTURE',
    customer: 'registered',
    amount: '250.00',
    currency: 'LKR',
    paymentStatus: 'pending',
    orderPaymentStatus: 'unpaid',
    attemptStatus: 'awaiting_payment',
    provenance: 'synthetic_test',
    signedDecline: 1,
    terminalOutcome: null,
    inactive: 1,
    unresolved: 1,
    dispatcherCode: null,
    reservationState: 'reserved',
    reconciliationRequired: 0,
    checkoutAt: '2024-12-15T06:00:00Z',
    initiatedAt: '2024-12-15T06:05:00Z',
    environment: 'sandbox',
    ageMinutes: 1051200
  }

  const caseRow = { ...payment, id: '8', reason: 'REFERENCE_CONFLICT', expectedAmount: '130.00',
    observedAmount: '130.00', observedCurrency: 'LKR', detectedAt: '2026-12-15T08:15:00Z' }
  const refund = {
    ...payment,
    id: '51',
    attemptId: '31',
    refundReference: 'REFUND-FIXTURE-51',
    originalAmount: '130.00',
    refundAmount: '30.00',
    refundStatus: 'completed',
    completedAmount: '30.00',
    reservedAmount: '20.00',
    remainingAmount: '80.00',
    paymentStatus: 'partially_refunded',
    providerRefundReference: 'REFUND-TXN-51',
    currency: 'LKR',
    createdAt: '2026-12-15T08:30:00Z',
    updatedAt: '2026-12-15T08:35:00Z'
  }

  const pendingRefund = {
    ...refund,
    id: '52',
    refundReference: 'REFUND-FIXTURE-52',
    refundAmount: '20.00',
    refundStatus: 'pending',
    providerRefundReference: null
  }

  const writes = []
  const fixtures = {
    overview: { attempts: 2, attemptedOrders: 2, settledPayments: 1, settledValue: '130.00',
      unresolvedPayments: 1, signedDeclines: 1, verifiedFailures: 0, verifiedCancellations: 0,
      inactivePayments: 1, reconciliationPayments: 1, reconciliationCases: 1, awaitingDelivery: 0,
      deliveryFailures: 1, ambiguousDeliveries: 1, applicationEnabled: true, unresolvedSdkValue: '0.00',
      excludedValuePayments: 1, oldestUnresolvedMinutes: 1051200, heldInventoryPayments: 1, pendingRefunds: 1 },
    transactions: { rows: [payment], hasMore: false },
    attempts: {
      rows: [
        {
          ...payment,
          attemptId: '31',
          provenance: 'synthetic_test',
          signedDecline: 0,
          inactive: 0,
          terminalOutcome: null
        },
        unresolvedPayment
      ],
      hasMore: false
    },
    unresolved: {
      rows: [unresolvedPayment],
      hasMore: false
    },
    reconciliation: { rows: [caseRow], hasMore: false },
    audit: { rows: [{ id: 'review-1', action: 'escalated', caseId: '8',
      reason: 'provider_clarification_needed', operatorId: '1', occurredAt: '2026-12-15T08:20:00Z' },
    { id: 'conflict-8', action: 'reconciliation_detected', caseId: '8', paymentId: '22',
      reason: 'REFERENCE_CONFLICT', occurredAt: '2026-12-15T08:15:00Z' }], hasMore: false },
    refunds: {
      rows: [refund, pendingRefund],
      hasMore: false
    },
    notifications: { rows: [payment], hasMore: false },
    integration: { application: 'development', environment: 'sandbox', transport: 'direct_api',
      applicationEnabled: true, merchantCredentialsPresent: true, authoritativeInquiryAvailable: false }
  }
  const paths = []
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin === origin && request.resourceType() === 'document') {
      return route.fulfill({ path: fileURLToPath(new URL('index.html', dist)) })
    }
    if (url.origin === origin && (url.pathname.startsWith('/assets/') || url.pathname === '/SWLogo.png')) {
      return route.fulfill({ path: fileURLToPath(new URL(url.pathname.slice(1), dist)) })
    }
    const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS' }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (url.pathname.endsWith('/auth/me')) return route.fulfill({ headers, json: {
      data: { id: 1, email: 'operator@example.invalid', first_name: 'Fixture', permissions: [
        'payments.view', 'payments.update', 'orders.view', 'invoices.view'
      ] }
    } })
    const marker = '/gateway-admin/operations/'
    if (!url.pathname.includes(marker)) return route.fulfill({ status: 200, headers, json: { data: [] } })
    const path = url.pathname.split(marker)[1]
    paths.push([path, url.search])
    if (path === 'payment/22') return route.fulfill({ headers, json: {
      ...payment, attempts: [{
        id: '31',
        merchantReference: 'SWI-FIXTURE',
        status: 'confirmed',
        provenance: 'synthetic_test',
        expectedAmount: '130.00',
        providerOrderReference: 'FIXTURE-ORDER-31',
        providerTransactionReference: 'FIXTURE-TXN-31',
        createdAt: '2026-12-15T08:00:00Z'
      }], invoices: [{ id: '2', reference: 'SWI-FIXTURE', total: '130.00',
        balance: '0.00', status: 'paid' }], evidence: [{
        id: '41',
        providerStatus: '1',
        amount: '130.00',
        currency: 'LKR',
        status: 'settled',
        createdAt: '2026-12-15T08:01:00Z'
      }], reviews: [], recoveries: [],
      refunds: [refund, pendingRefund],
      refundHistoryTruncated: false
    } })
    if (path === 'reconciliation/8/review') {
      writes.push(request.postDataJSON())
      caseRow.reviewStatus = request.postDataJSON().action
      return route.fulfill({ headers, json: { reviewStatus: caseRow.reviewStatus } })
    }
    if (path === 'unresolved' && url.searchParams.get('mode') === 'history') {
      assert.equal(url.searchParams.get('from'), '2026-12-01')
      return route.fulfill({ headers, json: { rows: [], hasMore: false } })
    }
    if (path === 'refunds') {
      assert.equal(request.method(), 'GET')
      const status = url.searchParams.get('refundStatus')
      const reference = url.searchParams.get('reference')

      const rows = fixtures.refunds.rows.filter(row =>
        (url.searchParams.get('mode') !== 'backlog' ||
          ['pending', 'unknown'].includes(row.refundStatus)) &&
        (!status || row.refundStatus === status) &&
        (!reference || [
          row.refundReference,
          row.orderReference,
          row.paymentReference
        ].includes(reference))
      )

      return route.fulfill({
        headers,
        json: { rows, hasMore: false }
      })
    }

    if (!Object.hasOwn(fixtures, path)) {
      assert.fail(`Unexpected gateway operation: ${path}`)
    }
    return route.fulfill({ headers, json: fixtures[path] })
  })

  async function capture(name) {
    const directory = process.env.GATEWAY_SCREENSHOTS
    if (!directory) return
    await mkdir(directory, { recursive: true })
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
    await page.waitForFunction(() => {
      const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect()
      const content = document.querySelector('.main-section')?.getBoundingClientRect()
      return window.scrollY <= 1 && sidebar && content &&
        (window.innerWidth <= 768 ? sidebar.right <= 1 : content.left >= sidebar.right - 1)
    })
    await page.screenshot({ path: join(directory, name + '.png'), fullPage: true, animations: 'disabled' })
  }

  await page.goto(origin + '/admin/gateway/overview')
  await page.getByRole('heading', { name: 'Overview', exact: true }).waitFor()
  await page.getByText('Gross card payments settled').waitFor()
  await page.getByRole('heading', { name: /Current operational backlog/ }).waitFor()
  await page.getByRole('heading', { name: /Historical payment activity/ }).waitFor()
  await capture('gateway-overview')
  await page.setViewportSize({ width: 390, height: 844 })
  await capture('gateway-overview-mobile')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('link', { name: 'Transactions', exact: true }).click()
  await page.getByRole('button', { name: 'Inspect' }).waitFor()
  await page.getByRole('searchbox', { name: 'Exact reference' }).fill('SWO-FIXTURE')
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await page.getByRole('button', { name: 'Inspect' }).click()
  await page.getByRole('heading', { name: 'Payment details' }).waitFor()
  await page.getByRole('link', { name: 'SWI-FIXTURE' }).waitFor()
  assert.ok(paths.some(([path, query]) => path === 'transactions' && query.includes('reference=SWO-FIXTURE')))
  await page.getByText(
    'FIXTURE-TXN-31', { exact: false }
  ).waitFor()

  await capture('gateway-transactions')

  await page.getByRole('link', {
    name: 'Payment Attempts',
    exact: true
  }).click()

  await page.getByRole('heading', {
    name: 'Payment Attempts',
    exact: true
  }).waitFor()

  await page.getByRole('cell', {
    name: 'SWI-PENDING-FIXTURE', exact: true
  }).waitFor()

  await page.getByRole('cell', {
    name: 'Awaiting payment', exact: true
  }).waitFor()

  assert.ok(paths.some(([path]) => path === 'attempts'))

  await capture('gateway-attempts')

  await page.getByRole('link', {
    name: 'Unresolved Payments',
    exact: true
  }).click()

  await page.getByRole('heading', {
    name: 'Unresolved Payments',
    exact: true
  }).waitFor()

  await page.getByRole('cell', {
    name: 'SWP-PENDING-FIXTURE', exact: true
  }).waitFor()

  await page.getByRole('cell', {
    name: 'Reserved', exact: true
  }).waitFor()

  await page.getByRole('cell', {
    name: 'Pending', exact: true
  }).waitFor()

  assert.ok(paths.some(([path, query]) => path === 'unresolved' && query.includes('mode=backlog')))
  assert.equal(await page.getByLabel('View', { exact: true }).inputValue(), 'backlog')
  assert.equal(await page.getByRole('button', { name: /Cancel payment|Release stock|Mark paid/ }).count(), 0)
  await capture('gateway-unresolved')
  await page.setViewportSize({ width: 390, height: 844 })
  const bounds = await page.locator('.gateway-page').evaluate(element => [element.scrollWidth, element.clientWidth])
  assert.ok(bounds[0] <= bounds[1] + 2, JSON.stringify(bounds))
  await capture('gateway-unresolved-mobile')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByLabel('View', { exact: true }).selectOption('history')
  await page.getByLabel('From', { exact: true }).fill('2026-12-01')
  await page.getByRole('button', { name: 'Apply filters' }).click()
  await page.getByText('No records match these filters.').waitFor()
  await page.getByRole('button', { name: 'Reset', exact: true }).click()
  await page.getByRole('cell', { name: 'SWP-PENDING-FIXTURE', exact: true }).waitFor()

  await page.getByRole('link', { name: 'Reconciliation', exact: true }).click()
  await page.getByRole('button', { name: 'Record review' }).click()
  await page.getByLabel('Decision').selectOption('escalated')
  await page.getByLabel('Reason', { exact: true }).selectOption('provider_clarification_needed')
  await page.getByRole('button', { name: 'Confirm review' }).click()
  try {
    await page.getByText('Operational case activity recorded.').waitFor({
      timeout: 5000
    })
  } catch (error) {
    console.log('REVIEW REQUESTS:', JSON.stringify(writes))
    console.log('API PATHS:', JSON.stringify(paths.slice(-10)))
    console.log('VISIBLE ALERTS:', await page.getByRole('alert').allTextContents())
    console.log('VISIBLE STATUS:', await page.getByRole('status').allTextContents())
    console.log('PAGE CONTENT:', await page.locator('.gateway-page').innerText())
    throw error
  }
  await page.getByText('Escalated', { exact: true }).waitFor()
  assert.deepEqual(writes, [{ action: 'escalated', reason: 'provider_clarification_needed' }])
  await capture('gateway-reconciliation')

  await page.getByRole('link', {
    name: 'Refund Management', exact: true
  }).click()

  await page.getByRole('heading', {
    name: 'Refund Management', exact: true
  }).waitFor()

  assert.equal(await page.getByRole('cell', {
    name: 'REFUND-FIXTURE-51', exact: true
  }).count(), 0)

  await page.getByRole('cell', {
    name: 'REFUND-FIXTURE-52', exact: true
  }).waitFor()

  assert.equal(await page.getByRole('cell', {
    name: 'Completed', exact: true
  }).count(), 0)

  await page.getByRole('cell', {
    name: 'Pending', exact: true
  }).waitFor()

  assert.equal(await page.getByRole('button', {
    name: /execute refund|create refund|approve refund|issue refund/i
  }).count(), 0)

  await capture('gateway-refunds')

  await page.getByLabel('View', { exact: true }).selectOption('history')
  await page.getByLabel('Refund status').selectOption('completed')

  await page.getByRole('searchbox', {
    name: 'Exact reference'
  }).fill('REFUND-FIXTURE-51')

  await page.getByRole('button', {
    name: 'Apply filters'
  }).click()

  await page.getByRole('cell', {
    name: 'REFUND-FIXTURE-52', exact: true
  }).waitFor({ state: 'detached' })

  assert.ok(paths.some(([path, query]) => {
    const params = new URLSearchParams(query)
    return path === 'refunds' &&
      params.get('refundStatus') === 'completed' &&
      params.get('reference') === 'REFUND-FIXTURE-51'
  }))

  await page.getByRole('button', {
    name: 'Inspect', exact: true
  }).click()

  await page.getByRole('heading', {
    name: 'Refund history', exact: true
  }).waitFor()

  await page.getByText(
    'Provider reference REFUND-TXN-51',
    { exact: false }
  ).waitFor()

  await capture('gateway-refund-details')

  assert.deepEqual(writes, [{
    action: 'escalated',
    reason: 'provider_clarification_needed'
  }])

  await page.getByRole('link', { name: 'Notifications', exact: true }).click()
  await page.getByText('g***@***').waitFor()
  assert.equal(await page.getByRole('button', { name: /retry|resend/i }).count(), 0)
  await capture('gateway-notifications')
  await page.getByRole('link', { name: 'Audit Log', exact: true }).click()
  await page.getByText('Reconciliation detected', { exact: true }).waitFor()
  await capture('gateway-audit')
  await page.getByRole('link', { name: 'Integration Status', exact: true }).click()
  await page.getByText('Authoritative provider inquiry', { exact: true }).waitFor()
  await page.getByText('PAYable Direct API', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /connection|provider status/i }).count(), 0)
  await capture('gateway-integration')
})
