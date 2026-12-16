import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const dist = new URL('../../../dist-staging/', import.meta.url)

const require = createRequire(
  new URL('../../../../Customer/package.json', import.meta.url)
)

const origin = 'https://admin-fixture.invalid'
const reportRoute = "/admin/reports"

const options = {
  skip: !process.env.CHROME_BIN,
  timeout: 90000
}

test('compiled gateway financial reporting', options, async t => {
  const { chromium } = require('playwright-core')

  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    args: ['--disable-background-networking']
  })

  t.after(() => browser.close())

  const page = await browser.newPage({
    viewport: { width: 1440, height: 1050 },
    timezoneId: 'Asia/Colombo',
    serviceWorkers: 'block'
  })

  page.setDefaultTimeout(8000)
  await page.clock.setFixedTime(new Date('2026-12-15T12:00:00+05:30'))

  await page.addInitScript(() => {
    localStorage.setItem('token', 'fixture-token')
    localStorage.setItem(
      'admin_last_activity',
      String(Date.now())
    )
  })

  const financials = {
    available: true,
    reportingScope: 'sandbox',
    environment: 'sandbox',
    provenance: 'payable_sdk_sandbox,payable_direct_sandbox',
    currency: 'LKR',
    verifiedPaymentCount: 2,
    reconciliationCount: 1,
    grossCollectedAmount: '1000.00',
    completedRefundAmount: '200.00',
    reservedRefundAmount: '100.00',
    netCollectedAmount: '800.00',
    dateBasis: 'original_payment_date',
    refundBasis: 'current_recorded_balance',
    verificationBasis: 'internal_record_consistency'
  }

  let mode = 'normal'
  let reportsAllowed = true
  const held = new Map()
  function hold(endpoint, { status = 200, message = 'Fixture report failure' } = {}) {
    let signalStarted
    let release
    const started = new Promise(resolve => { signalStarted = resolve })
    const wait = new Promise(resolve => { release = resolve })
    held.set(endpoint, { signalStarted, wait, status, message })
    return { started, release }
  }

  const requests = []
  const unexpectedWrites = []

  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())

    if (
      url.origin === origin &&
      request.resourceType() === 'document'
    ) {
      return route.fulfill({
        path: fileURLToPath(new URL('index.html', dist))
      })
    }

    if (
      url.origin === origin &&
      (
        url.pathname.startsWith('/assets/') ||
        url.pathname === '/SWLogo.png'
      )
    ) {
      return route.fulfill({
        path: fileURLToPath(
          new URL(url.pathname.slice(1), dist)
        )
      })
    }

    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET, OPTIONS'
    }

    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers })
    }

    if (request.method() !== 'GET') {
      unexpectedWrites.push(request.method() + ' ' + url.pathname)
      return route.fulfill({ status: 405, headers })
    }

    if (url.pathname.endsWith('/auth/me')) {
      return route.fulfill({
        headers,
        json: {
          data: {
            id: 1,
            email: 'operator@example.invalid',
            first_name: 'Fixture',
            permissions: reportsAllowed ? [
              'reports.view',
              'reports.sales.view',
              'reports.payments.view',
              'reports.products.view',
              'reports.inventory.view',
              'payments.view',
              'orders.view',
              'invoices.view',
              'products.view',
              'inventory.view',
              'dashboard.view'
            ] : ['dashboard.view']
          }
        }
      })
    }

    const marker = '/reports/'

    if (!url.pathname.includes(marker)) {
      return route.fulfill({
        headers,
        json: { data: [] }
      })
    }

    const endpoint = url.pathname.split(marker)[1]
    const responseMode = mode

    requests.push({
      endpoint,
      query: url.search,
      mode
    })

    const deferred = held.get(endpoint)
    if (deferred) {
      held.delete(endpoint)
      deferred.signalStarted(url)
      await deferred.wait
      if (deferred.status !== 200) {
        return route.fulfill({ headers, status: deferred.status, json: { message: deferred.message } })
      }
    }
    if (endpoint.endsWith('/export')) {
      return route.fulfill({ headers: { ...headers,
        'access-control-expose-headers': 'content-disposition',
        'content-disposition': 'attachment; filename="fixture-financials.xlsx"'
      }, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: 'fixture-workbook' })
    }

    const data = {
      totals: {
        paymentCount: 2,
        collectedAmount: 1000
      },
      rows: Array.from({ length: 11 }, (_, index) => ({
        reference: 'Fixture row ' + String(index + 1).padStart(2, '0')
      }))
    }

    const supported = [
      'payments/collection',
      'payments/methods',
      'payments/refunds'
    ].includes(endpoint)

    if (supported) {
      data.verifiedGatewayCollections = { ...financials }

      if (responseMode === 'missing') {
        delete data.verifiedGatewayCollections
      }

      if (responseMode === 'unavailable') {
        data.verifiedGatewayCollections = {
          available: false,
          reportingScope: 'sandbox',
          reason: 'REPORTING_SCHEMA_UNAVAILABLE'
        }
      }

      if (responseMode === 'wrong-scope') {
        data.verifiedGatewayCollections.reportingScope = 'live'
      }

      if (responseMode === 'malformed') {
        data.verifiedGatewayCollections.netCollectedAmount = 'invalid'
      }

      if (responseMode === 'precision') {
        data.verifiedGatewayCollections.grossCollectedAmount =
          '9007199254740993.01'

        data.verifiedGatewayCollections.netCollectedAmount =
          '9007199254740793.01'
      }

      if (responseMode === 'wrong-currency') data.verifiedGatewayCollections.currency = 'USD'
      if (responseMode === 'wrong-provenance') data.verifiedGatewayCollections.provenance = 'synthetic_test'
      if (responseMode === 'wrong-basis') data.verifiedGatewayCollections.dateBasis = 'refund_completion_date'
      if (responseMode === 'invalid-count') data.verifiedGatewayCollections.verifiedPaymentCount = Number.MAX_SAFE_INTEGER + 1
      if (responseMode === 'inconsistent-amounts') data.verifiedGatewayCollections.netCollectedAmount = '800.01'
      if (responseMode === 'different') {
        data.verifiedGatewayCollections.grossCollectedAmount = '999999.00'
        data.verifiedGatewayCollections.netCollectedAmount = '999799.00'
      }
    }

    return route.fulfill({
      headers,
      json: { success: true, data }
    })
  })

  const panel = page.locator('.gateway-financial-panel')

  async function category(name) {
    await page.locator('.category-button').filter({
      has: page.locator('strong', { hasText: name })
    }).click()
  }

  async function report(name) {
    await page.getByRole('button', {
      name,
      exact: true
    }).click()
  }

  async function metric(label, expected) {
    const card = panel.locator('.summary-card').filter({
      has: page.getByText(label, { exact: true })
    })

    await card.getByText(expected, {
      exact: true
    }).waitFor()
  }

  async function unavailable() {
    await panel.getByText(
      'Gateway financial data is unavailable or incomplete.',
      { exact: false }
    ).waitFor()

    assert.equal(
      await panel.locator('.summary-card').count(),
      0
    )
  }

  async function capture(name) {
    const directory = process.env.GATEWAY_SCREENSHOTS
    if (!directory) return

    await mkdir(directory, { recursive: true })
    await page.waitForFunction(() => {
      const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect()
      const content = document.querySelector('.main-section')?.getBoundingClientRect()
      return sidebar && content && (window.innerWidth <= 768
        ? sidebar.right <= 1
        : content.left >= sidebar.right - 1)
    })

    await page.screenshot({
      path: join(directory, name + '.png'),
      fullPage: true,
      animations: 'disabled'
    })
  }

  await page.goto(origin + reportRoute)

  await page.getByRole('heading', {
    name: 'Reports',
    exact: true
  }).waitFor()

  await category('Payments')

  // FR-01: All six financial metrics.
  await panel.getByText('PAYable Sandbox', {
    exact: true
  }).waitFor()

  await metric('Gross card collections', 'LKR 1,000.00')
  await metric('Completed refunds', 'LKR 200.00')
  await metric('Reserved refunds', 'LKR 100.00')
  await metric('Net card collections', 'LKR 800.00')
  await metric('Consistent payment records', '2')
  await metric('Inconsistent scoped records', '1')

  // FR-10: Reconciliation warning.
  await panel.getByText(
    'Inconsistent scoped payment records are excluded',
    { exact: false }
  ).waitFor()

  // FR-14: Existing totals are preserved.
  await page.getByText('Payment Count', {
    exact: true
  }).waitFor()

  await page.getByText('Fixture row 01', { exact: true }).waitFor()
  await page.getByRole('combobox', { name: 'Rows per page' }).selectOption('10')
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await page.getByText('Fixture row 11', { exact: true }).waitFor()
  await page.getByRole('searchbox', { name: 'Search records' }).fill('Fixture row 02')
  await page.getByText('Fixture row 02', { exact: true }).waitFor()
  assert.equal(await page.getByText('Fixture row 11', { exact: true }).count(), 0)
  await page.getByRole('searchbox', { name: 'Search records' }).fill('')
  const beforeRepeat = requests.length
  await report('Payment Collection')
  await metric('Net card collections', 'LKR 800.00')
  assert.equal(requests.length, beforeRepeat, 'FR-15: Active report selection should not refetch')
  await capture('financial-report-collection')

  // FR-02: Payment methods.
  await report('Payment Methods')
  await metric('Net card collections', 'LKR 800.00')

  // FR-03: Refund status.
  await report('Refund Status')
  await metric('Completed refunds', 'LKR 200.00')

  // FR-04: Transactions do not show the summary.
  await report('Transactions')
  await panel.waitFor({ state: 'detached' })

  // FR-05: Other report categories.
  for (const name of ['Sales', 'Products', 'Inventory']) {
    await category(name)
    await panel.waitFor({ state: 'detached' })
    await page.getByText('Fixture row 01', { exact: true }).waitFor()
  }

  // FR-06: Exact decimal precision.
  mode = 'precision'
  await category('Payments')

  await metric(
    'Gross card collections',
    'LKR 9,007,199,254,740,993.01'
  )

  await page.setViewportSize({ width: 390, height: 844 })
  await metric('Gross card collections', 'LKR 9,007,199,254,740,993.01')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 })
    const dimensions = await panel.evaluate(element => ({
      viewport: window.innerWidth,
      panel: element.clientWidth,
      scroll: element.scrollWidth,
      children: Array.from(element.querySelectorAll('*'))
        .filter(child => child.getBoundingClientRect().right > element.getBoundingClientRect().right + 2)
        .slice(0, 10).map(child => [child.tagName, child.className, child.getBoundingClientRect().width])
    }))
    assert.ok(dimensions.panel >= width - 80 && dimensions.scroll <= dimensions.panel + 2, JSON.stringify(dimensions))
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await capture('financial-report-mobile')
  await page.setViewportSize({ width: 1440, height: 1050 })

  // FR-07 to FR-09: Missing, unavailable and invalid data.
  for (const invalidMode of [
    'missing',
    'unavailable',
    'wrong-scope', 'wrong-currency', 'wrong-provenance', 'wrong-basis',
    'malformed', 'invalid-count', 'inconsistent-amounts'
  ]) {
    mode = invalidMode

    await report('Payment Methods')
    await unavailable()

    await report('Payment Collection')
    await unavailable()
  }

  await capture('financial-report-unavailable')

  // Restore valid data.
  mode = 'normal'
  await report('Payment Methods')
  await metric('Net card collections', 'LKR 800.00')

  // FR-11: Invalid dates clear the financial summary.
  const dates = page.locator('input[type="date"]')

  assert.equal(await dates.count(), 2)

  const originalStart = await dates.nth(0).inputValue()

  await dates.nth(0).fill('2099-12-31')

  await page.getByText(
    'The start date cannot be after the end date.',
    { exact: true }
  ).waitFor()

  await panel.waitFor({ state: 'detached' })

  await dates.nth(0).fill(originalStart)
  await metric('Net card collections', 'LKR 800.00')

  await dates.nth(0).fill('')
  await page.getByText('Please select both a start date and an end date.', { exact: true }).waitFor()
  await panel.waitFor({ state: 'detached' })
  await dates.nth(0).fill(originalStart)
  await metric('Net card collections', 'LKR 800.00')

  async function flush(old, endpoint) {
    const responseEvent = page.waitForResponse(response =>
      new URL(response.url()).pathname.endsWith('/reports/' + endpoint))
    old.release()
    await (await responseEvent).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }

  // FR-12: Stale report and date-range responses.
  mode = 'different'
  const oldCollection = hold('payments/collection')
  await report('Payment Collection')
  await oldCollection.started
  mode = 'normal'
  await report('Payment Methods')
  await metric('Gross card collections', 'LKR 1,000.00')
  await flush(oldCollection, 'payments/collection')
  await metric('Gross card collections', 'LKR 1,000.00')
  assert.equal(await panel.getByText('LKR 999,999.00', { exact: true }).count(), 0)

  mode = 'different'
  const oldDates = hold('payments/methods')
  await dates.nth(0).fill('2026-01-01')
  const oldQuery = await oldDates.started
  assert.equal(oldQuery.searchParams.get('startDate'), '2026-01-01')
  mode = 'normal'
  await dates.nth(0).fill('2026-01-02')
  await metric('Gross card collections', 'LKR 1,000.00')
  await flush(oldDates, 'payments/methods')
  await metric('Gross card collections', 'LKR 1,000.00')

  // FR-16: Stale failures cannot clear a newer loading state, and stale
  // successes cannot replace a newer failure.
  const oldFailure = hold('payments/collection', { status: 500 })
  await report('Payment Collection')
  await oldFailure.started
  const latest = hold('payments/refunds', { status: 500, message: 'Current fixture failure' })
  await report('Refund Status')
  await latest.started
  await flush(oldFailure, 'payments/collection')
  await page.getByText('Getting your report...', { exact: true }).waitFor()
  const superseded = hold('payments/methods')
  await report('Payment Methods')
  await superseded.started
  await flush(latest, 'payments/refunds')
  await page.getByText('Getting your report...', { exact: true }).waitFor()
  const current = hold('payments/collection', { status: 500, message: 'Latest selected report failed' })
  await report('Payment Collection')
  await current.started
  await flush(current, 'payments/collection')
  await page.getByText('Latest selected report failed', { exact: true }).waitFor()
  await flush(superseded, 'payments/methods')
  await page.getByText('Latest selected report failed', { exact: true }).waitFor()
  await panel.waitFor({ state: 'detached' })

  // FR-18: Export uses the selected report and exact date range.
  await report('Refund Status')
  await metric('Net card collections', 'LKR 800.00')
  const startDate = await dates.nth(0).inputValue()
  const endDate = await dates.nth(1).inputValue()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Download Excel' }).click()
  assert.equal((await download).suggestedFilename(), 'fixture-financials.xlsx')
  const exportRequest = requests.find(item => item.endpoint === 'payments/refunds/export')
  assert.ok(exportRequest)
  const datesSent = new URLSearchParams(exportRequest.query)
  assert.equal(datesSent.get('startDate'), startDate)
  assert.equal(datesSent.get('endDate'), endDate)

  const failedExport = hold('payments/refunds/export', { status: 500 })
  await page.getByRole('button', { name: 'Download Excel' }).click()
  await failedExport.started
  await report('Payment Methods')
  await metric('Net card collections', 'LKR 800.00')
  await flush(failedExport, 'payments/refunds/export')
  await metric('Net card collections', 'LKR 800.00')
  assert.equal(await page.getByRole('alert').count(), 0)

  // FR-17: A signed-in user lacking reports.view cannot reach report APIs.
  const requestCount = requests.length
  reportsAllowed = false
  await page.goto(origin + reportRoute)
  await page.getByRole('heading', { name: /access denied/i }).waitFor()
  assert.equal(requests.length, requestCount)

  assert.deepEqual(unexpectedWrites, [])

  for (const endpoint of [
    'payments/collection',
    'payments/methods',
    'payments/refunds',
    'payments/transactions'
  ]) {
    assert.ok(
      requests.some(item => item.endpoint === endpoint),
      `Expected request: ${endpoint}`
    )
  }

  console.log('All financial reporting browser scenarios completed.')
})
