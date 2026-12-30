import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '../../../../Frontend/Customer/node_modules/playwright-core/index.mjs'

export async function verifyComboCart({ preview, normal, ordinary, reprice, stock }) {
  const screenshots = process.env.COMBO_CART_SCREENSHOTS
  if (screenshots) await mkdir(screenshots, { recursive: true })
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true
  })
  try {
    for (const width of [1440, 768, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 1 })
      await context.route('**/*', route => {
        const url = route.request().url()
        return url.startsWith(preview + '/') || url.startsWith(normal + '/') ? route.continue() : route.abort('blockedbyclient')
      })
      const ordinarySession = await context.request.post(preview + '/api/guest-checkout/session', { data: ordinary })
      assert.equal(ordinarySession.status(), 201)
      const { token } = await ordinarySession.json()
      await context.addInitScript(({ origin, value }) => {
        if (location.origin === origin && !sessionStorage.getItem('guestCheckoutToken')) {
          sessionStorage.setItem('guestCheckoutToken', value)
        }
      }, { origin: preview, value: token })
      const page = await context.newPage()
      page.setDefaultTimeout(12000)
      const errors = []
      const adds = []
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', request => {
        if (request.method() === 'POST' && request.url().endsWith('/combo-offers/cart/guest')) adds.push(request.postDataJSON())
      })
      const cartPath = '/cart'
      const detail = '/combo-offers/two-stop-kit'
      const wizard = page.getByRole('region', { name: 'Configure your combo' })
      const choose = name => wizard.locator('.vs-choice').filter({ hasText: name })
      const proceed = wizard.getByRole('button', { name: /^Next Product$|^Next: Review Combo$/ })
      const add = wizard.getByRole('button', { name: 'Add to Cart' })
      const lines = page.locator('.combo-line')
      const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
      const shot = async (name, target = page) => {
        if (screenshots) await target.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' })
      }
      async function purchase(option) {
        await page.goto(preview + detail)
        for (const index of [1, 2]) {
          await wizard.getByRole('heading', { name: 'Fixture Product ' + (index - 1) }).waitFor()
          await choose(option).click()
          await proceed.click()
        }
        await wizard.getByRole('heading', { name: 'Review your combo' }).waitFor()
        if (width === 1440 && option === 'Standard') {
          await add.scrollIntoViewIfNeeded()
          await shot('add-from-review')
        }
        await add.waitFor({ state: 'visible' })
        await add.scrollIntoViewIfNeeded()
        await add.click({ trial: true })
        console.log('Mixed cart attempt:', JSON.stringify({
          width,
          option,
          disabled: await add.isDisabled()
        }))

        const pendingAdd = page.waitForResponse(response =>
          response.request().method() === 'POST' &&
          response.url().endsWith('/combo-offers/cart/guest')
        )
        await add.evaluate(button => { button.click(); button.click() })
        const addResponse = await pendingAdd
        const responseBody = await addResponse.text()
        console.log('Mixed cart add:', JSON.stringify({
          width,
          option,
          status: addResponse.status(),
          body: responseBody
        }))
        assert.ok(addResponse.ok(), responseBody)
        try {
          await wizard.getByText('Combo added to your cart.', { exact: false }).waitFor()
        } catch (error) {
          console.log('Wizard state:', await wizard.innerText())
          await shot('mixed-cart-failure-' + width)
          throw error
        }
        await wizard.getByRole('link', { name: 'View cart' }).click()
        await page.waitForURL(url => url.pathname === cartPath)
      }

      await purchase('Standard')
      await lines.first().waitFor()
      assert.equal(adds.length, 1)
      const line = lines.first()
      const increase = line.getByRole('button', { name: 'Increase quantity of Two Stop Kit' })
      const decrease = line.getByRole('button', { name: 'Decrease quantity of Two Stop Kit' })
      await increase.click()
      await line.getByText('Rs. 12,000.00', { exact: true }).waitFor()
      await decrease.click()
      await line.getByText('Rs. 6,000.00', { exact: true }).waitFor()
      await increase.click()
      await line.getByText('Rs. 12,000.00', { exact: true }).waitFor()

      await purchase('Compact')
      await lines.nth(1).waitFor()
      assert.equal(adds.length, 2)
      await page.getByText('Fixture Product 2', { exact: true }).first().waitFor()
      assert.ok(await noOverflow())
      assert.ok(await page.getByRole('button', { name: width < 900 ? 'Checkout' : 'Proceed to checkout', exact: true }).isDisabled())
      const cartSection = page.locator('.cart-layout')
      await shot('mixed-cart-' + width, cartSection)
      const standard = lines.filter({ hasText: 'Rs. 12,000.00' })
      await standard.getByRole('link', { name: 'Edit configuration' }).click()
      await wizard.getByRole('heading', { name: 'Fixture Product 0' }).waitFor()
      await choose('Compact').click()
      await proceed.click()
      await wizard.getByRole('heading', { name: 'Fixture Product 1' }).waitFor()
      await choose('Compact').click()
      await proceed.click()
      await wizard.getByRole('heading', { name: 'Review your combo' }).waitFor()
      if (width === 1440) await shot('edit-configuration', wizard)
      await wizard.getByRole('button', { name: 'Save configuration' }).click()
      await page.waitForURL(url => url.pathname === cartPath)
      await lines.first().getByText('Rs. 20,102.25', { exact: true }).waitFor()
      assert.equal(await lines.count(), 1)

      if (width === 1440) {
        await reprice('6100.00')
        await page.reload()
        await lines.first().getByText('Price changed from Rs. 6,700.75 per combo.').waitFor()
        await shot('cart-price-change', lines.first())
        await stock(0)
        await page.reload()
        await lines.first().getByText('The cart exceeds current stock for this configuration.').waitFor()
        await shot('cart-out-of-stock', lines.first())
        await reprice('6000.00')
        await stock(3)
      }
      await lines.first().getByRole('button', { name: 'Remove Two Stop Kit' }).click()
      await lines.first().waitFor({ state: 'detached' })
      await page.getByText('Fixture Product 2', { exact: true }).first().waitFor()
      assert.ok(await noOverflow())
      assert.deepEqual(errors, [])
      await context.close()
    }
    const response = await fetch(normal + '/api/store/combo-offers/cart/guest')
    assert.equal(response.status, 404)
  } finally {
    await browser.close()
  }
}
