import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '../../../../Frontend/Customer/node_modules/playwright-core/index.mjs'

export async function verifyComboConfiguration({ preview, bumpRevision, useLongProductName }) {
  const screenshots = process.env.COMBO_CONFIGURATION_SCREENSHOTS
  if (screenshots) await mkdir(screenshots, { recursive: true })
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  })
  try {
    for (const width of [1440, 768, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } })
      page.setDefaultTimeout(12000)
      await page.route('**/*', route => route.request().url().startsWith(preview + '/') ? route.continue() : route.abort())
      const errors = []
      page.on('pageerror', error => errors.push(error.message))
      const wizard = page.getByRole('region', { name: 'Configure your combo' })
      const progress = wizard.getByRole('list', { name: 'Combo progress' })
      const view = name => wizard.getByRole('heading', { name, exact: true }).waitFor()
      const next = wizard.getByRole('button', { name: 'Next Product', exact: true })
      const review = wizard.getByRole('button', { name: 'Next: Review Combo', exact: true })
      const travel = wizard.locator('.vs-choice').filter({ hasText: 'Compact' }).first()
      const standard = wizard.locator('.vs-choice').filter({ hasText: 'Standard' }).first()
      const shot = async name => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
        if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' })
      }

      await page.goto(preview + '/combo-offers/two-stop-kit')
      await view('Fixture Product 0')
      assert.equal(await progress.locator('[aria-current=step]').count(), 1)
      assert.equal(await next.isDisabled(), true)
      await travel.focus()
      await page.keyboard.press('Enter')
      await wizard.getByText('from Rs. 6,500.25', { exact: true }).waitFor()
      await shot('product-selection-' + width)
      if (width === 1440) {
        await bumpRevision()
        await standard.click()
        await wizard.getByText(/Review the latest options and prices/).waitFor()
        await travel.click()
      }
      await next.click()
      await view('Fixture Product 1')
      assert.equal(await standard.isDisabled(), true)
      await travel.click()
      await wizard.getByRole('button', { name: 'Previous', exact: true }).click()
      await view('Fixture Product 0')
      const selectedVariant = wizard.locator('.variant-prices li.selected')
      await selectedVariant.getByText('Selected variant', { exact: true }).waitFor()
      assert.equal(await selectedVariant.count(), 1)
      assert.match(await selectedVariant.innerText(), /Travel edition/)
      await selectedVariant.getByText('+ Rs. 500.25', { exact: true }).waitFor()
      await next.click()
      await review.click()
      await view('Review your combo')
      await wizard.getByText('Rs. 6,700.75', { exact: true }).last().waitFor()
      await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button =>
        button.textContent.trim() === 'Add to Cart' && !button.disabled
      ))
      await shot('combo-review-' + width)

      await page.goto(preview + '/combo-offers/camping-essentials')
      await view('Fixture Product 0')
      await next.click()
      await review.click()
      await view('Review your combo')

      await page.goto(preview + '/combo-offers/weekend-lighting')
      await view('Fixture Product 0')
      assert.equal(await progress.locator('li').count(), 6)
      await shot('five-product-progress-' + width)
      assert.deepEqual(errors, [])
      await page.close()
    }
    const longName = 'Fixture portable rechargeable camping and emergency power unit with extended weather resistant housing'
    await useLongProductName(longName)
    const narrow = await browser.newPage({ viewport: { width: 390, height: 900 } })
    await narrow.route('**/*', route => route.request().url().startsWith(preview + '/') ? route.continue() : route.abort())
    await narrow.goto(preview + '/combo-offers/weekend-lighting')
    await narrow.getByRole('heading', { name: longName, exact: true }).waitFor()
    assert.ok(await narrow.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await narrow.close()
    await useLongProductName('Fixture Product 0')
  } finally {
    await browser.close()
  }
}
