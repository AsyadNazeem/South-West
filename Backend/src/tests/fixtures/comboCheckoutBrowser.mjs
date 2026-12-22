import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '../../../../Frontend/Customer/node_modules/playwright-core/index.mjs'

export async function verifyComboCheckout({ origin, createCart, address, repriceOrdinary, changeStock }) {
  const directory = process.env.COMBO_CHECKOUT_SCREENSHOTS
  if (directory) await mkdir(directory, { recursive: true })
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  })
  try {
    for (const width of [1440, 768, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 })
      await context.route('**/*', route => route.request().url().startsWith(origin + '/')
        ? route.continue() : route.abort('blockedbyclient'))
      const errors = []
      const page = await context.newPage()
      page.setDefaultTimeout(12000)
      page.on('pageerror', error => errors.push(error.message))
      const shot = async (name, target = page) => {
        if (directory) await target.screenshot({ path: join(directory, name + '.png'), animations: 'disabled' })
      }
      const token = await createCart()
      await context.addInitScript(({ origin, token, address }) => {
        if (location.origin !== origin) return
        sessionStorage.setItem('guestCheckoutToken', token)
        sessionStorage.setItem('southWestGuestCheckoutAddress:' + token, JSON.stringify(address))
      }, { origin, token, address })
      await page.goto(origin + '/cart')
      await page.locator('.combo-line').first().waitFor()
      const rejectOptional = page.getByRole('button', { name: 'Reject optional', exact: true })
      if (await rejectOptional.isVisible()) await rejectOptional.click()
      await page.getByRole('button', { name: width < 900 ? 'Checkout' : 'Proceed to checkout', exact: true }).click()
      // The cart opens the normal guest address route. A fixture address was
      // stored as if it had already been entered through that form.
      await page.waitForURL(url => url.pathname === '/checkout/address/' + token)
      await page.goto(origin + '/checkout/' + token)
      const combo = page.locator('.combo-checkout-line')
      await combo.getByText('Two Stop Kit', { exact: true }).waitFor()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.getByText('Combo checkout is available with Cash on Delivery only.').waitFor()
      assert.equal(await page.locator('input[name="payment-method"]:checked').inputValue(), 'cod')
      for (const option of await page.locator('input[name="payment-method"]').all()) {
        if ((await option.inputValue()) !== 'cod') assert.equal(await option.isDisabled(), true)
      }
      await shot('mixed-checkout-' + width, page.locator('.checkout-layout'))
      if (width === 1440) {
        await shot('combo-order-summary', page.locator('.summary'))
        await shot('cod-only-payment', page.getByRole('radiogroup', { name: 'Payment method' }).locator('..'))
        await page.getByText('Shipment weight', { exact: true }).waitFor()
        await shot('delivery-charge', page.locator('.summary'))
        await repriceOrdinary('4600.00')
        await page.getByRole('button', { name: 'Place order', exact: false }).click()
        await page.getByText('Your quotation has changed or expired.', { exact: false }).waitFor()
        await shot('price-change-warning')
      }
      await page.getByRole('button', { name: 'Place order', exact: false }).click()
      await page.getByRole('heading', { name: 'Thank you for your order!' }).waitFor()
      if (width === 1440) {
        await shot('successful-cod-order')
        await repriceOrdinary('4500.00')
        const unavailableToken = await createCart()
        await changeStock(0)
        // Switch to a new context so checkout cannot reuse the spent token.
        const other = await browser.newContext({ viewport: { width, height: 900 } })
        await other.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort('blockedbyclient'))
        const unavailable = await other.newPage()
        await other.addInitScript(({ token, address }) => {
          sessionStorage.setItem('guestCheckoutToken', token)
          sessionStorage.setItem('southWestGuestCheckoutAddress:' + token, JSON.stringify(address))
        }, { token: unavailableToken, address })
        await unavailable.goto(origin + '/checkout/' + unavailableToken)
        await unavailable.getByText('There is insufficient dedicated stock', { exact: false }).waitFor({ timeout: 12000 })
        if (directory) await unavailable.screenshot({ path: join(directory, 'insufficient-allocation.png') })
        await other.close()
        await changeStock(8)
      }
      assert.deepEqual(errors, [])
      await context.close()
    }
  } finally {
    await browser.close()
  }
}
