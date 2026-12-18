import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const require = createRequire(new URL('../../../../Frontend/Customer/package.json', import.meta.url))
const { chromium } = require('playwright-core')
const listing = '/admin/marketing/combo-offers'
const apiPath = '/api/admin/combo-offers'

export async function runComboAdminBrowser({ origin, authorToken, viewerToken, outsiderToken, systemAdminToken, png }) {
  const screenshotDir = process.env.COMBO_ADMIN_SCREENSHOTS
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true })
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN,
    args: ['--disable-background-networking']
  })
  const errors = []
  async function context(token, width = 1440, height = 1000) {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: width < 900, serviceWorkers: 'block' })
    await ctx.addInitScript(value => {
      if (value) localStorage.setItem('token', value)
      localStorage.setItem('admin_last_activity', String(Date.now()))
    }, token)
    await ctx.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort())
    const page = await ctx.newPage()
    page.setDefaultTimeout(9000)
    page.on('pageerror', error => errors.push(error.message))
    return page
  }

  const heading = (page, name) => page.getByRole('heading', { name, exact: true })
  const button = (page, name) => page.getByRole('button', { name, exact: true })
  const pathMatch = (response, method, suffix) => response.request().method() === method &&
    new URL(response.url()).pathname === apiPath + suffix
  const switchTab = async (page, name) => { await button(page, name).click() }
  const screen = async (page, name) => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
    if (screenshotDir) await page.screenshot({ path: join(screenshotDir, `${name}.png`), animations: 'disabled' })
  }

  async function request(method, suffix, payload, expected = 200) {
    const response = await fetch(origin + apiPath + suffix, {
      method, headers: { Authorization: `Bearer ${authorToken}`, 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
      signal: AbortSignal.timeout(8000)
    })
    const json = await response.json()
    assert.equal(response.status, expected, JSON.stringify(json))
    return json.data
  }

  try {
    const outsider = await context(outsiderToken)
    await outsider.goto(origin + listing)
    await outsider.getByText(/you do not have permission|access denied/i).first().waitFor()
    assert.equal(await outsider.getByRole('link', { name: 'Combo Offers', exact: true }).count(), 0)
    await outsider.context().close()

    const viewer = await context(viewerToken)
    await viewer.goto(origin + listing)
    await heading(viewer, 'Combo Offers').waitFor()
    await viewer.getByRole('link', { name: 'Combo Offers', exact: true }).waitFor()
    assert.equal(await viewer.getByRole('link', { name: 'Create Combo', exact: true }).count(), 0)
    await viewer.goto(origin + listing + '/create')
    await viewer.getByText(/you do not have permission|access denied/i).first().waitFor()
    await viewer.context().close()

    const systemAdmin = await context(systemAdminToken)
    await systemAdmin.goto(origin + listing)
    await heading(systemAdmin, 'Combo Offers').waitFor()
    const refreshed = systemAdmin.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/me')
    await systemAdmin.reload()
    assert.equal((await refreshed).status(), 200)
    await systemAdmin.getByRole('link', { name: 'Combo Offers', exact: true }).waitFor()
    await systemAdmin.getByRole('link', { name: 'Create Combo', exact: true }).click()
    await systemAdmin.getByLabel('Combo name').fill('Protected Admin browser draft')
    await systemAdmin.getByLabel('SKU', { exact: true }).fill('ADMIN-BROWSER')
    await systemAdmin.getByLabel('URL slug').fill('admin-browser')
    await systemAdmin.getByLabel('Base price (LKR)').fill('5000')
    await button(systemAdmin, 'Create draft').click()
    await systemAdmin.waitForURL('**/combo-offers/*/edit')
    await heading(systemAdmin, 'Protected Admin browser draft').waitFor()
    await systemAdmin.getByLabel('Combo name').fill('Protected Admin browser draft revised')
    await button(systemAdmin, 'Save basic information').click()
    await heading(systemAdmin, 'Protected Admin browser draft revised').waitFor()
    await systemAdmin.context().close()

    const page = await context(authorToken)
    await page.goto(origin + listing)
    await heading(page, 'Combo Offers').waitFor()
    await page.getByRole('link', { name: 'Combo Offers', exact: true }).waitFor()
    await page.getByLabel('Search combos').fill('Camping')
    await page.getByLabel('Status', { exact: true }).selectOption('archived')
    await page.getByRole('row').filter({ hasText: 'Camping' }).filter({ hasText: 'archived' }).first().waitFor()
    await page.getByRole('link', { name: 'Create Combo', exact: true }).click()
    await page.getByLabel('Combo name').fill('Weekend Camping Kit')
    await page.getByLabel('SKU', { exact: true }).fill('WEEKEND-KIT')
    await page.getByLabel('URL slug').fill('weekend-camping-kit')
    await page.getByLabel('Base price (LKR)').fill('-1')
    await button(page, 'Create draft').click()
    await page.getByText('Enter a positive LKR amount with up to two decimals.').waitFor()
    await page.getByLabel('Base price (LKR)').fill('6000.00')
    await page.locator('input[name=packaging_weight]').fill('250')
    await page.locator('select[name=packaging_weight_unit]').selectOption('g')
    await button(page, 'Create draft').click()
    await page.waitForURL('**/combo-offers/*/edit')
    await heading(page, 'Weekend Camping Kit').waitFor()
    assert.equal(Number(await page.locator('input[name=packaging_weight]').inputValue()), 250)
    await screen(page, 'combo-packaging-weight')
    const id = new URL(page.url()).pathname.split('/').at(-2)

    async function add(page, product, term = product) {
      const search = page.getByLabel('Find a catalogue product')
      await search.fill(term)
      const wait = page.waitForResponse(response => pathMatch(response, 'POST', `/${id}/components`))
      await button(page, `Add ${product}`).click()
      assert.equal((await wait).status(), 200)
      await button(page, `${product} already selected`).waitFor()
    }
    await page.getByLabel('Description').fill('Unsaved notes travel between sections')
    page.once('dialog', dialog => dialog.dismiss())
    await page.getByRole('link', { name: 'View offer', exact: true }).click()
    assert.ok(page.url().endsWith('/edit'))
    await switchTab(page, 'Products')
    await add(page, 'BANK', 'BANK-LARGE')
    await add(page, 'BULB')
    assert.equal(await button(page, 'BULB already selected').isDisabled(), true)
    await button(page, 'Move BULB up').focus()
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => document.querySelector('#combo-products-title')?.closest('section')?.querySelector('li h3')?.textContent === 'BULB')
    const included = page.locator('section').filter({ has: heading(page, 'Included products') }).locator('ol > li');
    await included.filter({ hasText: 'BANK' }).dragTo(included.filter({ hasText: 'BULB' }));
    await page.waitForFunction(() => document.querySelector('#combo-products-title')?.closest('section')?.querySelector('li h3')?.textContent === 'BANK')

    await switchTab(page, 'Basic information')
    assert.equal(await page.getByLabel('Description').inputValue(), 'Unsaved notes travel between sections')
    await button(page, 'Save basic information').click()
    await page.getByText('Changes saved.', { exact: true }).waitFor()

    await switchTab(page, 'Variants')
    const bank = page.locator('article.co-record').filter({ has: heading(page, 'BANK') })
    await bank.getByRole('button', { name: 'Configure variants' }).click()
    const large = bank.locator('section.co-record').filter({ has: heading(page, 'Large') })
    await large.getByLabel('Eligible for this combo').check()
    await large.getByLabel('Additional price (LKR)').fill('1000.00')
    await switchTab(page, 'Images')
    await switchTab(page, 'Variants')
    assert.equal(await large.getByLabel('Additional price (LKR)').inputValue(), '1000.00')
    await bank.getByRole('button', { name: 'Save variants' }).click()
    await bank.getByText(/BANK-LARGE · Eligible/).waitFor()

    await switchTab(page, 'Images')
    const files = name => ({ name: `${name}.png`, mimeType: 'image/png', buffer: png })
    const crop = page.getByRole('dialog', { name: 'Crop cover image' })
    const cropUpload = crop.getByRole('button', { name: 'Crop & upload', exact: true })

    const upload = page.waitForResponse(response => pathMatch(response, 'POST', `/${id}/images`))
    await page.getByLabel('Upload cover', { exact: true }).setInputFiles(files('cover'))
    assert.equal((await upload).status(), 201)
    assert.equal(await crop.count(), 0)
    await page.getByRole('img', { name: 'Offer cover' }).waitFor()

    const sharp = (await import('sharp')).default
    const cropBuffer = await sharp({
      create: {
        width: 1200,
        height: 800,
        channels: 3,
        background: '#2468aa'
      }
    }).png().toBuffer()

    await page.getByLabel('Replace cover', { exact: true }).setInputFiles({
      name: 'replacement.png',
      mimeType: 'image/png',
      buffer: cropBuffer
    })
    await crop.waitFor()
    page.once('dialog', dialog => dialog.accept())
    const replace = page.waitForResponse(response => pathMatch(response, 'POST', `/${id}/images`))
    await cropUpload.click()
    assert.equal((await replace).status(), 201)
    await crop.waitFor({ state: 'hidden' })
    await page.waitForFunction(() => Boolean(document.querySelector('input[type=file][multiple]:not(:disabled)')))
    await page.getByLabel('Upload gallery images').setInputFiles([files('gallery-1'), files('gallery-2')])
    await heading(page, 'Gallery image 2').waitFor()
    await button(page, 'Move gallery image 2 up').click()
    const galleryOne = page.locator('article').filter({ has: heading(page, 'Gallery image 1') })
    await galleryOne.getByRole('button', { name: 'Use as cover' }).click()
    await page.getByText('Changes saved.', { exact: true }).waitFor()
    page.once('dialog', dialog => dialog.accept())
    await button(page, 'Remove gallery image 2').click()
    await heading(page, 'Gallery image 2').waitFor({ state: 'hidden' })

    await switchTab(page, 'Pricing, inventory & review')
    await page.getByText('Configuration ready', { exact: true }).waitFor()
    await page.getByText('LKR 7,000.00', { exact: true }).first().waitFor()
    assert.equal(await button(page, 'Allocate stock').isDisabled(), true)
    assert.equal(await button(page, 'Publish Combo Offer').isDisabled(), true)

    let snapshot = await request('GET', `/${id}`)
    const selected = snapshot.components.map(component => component.eligibleVariants.find(row => row.is_enabled))
    const inventory = await request('GET', `/${id}/inventory`)
    const fixtureAllocations = []
    for (const entry of selected) {
      const row = inventory.stock.find(row => row.variant_id === entry.variant_id)
      const body = { stock_id: row.stock_id, eligible_variant_id: entry.id }
      await request('POST', `/${id}/allocations`, { ...body, operation: 'allocate', quantity: 3, operation_key: `browser-fixture-${entry.id}` })
      fixtureAllocations.push(body)
    }
    await page.reload()
    await page.getByText('Configuration ready', { exact: true }).waitFor()
    await page.getByLabel('Allocation history').selectOption({ index: 1 })
    await page.getByText(/allocate · 3.000 · Balance 3.000/).waitFor()

    const mobile = await context(authorToken, 390, 844)
    await mobile.goto(origin + `${listing}/${id}?section=review`)
    await mobile.getByText('Configuration ready', { exact: true }).waitFor()
    await mobile.getByText('LKR 7,000.00', { exact: true }).first().waitFor()
    await button(mobile, 'Open navigation').click()
    await mobile.getByRole('link', { name: 'Combo Offers', exact: true }).first().waitFor()
    await mobile.locator('.sidebar-overlay').click({ position: { x: 365, y: 300 } })
    await screen(mobile, 'combo-admin-mobile')
    await mobile.context().close()

    const tablet = await context(authorToken, 820, 1080)
    await tablet.goto(origin + `${listing}/${id}?section=images`)
    await tablet.getByRole('img', { name: 'Offer cover' }).waitFor()
    await screen(tablet, 'combo-admin-tablet')
    await tablet.context().close()

    for (const [index, body] of fixtureAllocations.entries()) {
      await request('POST', `/${id}/allocations`, { ...body, operation: 'release', operation_key: `browser-release-${index}` })
    }
    await switchTab(page, 'Basic information')
    await page.getByLabel('Description').fill('Local draft note')
    snapshot = await request('GET', `/${id}`)
    await request('PATCH', `/${id}`, { revision: snapshot.revision, name: 'Weekend Kit revised' })
    await button(page, 'Save basic information').click()
    await page.getByText(/Another administrator saved this offer/).waitFor()
    await button(page, 'Reload latest offer').click()
    await heading(page, 'Weekend Kit revised').waitFor()
    assert.equal(await page.getByLabel('Description').inputValue(), 'Local draft note')
    await button(page, 'Save basic information').click()
    await page.getByText('Changes saved.', { exact: true }).waitFor()

    await page.goto(origin + listing)
    await heading(page, 'Combo Offers').waitFor()
    await page.getByRole('row').filter({ hasText: 'Weekend Kit revised' }).getByText('LKR 7,000.00', { exact: true }).waitFor()
    await screen(page, 'combo-admin-desktop')
    const originalRow = page.getByRole('row').filter({ hasText: 'Weekend Kit revised' }).filter({ hasNotText: '(copy)' })
    await originalRow.getByRole('button', { name: 'Duplicate combo offer', exact: true }).click()
    const copiedRow = page.getByRole('row').filter({ hasText: 'Weekend Kit revised (copy)' })
    await copiedRow.waitFor()
    const copyHref = await copiedRow.getByRole('link', { name: 'Edit combo offer', exact: true }).getAttribute('href')
    const copyId = copyHref.split('/').at(-2)
    await copiedRow.getByRole('link', { name: 'Edit combo offer', exact: true }).click()
    await switchTab(page, 'Products')
    for (const product of ['THIRD', 'FOURTH', 'FIFTH']) {
      await page.getByLabel('Find a catalogue product').fill(product)
      const result = page.waitForResponse(response => pathMatch(response, 'POST', `/${copyId}/components`))
      await button(page, `Add ${product}`).click()
      assert.equal((await result).status(), 200)
      await button(page, `${product} already selected`).waitFor()
    }
    await page.getByText(/5 of 5 products selected/).waitFor()
    await page.getByLabel('Find a catalogue product').fill('SIXTH')
    await button(page, 'Add SIXTH').waitFor()
    assert.equal(await button(page, 'Add SIXTH').isDisabled(), true)
    page.once('dialog', dialog => dialog.accept())
    await button(page, 'Archive').click()
    await page.getByText('archived', { exact: true }).waitFor()
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
