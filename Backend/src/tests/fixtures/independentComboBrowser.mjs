import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
const require = createRequire(new URL('../../../../Frontend/Customer/package.json', import.meta.url))
const { chromium } = require('playwright-core')

export async function verify({ origin, token, id, ordinaryProductPath }) {
  const evidence = process.env.COMBO_INDEPENDENT_SCREENSHOTS
  if (evidence) await mkdir(evidence, { recursive: true })
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, args: ['--disable-background-networking'] })
  async function at(width, admin = false) {
    const context = await browser.newContext({ viewport: { width, height: 940 } })
    await context.route('**/*', route => route.request().url().startsWith(origin + '/')
      ? route.continue() : route.abort())
    if (admin) await context.addInitScript(value => {
      localStorage.setItem('token', value)
      localStorage.setItem('admin_last_activity', String(Date.now()))
    }, token)
    return context.newPage()
  }
  async function capture(page, name) {
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name)
    if (evidence) await page.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' })
  }
  try {
    for (const width of [1440, 768, 390]) {
      const page = await at(width)
      await page.goto(origin + '/combo-offers/two-stop-kit')
      const wizard = page.getByRole('region', { name: 'Configure your combo' })
      await wizard.getByRole('heading', { name: 'Fixture Product 0', exact: true }).waitFor()
      const next = wizard.getByRole('button', { name: 'Next Product', exact: true })
      assert.equal(await next.isDisabled(), true)
      assert.equal(await wizard.getByRole('button', { name: 'Buy Now', exact: true }).count(), 0)
      const select = async text => wizard.locator('.vs-choice').filter({ hasText: text }).first().click()
      await select('Compact')
      await next.click()
      await wizard.getByRole('heading', { name: 'Fixture Product 1', exact: true }).waitFor()
      await select('Standard')
      await wizard.getByRole('button', { name: 'Previous', exact: true }).click()
      await wizard.getByRole('heading', { name: 'Fixture Product 0', exact: true }).waitFor()
      await wizard.locator('.variant-prices li.selected').getByText('Selected variant', { exact: true }).waitFor()
      await capture(page, 'customer-product-' + width)
      await next.click()
      await wizard.getByRole('button', { name: 'Next: Review Combo', exact: true }).click()
      const summary = wizard.getByRole('region', { name: 'Review your combo' })
      await summary.getByText('Rs. 6,500.25', { exact: true }).waitFor()
      const increase = summary.getByRole('button', { name: 'Increase quantity' })
      await increase.click()
      await summary.getByText('Rs. 13,000.50', { exact: true }).waitFor()
      assert.equal(await increase.isDisabled(), true)
      await capture(page, 'customer-summary-' + width)
      if (width === 1440) {
        await summary.getByRole('button', { name: 'Add to Cart', exact: true }).click()
        await summary.getByRole('link', { name: 'View cart' }).waitFor()
        const existing = await page.evaluate(() => sessionStorage.getItem('guestCheckoutToken'))
        await summary.getByRole('button', { name: 'Checkout', exact: true }).click()
        await page.waitForURL(/\/checkout\/address\/[a-f0-9]{64}$/)
        assert.notEqual(new URL(page.url()).pathname.split('/').at(-1), existing)
        assert.equal(await page.evaluate(() => sessionStorage.getItem('guestCheckoutToken')), existing)
        await page.goto(origin + '/')
        await page.getByRole('link', { name: 'View Combo: Camping Essentials', exact: true }).first().click()
        await wizard.getByRole('heading', { name: 'Fixture Product 0', exact: true }).waitFor()
        await next.click()
        await wizard.getByRole('button', { name: 'Next: Review Combo', exact: true }).click()
        await wizard.getByRole('heading', { name: 'Review your combo' }).waitFor()
        await page.goto(origin + '/combo-offers/weekend-lighting')
        await wizard.getByRole('heading', { name: 'Fixture Product 0', exact: true }).waitFor()
        const progressSteps = wizard.getByRole('list', { name: 'Combo progress' }).locator('li')
        await progressSteps.nth(5).waitFor({ state: 'visible' })
        assert.equal(await progressSteps.count(), 6)
        await capture(page, 'five-product-steps')
        await page.goto(origin + ordinaryProductPath)
        await page.getByRole('heading', { name: 'Fixture Product 2', exact: true }).waitFor()
        await page.getByRole('button', { name: 'Buy Now', exact: true }).waitFor()
        await page.getByRole('button', { name: 'Add to Cart', exact: true }).waitFor()

      }
      await page.context().close()
    }
    for (const width of [1440, 390]) {
      const page = await at(width, true)
      await page.goto(origin + '/admin/marketing/combo-offers/' + id + '/edit?section=review')
      await page.getByRole('heading', { name: 'Combo Stock', exact: true }).waitFor()
      await page.getByLabel('Quantity', { exact: true }).fill('1')
      await page.getByLabel('Reason', { exact: true }).fill('Responsive stock fixture ' + width)
      await page.getByRole('button', { name: 'Save adjustment' }).click()
      await page.getByText('Responsive stock fixture ' + width, { exact: true }).waitFor()
      await capture(page, 'admin-stock-' + width)
      await page.context().close()
    }
  } finally {
    await browser.close()
  }
}
