import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source = readFileSync(
  new URL(
    '../scripts/generate-sitemap.mjs',
    import.meta.url
  ),
  'utf8'
)

const start = source.indexOf(
  'function createVisibleProductSpecifications('
)

const end = source.indexOf(
  'function createVisibleProductDetails(',
  start
)

assert.ok(start >= 0, 'Specification helper missing')
assert.ok(end > start, 'Function boundary missing')

const implementation = source.slice(start, end)

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

const context = vm.createContext({
  escapeHtml
})

const render = vm.runInContext(
  implementation +
  '\ncreateVisibleProductSpecifications',
  context
)

const product = {
  id: 224,
  item_name: '128GB Memory Card',
  condition: 'New',
  warranty: '2 Years'
}

const variant = {
  id: 321,
  variant_sku: 'SWV-000224-128GBMSDKN',
  attributes: {
    Model: 'SDCS3',
    Capacity: '128GB',
    Condition: 'New',
    Compatibility: 'ANY'
  }
}

function rows(html) {
  return Object.fromEntries(
    [...html.matchAll(
      /<dt><strong>(.*?)<\/strong><\/dt>\s*<dd>(.*?)<\/dd>/gs
    )].map(match => [
      match[1],
      match[2]
    ])
  )
}

test('valid specifications are rendered', () => {
  const html = render(product, variant)

  assert.match(
    html,
    /Selected variant specifications/
  )

  assert.deepEqual(rows(html), {
    'Variant SKU': 'SWV-000224-128GBMSDKN',
    Model: 'SDCS3',
    Capacity: '128GB',
    Condition: 'New',
    Warranty: '2 Years'
  })
})

test('specifications belong to supplied variant only', () => {
  const first = {
    variant_sku: 'RAM-DDR4',
    attributes: {
      'RAM Type': 'DDR4',
      Capacity: '16GB'
    }
  }

  const second = {
    variant_sku: 'RAM-DDR5',
    attributes: {
      'RAM Type': 'DDR5',
      Capacity: '32GB'
    }
  }

  const firstRows = rows(render({}, first))
  const secondRows = rows(render({}, second))

  assert.equal(firstRows['RAM Type'], 'DDR4')
  assert.equal(firstRows.Capacity, '16GB')
  assert.equal(firstRows['Variant SKU'], 'RAM-DDR4')

  assert.equal(secondRows['RAM Type'], 'DDR5')
  assert.equal(secondRows.Capacity, '32GB')
  assert.equal(secondRows['Variant SKU'], 'RAM-DDR5')
})

test('missing attributes are handled safely', () => {
  const result = rows(render(product, {
    variant_sku: 'TEST-SKU'
  }))

  assert.equal(result['Variant SKU'], 'TEST-SKU')
  assert.equal(result.Condition, 'New')
  assert.equal(result.Warranty, '2 Years')
})

test('missing variant shows product information only', () => {
  const html = render(product, null)

  assert.match(html, /Product information/)

  assert.deepEqual(rows(html), {
    Condition: 'New',
    Warranty: '2 Years'
  })
})

test('capacity without explicit units is excluded', () => {
  for (const value of ['512', 512, '128', 'ANY']) {
    const result = rows(render({}, {
      attributes: { Capacity: value }
    }))

    assert.equal(result.Capacity, undefined)
  }
})

test('zero and negative capacities are excluded', () => {
  for (const value of ['0GB', '-128GB', '0.0TB']) {
    const result = rows(render({}, {
      attributes: { Capacity: value }
    }))

    assert.equal(result.Capacity, undefined)
  }
})

test('valid capacity units are accepted', () => {
  for (const value of ['128GB', '1TB', '512 MB', '1.5TB']) {
    const result = rows(render({}, {
      attributes: { Capacity: value }
    }))

    assert.equal(result.Capacity, value)
  }
})

test('valid cable lengths are accepted', () => {
  for (const value of ['1m', '1.5m', '20m', '50cm']) {
    const result = rows(render({}, {
      attributes: {
        'Cable Length': value
      }
    }))

    assert.equal(result['Cable Length'], value)
  }
})

test('invalid cable lengths are excluded', () => {
  for (const value of ['0m', '-2m', '2', 'ANY', '2kg']) {
    const result = rows(render({}, {
      attributes: {
        'Cable Length': value
      }
    }))

    assert.equal(result['Cable Length'], undefined)
  }
})

test('recognised RAM types are accepted', () => {
  for (const value of ['DDR3', 'DDR4', 'DDR5']) {
    const result = rows(render({}, {
      attributes: {
        'RAM Type': value
      }
    }))

    assert.equal(result['RAM Type'], value)
  }
})

