import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const generator = new URL(
  '../scripts/generate-sitemap.mjs',
  import.meta.url
).href

const baseProduct = {
  id: 27,
  slug: 'test-product',
  public_id: '123e4567-e89b-12d3-a456-426614174000',
  item_name: 'Test Product',
  item_code: 'SW-TEST-001',
  brand_name: 'Test Brand',
  image: 'https://cdn.example.com/product.webp',
  is_active: true
}

const baseVariant = {
  id: 1,
  is_active: true,
  is_default: true,
  selling_price: 8150,
  available_quantity: 5
}

async function generate(
  product = baseProduct,
  variants = [baseVariant],
  variantFailure = false
) {
  const directory = await mkdtemp(
    resolve(tmpdir(), 'sw-static-html-')
  )

  try {
    await mkdir(resolve(directory, 'dist'))

    await writeFile(
      resolve(directory, 'dist/index.html'),
      '<html><head><title>Store</title></head>' +
      '<body><div id="app"></div></body></html>'
    )

    const setup = `
      globalThis.fetch = async input => {
        const url = new URL(input)

        if (url.pathname.endsWith('/variants')) {
          if (${JSON.stringify(variantFailure)}) {
            return new Response('', { status: 503 })
          }

          return Response.json({
            data: ${JSON.stringify(variants)}
          })
        }

        return Response.json({
          data: [${JSON.stringify(product)}],
          pagination: { hasMore: false }
        })
      }

      await import(${JSON.stringify(generator)})
    `

    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', setup],
      {
        cwd: directory,
        encoding: 'utf8',
        env: {
          ...process.env,
          VITE_API_URL: 'https://fixture.test/api',
          SW_SEO_STRICT_REFRESH: '0'
        }
      }
    )

    assert.equal(result.status, 0, result.stderr)

    const html = await readFile(
      resolve(
        directory,
        'dist/product',
        `${product.slug}-${product.public_id}.html`
      ),
      'utf8'
    )

    const preview = html.match(
      /<main[^>]*data-static-product-preview[^>]*>[\s\S]*?<\/main>/
    )?.[0]

    assert.ok(preview, 'Static preview must exist')

    const schemaText = html.match(
      /<script id="southwest-jsonld-product" type="application\/ld\+json">([\s\S]*?)<\/script>/
    )?.[1]

    return {
      html,
      preview,
      schema: schemaText ? JSON.parse(schemaText) : null
    }

  } finally {
    await rm(directory, {
      recursive: true,
      force: true
    })
  }
}

test('complete product renders visible catalog details', async () => {
  const { preview } = await generate()

  assert.match(preview, /<h1>Test Product<\/h1>/)
  assert.match(preview, /src="https:\/\/cdn.example.com\/product.webp"/)
  assert.match(preview, /LKR 8,150\.00/)
  assert.match(preview, /In stock/)
  assert.match(preview, /Test Brand/)
  assert.match(preview, /SW-TEST-001/)
  assert.doesNotMatch(
    preview,
    /Product details require JavaScript to load/
  )
})

test('default variant price matches structured data', async () => {
  const { preview, schema } = await generate(
    baseProduct,
    [
      {
        ...baseVariant,
        id: 2,
        is_default: false,
        selling_price: 4500
      },
      baseVariant
    ]
  )

  assert.equal(schema.offers.price, '8150.00')
  assert.equal(schema.offers.priceCurrency, 'LKR')
  assert.match(preview, /LKR 8,150\.00/)
  assert.doesNotMatch(preview, /LKR 4,500\.00/)
})

test('out-of-stock default variant remains selected', async () => {
  const { preview, schema } = await generate(
    baseProduct,
    [
      {
        ...baseVariant,
        available_quantity: 0
      },
      {
        ...baseVariant,
        id: 2,
        is_default: false,
        selling_price: 5000
      }
    ]
  )

  assert.match(preview, /Out of stock/)
  assert.match(preview, /LKR 8,150\.00/)

  assert.equal(
    schema.offers.availability,
    'https://schema.org/OutOfStock'
  )
})

test('unknown stock does not claim availability', async () => {
  const { preview, schema } = await generate(
    baseProduct,
    [{
      id: 1,
      is_default: true,
      selling_price: 8150
    }]
  )

  assert.match(preview, /LKR 8,150\.00/)
  assert.doesNotMatch(
    preview,
    /class="static-product-availability"/
  )
  assert.equal(
    Object.hasOwn(schema.offers, 'availability'),
    false
  )
})

test('invalid and zero prices are omitted', async () => {
  for (const price of [0, -100, 'invalid', null]) {
    const { preview, schema } = await generate(
      baseProduct,
      [{
        ...baseVariant,
        selling_price: price
      }]
    )

    assert.doesNotMatch(
      preview,
      /class="static-product-price"/
    )

    assert.equal(schema, null)
  }
})

test('missing product image is not replaced with a fake image', async () => {
  const { preview } = await generate({
    ...baseProduct,
    image: null
  })

  assert.doesNotMatch(preview, /<img\b/)
  assert.doesNotMatch(preview, /SWShareImage\.png/)
})

test('unsafe image URLs are excluded', async () => {
  for (const image of [
    'javascript:alert(1)',
    'data:image/png;base64,abc',
    'https://user:password@example.com/image.webp',
    'http://example.com/image.webp'
  ]) {
    const { preview } = await generate({
      ...baseProduct,
      image
    })

    assert.doesNotMatch(preview, /<img\b/)
  }
})

test('variant API failure does not publish an unverified offer', async () => {
  const { preview, schema } = await generate(
    baseProduct,
    [],
    true
  )

  assert.match(preview, /Test Product/)
  assert.doesNotMatch(
    preview,
    /class="static-product-price"/
  )
  assert.doesNotMatch(
    preview,
    /class="static-product-availability"/
  )
  assert.equal(schema, null)
})

test('catalog text is escaped before HTML rendering', async () => {
  const { preview } = await generate({
    ...baseProduct,
    item_name: '<script>alert(1)</script>',
    brand_name: '<img src=x onerror=alert(1)>',
    item_code: '<b>SKU</b>'
  })

  assert.doesNotMatch(preview, /<script\b/)
  assert.doesNotMatch(preview, /<img src=x/)
  assert.doesNotMatch(preview, /<b>SKU<\/b>/)
  assert.match(preview, /&lt;script&gt;/)
  assert.match(preview, /&lt;b&gt;SKU&lt;\/b&gt;/)
})

test('missing brand and SKU do not produce empty labels', async () => {
  const { preview } = await generate({
    ...baseProduct,
    brand_name: null,
    item_code: null
  })

  assert.doesNotMatch(preview, /Brand:/)
  assert.doesNotMatch(preview, /Product SKU:/)
})

test('visible image and availability agree with structured data', async () => {
  const { preview, schema } = await generate()

  assert.ok(schema)
  assert.ok(preview.includes(`src="${schema.image}"`))
  assert.equal(
    schema.offers.availability,
    'https://schema.org/InStock'
  )
  assert.match(preview, /In stock/)
})

test('static preview contains one heading and no purchase controls', async () => {
  const { preview } = await generate()

  assert.equal(
    [...preview.matchAll(/<h1\b/g)].length,
    1
  )

  assert.doesNotMatch(
    preview,
    /<button\b|<form\b|<input\b|Add to Cart|Buy Now/i
  )
})
