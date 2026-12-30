import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '../../../../Frontend/Customer/node_modules/playwright-core/index.mjs'
import sharp from 'sharp'

export async function verify({ models, origin, staffToken, address, online, ordinary, products, image }) {
  const output = process.env.COMBO_ACCEPTANCE_OUTPUT
  await mkdir(output, { recursive: true })
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN })
  const endpoint = '/api/admin/combo-offers'
  const name = 'Acceptance Camping Kit'
  const slug = 'acceptance-camping-kit'
  const comboVariant = await models.ItemVariant.findOne({ where: { variant_sku: 'TWO-ALT-0' } })
  const office = await browser.newContext({ extraHTTPHeaders: { Authorization: 'Bearer ' + staffToken } })
  const png = await sharp({ create: { width: 720, height: 620, channels: 3, background: '#9dbab0' } }).png().toBuffer()
  const auth = async (method, destination, options = {}, status = 200) => {
    const response = await office.request.fetch(origin + destination, { ...options, method })
    assert.equal(response.status(), status, await response.text())
    return response
  }
  const send = async (method, destination, options, status) => (await (await auth(method, destination, options, status)).json()).data
  let client = 0
  const contextAt = async (width, admin = false) => {
    // Each browser journey represents a different customer. Avoid sharing its
    // checkout rate-limit bucket with the other disposable browser scenarios.
    const context = await browser.newContext({ viewport: { width, height: 950 },
      extraHTTPHeaders: { 'X-Forwarded-For': '192.0.2.' + (++client) } })
    await context.route('**/*', request => request.request().url().startsWith(origin + '/') ? request.continue() : request.abort('blockedbyclient'))
    if (admin) await context.addInitScript(token => {
      localStorage.setItem('token', token)
      localStorage.setItem('admin_last_activity', String(Date.now()))
    }, staffToken)
    return context
  }
  const capture = async (page, step) => {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), step)
    await page.screenshot({ path: join(output, step + '.png'), animations: 'disabled' })
  }
  try {
    // The admin and customer steps use the very same persisted offer.
    let offer = await send('POST', endpoint, { data: { name, slug, sku: 'ACCEPTANCE-01',
      base_price: '6500.00', packaging_weight: '250', packaging_weight_unit: 'g' } }, 201)
    const id = offer.id
    const resource = endpoint + '/' + id
    const components = []
    for (const product of products.slice(0, 2)) {
      offer = await send('POST', resource + '/components', { data: { revision: offer.revision, item_id: product.item.id } })
      components.push(offer.component_id)
    }
    offer = await send('PUT', resource + '/components/' + components[0] + '/variants', { data: { revision: offer.revision,
      variants: [{ variant_id: products[0].variant.id, is_enabled: true },
        { variant_id: comboVariant.id, is_enabled: true, price_addition: '500.25', image_id: image.id }] } })
    offer = await send('PUT', resource + '/components/' + components[1] + '/variants', { data: {
      revision: offer.revision, variants: [{ variant_id: products[1].variant.id, is_enabled: true }]
    } })
    for (const role of ['cover', 'gallery']) {
      offer = await send('POST', resource + '/images', { multipart: { revision: String(offer.revision),
        role, alt_text: 'Acceptance ' + role, image: { name: role + '.png', mimeType: 'image/png', buffer: png } } }, 201)
    }
    const readiness = await send('GET', resource + '/readiness')
    assert.equal(readiness.ready, true, JSON.stringify(readiness))
    await auth('PATCH', resource + '/status', { data: { revision: offer.revision, status: 'active' } }, 409)
    const detail = await send('GET', resource)
    const stockTargets = []
    for (const component of detail.components) {
      for (const entry of component.eligibleVariants.filter(row => row.is_enabled)) {
        const stock = await models.InventoryStock.findOne({ where: { variant_id: entry.variant_id, location_id: online.id } })
        assert.ok(stock)
        await send('POST', resource + '/allocations', { data: {
          operation: 'allocate', stock_id: stock.id, eligible_variant_id: entry.id, quantity: 5, operation_key: 'phase11a-' + entry.id, reason: 'Phase 11A disposable acceptance'
        } })
        stockTargets.push({ entry, stock, before: Number(stock.quantity_on_hand), reserved: Number(stock.quantity_reserved) })
      }
    }
    const admin = await contextAt(1440, true)
    const adminPage = await admin.newPage()
    await adminPage.goto(origin + '/admin/marketing/combo-offers/' + id + '/edit?section=review')
    await adminPage.getByText('Configuration ready', { exact: true }).waitFor()
    await capture(adminPage, '01-admin-ready-and-allocated')

    // The public status endpoint remains blocked. The harness owns this
    // fixture state on the already verified socket-only database.
    await models.ComboOffer.update({ status: 'active', show_on_homepage: true }, { where: { id } })
    const purchases = []
    for (const width of [1440, 768, 390]) {
      const context = await contextAt(width)
      const page = await context.newPage()
      page.setDefaultTimeout(12000)
      const exceptions = []
      page.on('pageerror', error => exceptions.push(error.message))
      await page.goto(origin + '/')
      const home = page.getByRole('region', { name: 'Combo Offers' })
      await home.getByRole('link', { name: 'View Combo: ' + name }).waitFor()
      if (width === 1440) {
        await home.scrollIntoViewIfNeeded()
        await capture(page, '02-discovery')
      }
      await home.getByRole('link', { name: 'View Combo: ' + name }).click()
      const wizard = page.getByRole('region', { name: 'Configure your combo' })
      await wizard.locator('.vs-choice').filter({ hasText: 'Compact' }).click()
      await wizard.getByRole('button', { name: 'Confirm and Continue' }).click()
      await wizard.getByRole('heading', { name: 'Review your combo' }).waitFor()
      await wizard.getByText('Rs. 7,000.25', { exact: true }).last().waitFor()
      if (width === 1440) await capture(page, '03-configured-price')
      await wizard.getByRole('button', { name: 'Add to Cart' }).click()
      await wizard.getByRole('link', { name: 'View cart' }).click()
      await page.locator('.combo-line').getByText(name, { exact: true }).waitFor()
      if (width === 1440) await capture(page, '04-cart')
      const token = await page.evaluate(details => {
        const value = sessionStorage.getItem('guestCheckoutToken')
        sessionStorage.setItem('southWestGuestCheckoutAddress:' + value, JSON.stringify(details))
        return value
      }, address)
      assert.match(token, /^[a-f0-9]{64}$/)
      await page.goto(origin + '/checkout/' + token)
      await page.locator('.combo-checkout-line').getByText(name, { exact: true }).waitFor()
      await capture(page, '05-checkout-' + width)
      const purchase = page.waitForResponse(response => response.url() === origin + '/api/guest-checkout' &&
        response.request().method() === 'POST')
      await page.getByRole('button', { name: 'Place order', exact: false }).click()
      const response = await purchase
      assert.equal(response.status(), 201, await response.text())
      const { data: { order } } = await response.json()
      assert.equal(Number(order.total_amount), 7060.25)
      await page.getByRole('heading', { name: 'Thank you for your order!' }).waitFor()
      if (width === 1440) await capture(page, '06-cod-confirmation')
      assert.deepEqual(exceptions, [])
      await context.close()

      const invoice = await models.Invoice.findOne({ where: { order_id: order.id } })
      assert.equal(Number(invoice.total_amount), 7060.25)
      const pdf = await auth('GET', '/api/invoices/' + invoice.id + '/pdf')
      assert.match((await pdf.body()).toString('latin1'), /FINAL TOTAL: Rs\. 7,060\.25/)
      if (width === 1440) {
        await adminPage.goto(origin + '/admin/sales/orders/' + order.id)
        await adminPage.getByText('Combo packing and dispatch', { exact: true }).waitFor()
        await capture(adminPage, '07-admin-packing')
      }
      const delivery = await models.Delivery.create({ order_id: order.id, delivery_reference: 'ACCEPTANCE-' + width,
        recipient_name: address.recipient_name, address_line_1: address.address_line_1, city: address.city, country: 'Sri Lanka' })
      const moves = await models.InventoryStockMovement.count({ where: { reference_type: 'order', reference_id: order.id } })
      assert.equal(moves, 2)
      await send('PUT', '/api/deliveries/' + delivery.id, { data: {
        delivery_status: 'dispatched', courier_name: 'Fixture Courier', tracking_number: 'ACCEPT-' + width
      } })
      await delivery.reload()
      assert.equal(delivery.delivery_status, 'dispatched')
      const afterDispatch = await models.InventoryStockMovement.count({ where: { reference_type: 'order', reference_id: order.id } })
      assert.equal(afterDispatch, moves)
      purchases.push({ width, total: Number(order.total_amount), physicalMovements: moves, afterDispatch })
    }
    const balances = []
    for (const target of stockTargets) {
      const purchased = [String(comboVariant.id), String(products[1].variant.id)].includes(String(target.entry.variant_id))
      await target.stock.reload()
      assert.equal(Number(target.stock.quantity_on_hand), target.before - (purchased ? 3 : 0))
      assert.equal(Number(target.stock.quantity_reserved), target.reserved)
      const allocation = await models.ComboStockAllocation.findOne({ where: { combo_offer_item_variant_id: target.entry.id } })
      assert.equal(Number(allocation.available_quantity), purchased ? 2 : 5)
      const variant = await models.ItemVariant.findByPk(target.entry.variant_id)
      balances.push({ sku: variant.variant_sku, onHandBefore: target.before, onHandAfter: Number(target.stock.quantity_on_hand),
        reserved: target.reserved, dedicatedBefore: 5, dedicatedAfter: Number(allocation.available_quantity) })
    }
    await adminPage.goto(origin + '/admin/marketing/combo-offers/' + id + '?section=review')
    await adminPage.getByText('Configuration ready', { exact: true }).waitFor()
    await capture(adminPage, '08-remaining-inventory')

    const ordinaryContext = await contextAt(1440)
    const ordinarySession = await ordinaryContext.request.post(origin + '/api/guest-checkout/session', { data: ordinary })
    assert.equal(ordinarySession.status(), 201)
    const { token } = await ordinarySession.json()
    await ordinaryContext.addInitScript(({ token, address }) => {
      sessionStorage.setItem('guestCheckoutToken', token)
      sessionStorage.setItem('southWestGuestCheckoutAddress:' + token, JSON.stringify(address))
    }, { token, address })
    const ordinaryPage = await ordinaryContext.newPage()
    await ordinaryPage.goto(origin + '/checkout/' + token)
    await ordinaryPage.getByRole('button', { name: 'Place order', exact: false }).click()
    await ordinaryPage.getByRole('heading', { name: 'Thank you for your order!' }).waitFor()
    await capture(ordinaryPage, '09-ordinary-cod-confirmation')
    await ordinaryContext.close()
    await writeFile(join(output, 'reconciliation.json'), JSON.stringify({ location: online.name, purchases, balances }, null, 2) + '\n')
    await admin.close()
  } finally {
    await office.close()
    await browser.close()
  }
}