test('unsupported RAM types are excluded', () => {
  for (const value of ['ANY', '16GB DDR4', 'DDR9']) {
    const result = rows(render({}, {
      attributes: {
        'RAM Type': value
      }
    }))

    assert.equal(result['RAM Type'], undefined)
  }
})

test('recognised storage types are accepted', () => {
  for (const value of ['SSD', 'HDD', 'NVME', 'SATA']) {
    const result = rows(render({}, {
      attributes: {
        'Storage Type': value
      }
    }))

    assert.equal(result['Storage Type'], value)
  }
})

test('wireless true is displayed as Yes', () => {
  for (const value of [true, 'true', 'TRUE']) {
    const result = rows(render({}, {
      attributes: {
        Wireless: value
      }
    }))

    assert.equal(result.Wireless, 'Yes')
  }
})

test('wireless false is displayed as No', () => {
  for (const value of [false, 'false', 'FALSE']) {
    const result = rows(render({}, {
      attributes: {
        Wireless: value
      }
    }))

    assert.equal(result.Wireless, 'No')
  }
})

test('unknown wireless values are excluded', () => {
  for (const value of ['ANY', 'unknown', 1, null]) {
    const result = rows(render({}, {
      attributes: {
        Wireless: value
      }
    }))

    assert.equal(result.Wireless, undefined)
  }
})

test('conflicting product and variant conditions are excluded', () => {
  const result = rows(render(
    { condition: 'New' },
    {
      attributes: {
        Condition: 'Used'
      }
    }
  ))

  assert.equal(result.Condition, undefined)
})

test('matching conditions are accepted case-insensitively', () => {
  const result = rows(render(
    { condition: 'New' },
    {
      attributes: {
        Condition: 'new'
      }
    }
  ))

  assert.equal(result.Condition, 'new')
})

test('valid warranty durations are accepted', () => {
  for (const value of [
    '1 Month',
    '6 Months',
    '1 Year',
    '2 Years',
    '3 Years'
  ]) {
    const result = rows(render(
      { warranty: value },
      null
    ))

    assert.equal(result.Warranty, value)
  }
})

test('invalid warranty values are excluded', () => {
  for (const value of [
    '0 Months',
    'ANY',
    'Unknown',
    'Lifetime',
    null
  ]) {
    const result = rows(render(
      { warranty: value },
      null
    ))

    assert.equal(result.Warranty, undefined)
  }
})

test('unsafe HTML is rejected', () => {
  const html = render({}, {
    variant_sku: '<script>alert(1)</script>',
    attributes: {
      Model: '<img src=x onerror=alert(1)>',
      Processor: '<iframe src=x>'
    }
  })

  assert.equal(html, '')
})

test('special characters are HTML escaped', () => {
  const html = render({}, {
    attributes: {
      Model: 'Model A & "B"'
    }
  })

  assert.equal(
    rows(html).Model,
    'Model A &amp; &quot;B&quot;'
  )
})

test('unapproved attributes are excluded', () => {
  const result = rows(render({}, {
    attributes: {
      Model: 'SDCS3',
      Compatibility: 'ANY',
      Wattage: '65',
      Voltage: '5',
      'Battery Capacity': '800',
      'RAM Speed': '3200',
      'Connector Type': 'LIGHTNING',
      Interface: 'USB'
    }
  }))

  assert.deepEqual(result, {
    Model: 'SDCS3'
  })
})

test('placeholder and oversized values are excluded', () => {
  for (const value of [
    'ANY',
    'N/A',
    'unknown',
    'null',
    'undefined',
    '-',
    'x'.repeat(161)
  ]) {
    const result = rows(render({}, {
      attributes: {
        Model: value
      }
    }))

    assert.equal(result.Model, undefined)
  }
})

test('unexpected attribute structures are ignored', () => {
  for (const attributes of [
    null,
    [],
    'invalid',
    123
  ]) {
    const html = render({}, {
      attributes
    })

    assert.equal(html, '')
  }
})

test('empty specifications omit the entire section', () => {
  assert.equal(render({}, null), '')
  assert.equal(render({}, {}), '')
})

test('raw product descriptions are not published', () => {
  const html = render({
    description: '<p>Unverified marketing claim</p>',
    condition: 'New'
  }, null)

  assert.doesNotMatch(
    html,
    /Unverified marketing claim/
  )

  assert.equal(rows(html).Condition, 'New')
})

test('generator connects specifications to selected variant', () => {
  assert.ok(source.includes(
    '${createVisibleProductSpecifications(product, variant)}'
  ))
})

test('specification section does not add another H1', () => {
  const html = render(product, variant)

  assert.doesNotMatch(html, /<h1\b/i)
  assert.match(html, /<h2>/i)
})

test('specification section has no purchasing controls', () => {
  const html = render(product, variant)

  assert.doesNotMatch(
    html,
    /<(?:button|form|input|select)\b/i
  )
})
