import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from '../../../../Frontend/Customer/node_modules/playwright-core/index.mjs'

export async function verify({ origin, output, customerToken, staffToken, guestToken, guestOrderId,
  customerOrder, adminOrderId, draftId, mediaId }) {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  })
  try {
    for (const width of [1440, 768, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 950 }, deviceScaleFactor: 1 })
      await context.route('**/*', route => route.request().url().startsWith(origin + '/')
        ? route.continue() : route.abort('blockedbyclient'))
      await context.addInitScript(({ customerToken, staffToken, guestToken }) => {
        sessionStorage.setItem('customerToken', customerToken)
        sessionStorage.setItem('guestCheckoutToken', guestToken)
        localStorage.setItem('token', staffToken)
        localStorage.setItem('admin_last_activity', String(Date.now()))
      }, { customerToken, staffToken, guestToken })
      const page = await context.newPage()
      page.setDefaultTimeout(12000)
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      const screenshot = async (name, target = page) => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' overflows')
        if (target !== page) await target.scrollIntoViewIfNeeded()
        await target.screenshot({ path: join(output, name + '-' + width + '.png'), animations: 'disabled' })
      }
      await page.goto(origin + '/account/orders')
      const card = page.locator('#order-' + customerOrder.id)
      await card.getByText('Two Stop Kit', { exact: true }).first().waitFor()
      await screenshot('customer-order-history')
      const included = card.getByText('Included products', { exact: false }).filter({ hasText: 'TWO-STOP-KIT' })
      await included.click()
      await card.getByText(/One year warranty/).first().waitFor()
      await screenshot('customer-combo-detail', card)

      await page.goto(origin + '/guest-orders/' + guestOrderId)
      await page.getByRole('heading', { name: 'Track your order' }).waitFor()
      await page.getByText('DISPOSABLE-TRACKING', { exact: false }).waitFor()
      await screenshot('guest-order-tracking')

      if (process.env.COMBO_PRESENTATION_ADMIN_DIST) {
        await page.goto(origin + '/admin/sales/orders/' + adminOrderId)
        await page.getByText('Combo packing and dispatch', { exact: true }).waitFor()
        await screenshot('admin-mixed-order')
        const packing = page.locator('.combo-packing').first()
        await packing.getByText('Catalogue online', { exact: false }).first().waitFor()
        await screenshot('packing-dispatch', packing)
        if (width === 1440) {
          await page.goto(origin + '/admin/marketing/combo-offers/' + draftId + '/edit')
          await page.getByRole('button', { name: 'Variants', exact: true }).click()
          await page.getByRole('button', { name: 'Configure variants' }).click()
          await page.locator('select[name=combo-variant-image]').first().selectOption(mediaId)
          await page.getByRole('img', { name: 'Selected variant image' }).waitFor()
          await page.getByRole('button', { name: 'Save variants' }).click()
          await page.getByText('Changes saved.', { exact: true }).first().waitFor()
          await screenshot('variant-image-assignment')
        }
      }
      assert.deepEqual(errors, [])
      await context.close()
    }
  } finally {
    await browser.close()
  }
}
