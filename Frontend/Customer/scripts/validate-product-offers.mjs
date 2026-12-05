import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { resolveVariantSelection } from '../src/utils/variantUrl.js'

import {
  productSchema
} from '../src/utils/structuredData.js'

function getActualProductImage(product) {
  const primaryImage = Array.isArray(product.images)
    ? product.images.find(image => image?.is_primary) ||
      product.images[0]
    : null

  return (
    product.image ||
    product.image_url ||
    primaryImage?.url ||
    null
  )
}

function jsonValue(value) {
  return JSON.parse(JSON.stringify(value))
}

export function validateOfferRecord(record) {
  const {
    product,
    variants,
    url,
    schema,
    selectedVariant,
    explicitVariantId
  } = record

  const selection = resolveVariantSelection(variants, explicitVariantId)
  if (selection.invalid) throw new Error('Invalid explicit variant identity')
  const variant = selection.variant

  if (!isDeepStrictEqual(variant, selectedVariant)) {
    throw new Error(
      'Selected variant differs from shared variant selection'
    )
  }

  const expected = variant
    ? productSchema(
        product,
        url,
        getActualProductImage(product),
        variant,
        variants
      )
    : null

  if (expected === null) {
    if (schema !== null) {
      throw new Error(
        'Unexpected structured product offer'
      )
    }

    return
  }

  if (schema === null) {
    throw new Error(
      'Missing expected structured product offer'
    )
  }

  const expectedSchema = jsonValue(expected)

  if (!isDeepStrictEqual(schema, expectedSchema)) {
    throw new Error('Structured product differs from selected catalog variant')
  }
}

function main() {
  const records = JSON.parse(
    readFileSync(0, 'utf8')
  )

  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(
      'No product records supplied for validation'
    )
  }

  for (const record of records) {
    try {
      validateOfferRecord(record)
    } catch (error) {
      throw new Error(
        `${record.url}: ${error.message}`
      )
    }
  }

  console.log(JSON.stringify({
    validated: records.length
  }))
}

try {
  main()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
