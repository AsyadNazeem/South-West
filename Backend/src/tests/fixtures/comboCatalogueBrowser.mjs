import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from '../../../../Frontend/Customer/node_modules/playwright-core/index.mjs'

export async function verifyComboStorefront({ preview, normal, clearFeatured }) {
    const screenshots = process.env.COMBO_CUSTOMER_SCREENSHOTS
    if (screenshots) await mkdir(screenshots, { recursive: true })
    const browser = await chromium.launch({
        executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        headless: true
    })
    try {
        for (const width of [1440, 768, 390]) {
            const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 960 }, deviceScaleFactor: 1 })
            await context.route('**/*', route => {
                const url = route.request().url()
                return url.startsWith(preview + '/') || url.startsWith(normal + '/') || /^(?:data|blob):/.test(url)
                    ? route.continue() : route.abort('blockedbyclient')
            })
            const page = await context.newPage()
            page.setDefaultTimeout(12000)
            const requests = new Map()
            const exceptions = []
            const errors = []
            const screenshot = async (name, locator = page) => {
                if (screenshots) await locator.screenshot({ path: join(screenshots, name + '.png'), animations: 'disabled' })
            }
            page.on('pageerror', error => exceptions.push(error.message))
            page.on('console', message => {
                if (message.type() === 'error' &&
                    !message.location().url.includes('/image-fallback/images/') &&
                    !message.text().includes('net::ERR_BLOCKED_BY_CLIENT')) {
                    errors.push(message.location().url + ' ' + message.text())
                }
            })
            page.on('request', request => {
                const url = new URL(request.url())
                if (!url.pathname.startsWith('/api/store/combo-offers') || request.method() !== 'GET') return
                const key = url.pathname + url.search
                requests.set(key, (requests.get(key) ?? 0) + 1)
            })
            const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
            const sections = () => page.locator('main h2').allTextContents()
            await page.goto(normal + '/')
            await page.getByRole('heading', { name: 'Just For You' }).waitFor()
            await page.getByRole('heading', { name: 'Our Offers' }).waitFor()
            await page.getByRole('region', { name: 'Our Offers products' }).getByText('Fixture Product 3', { exact: true }).first().waitFor()
            assert.equal(await page.getByRole('heading', { name: 'Combo Offers', exact: true }).count(), 0)
            assert.equal(requests.size, 0)
            assert.ok(await noOverflow(), 'disabled homepage overflow at ' + width)
            const normalSections = await sections()
            if (width === 1440) await screenshot('disabled-homepage')

            await page.goto(preview + '/')
            const featured = page.getByRole('region', { name: 'Combo Offers' })
            await featured.waitFor()
            await featured.scrollIntoViewIfNeeded()
            await featured.locator('article').last().waitFor()
            await page.getByRole('heading', { name: 'Our Offers', exact: true }).waitFor()
            assert.deepEqual((await sections()).filter(name => name !== 'Combo Offers'), normalSections)
            const offersHeading = page.getByRole('heading', { name: 'Our Offers', exact: true })
            const justForYou = page.getByRole('heading', { name: 'Just For You', exact: true })
            const [existing, combos, just] = await Promise.all([offersHeading.boundingBox(), featured.boundingBox(), justForYou.boundingBox()])
            assert.ok(existing.y < combos.y && combos.y < just.y, 'homepage rails maintain their display order')
            assert.ok(await noOverflow(), 'enabled homepage overflow at ' + width)
            assert.equal(requests.get('/api/store/combo-offers?placement=homepage'), 1)
            assert.ok(await featured.locator('.combo-rail').evaluate(rail => rail.scrollWidth > rail.clientWidth))
            const lastCard = featured.locator('article').last()
            await lastCard.getByRole('link', { name: /^View Combo:/ }).focus()
            await page.waitForFunction(() => {
                const rail = document.querySelector('.combo-rail')
                return rail.scrollLeft + rail.clientWidth >= rail.scrollWidth - 3
            })
            await featured.getByRole('button', { name: 'Previous combo offers' }).click()
            await featured.locator('.combo-rail').evaluate(rail => { rail.scrollLeft = 0 })
            await screenshot('homepage-combos-' + width, featured)

            await featured.getByRole('link', { name: 'View All' }).click()
            await page.getByRole('heading', { name: 'Combo Offers', exact: true, level: 1 }).waitFor()
            await page.locator('.combo-grid').getByRole('link', { name: 'View Combo: Camping Essentials' }).waitFor()
            assert.ok(await noOverflow(), 'combo listing overflow at ' + width)
            const listing = [...requests.entries()].filter(([url]) => {
                const parsed = new URL(url, preview)
                return parsed.pathname === '/api/store/combo-offers' && !parsed.searchParams.has('placement')
            })
            assert.equal(listing.length, 1)
            assert.equal(listing[0][1], 1)
            assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex, nofollow')
            assert.equal(await page.locator('link[rel=canonical]').getAttribute('href'), 'https://southwest.lk/combo-offers')
            if (width !== 768) await screenshot('combo-listing-' + width)

            const search = page.getByRole('searchbox', { name: 'Search combo offers' })
            const submitSearch = page.locator('.combo-filters').getByRole('button', { name: 'Search', exact: true })
            await search.fill('portable')
            await submitSearch.click()
            await page.getByRole('link', { name: 'View Combo: Portable Range 24', exact: true }).waitFor()
            await page.getByRole('button', { name: 'Next', exact: true }).click()
            await page.getByRole('link', { name: 'View Combo: Portable Range 0', exact: true }).waitFor()
            assert.equal(new URL(page.url()).searchParams.get('p'), '2')
            assert.equal(await page.locator('.combo-grid article').count(), 1)
            await search.fill('image fallback')
            await submitSearch.click()
            await page.getByRole('img', { name: 'Image Fallback image unavailable' }).waitFor()
            await search.fill('weekend')
            await submitSearch.click()
            const choice = page.getByRole('link', { name: 'View Combo: Weekend Lighting Kit' })
            await choice.waitFor()
            assert.ok(await page.getByText('From Rs. 6,500.00', { exact: true }).isVisible())
            await choice.click()
            await page.getByRole('heading', { name: 'Weekend Lighting Kit', exact: true }).waitFor()
            const progressSteps = page.getByRole('list', { name: 'Combo progress' }).locator('li')
            await progressSteps.nth(5).waitFor({ state: 'visible' })
            assert.equal(await progressSteps.count(), 6)
            assert.ok(await noOverflow(), 'combo detail overflow at ' + width)
            const rendered = page.locator('.product-layout img').first()
            await rendered.scrollIntoViewIfNeeded()
            await page.waitForFunction(() => {
                const image = document.querySelector('.product-layout img')
                return image?.complete && image.naturalWidth > 0
            })
            assert.equal(requests.get('/api/store/combo-offers/weekend-lighting'), 1)
            assert.equal(await page.getByRole('button', { name: /cart|buy/i }).count(), 0)
            if (width === 1440) await screenshot('combo-detail')

            await page.goto(preview + '/shop')
            await page.getByText('Fixture Product 0', { exact: true }).first().waitFor()
            assert.equal(await page.getByRole('heading', { name: 'Combo Offers', exact: true }).count(), 0)
            assert.ok(await noOverflow(), 'shop overflow at ' + width)
            assert.deepEqual(exceptions, [])
            assert.deepEqual(errors, [])
            const duplicateData = [...requests.entries()].filter(([url, count]) => !url.includes('/images/') && count !== 1)
            assert.deepEqual(duplicateData, [])
            await context.close()
        }
        const baselineResponse = await fetch(preview + '/api/store/combo-offers?placement=homepage')
        assert.equal(baselineResponse.status, 200)
        const baseline = (await baselineResponse.json()).data
        assert.ok(baseline.length > 0)

        await clearFeatured()
        const empty = await browser.newPage({ viewport: { width: 1440, height: 960 } })
        await empty.route('**/*', route => route.request().url().startsWith(preview + '/') ? route.continue() : route.abort('blockedbyclient'))
        const response = empty.waitForResponse(url => url.url().includes('/api/store/combo-offers?placement=homepage'))
        await empty.goto(preview + '/')
        const result = await response
        assert.equal(result.status(), 200)
        assert.deepEqual((await result.json()).data, baseline)
        await empty.getByRole('region', { name: 'Combo Offers' }).waitFor()
        await empty.getByRole('region', { name: 'Combo Offers' }).locator('article').first().waitFor()
        await empty.close()
    } finally {
        await browser.close()
    }
}
