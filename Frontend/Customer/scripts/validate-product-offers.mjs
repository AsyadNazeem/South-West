import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

import {
  selectDefaultVariant
} from '../src/utils/productOffer.js'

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
    selectedVariant
  } = record

  const variant = selectDefaultVariant(variants)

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
        variant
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

  if (
    !isDeepStrictEqual(
      schema.offers,
      expectedSchema.offers
    )
  ) {
    throw new Error(
      'Structured offer differs from selected catalog variant'
    )
  }

  if (schema.image !== expectedSchema.image) {
    throw new Error(
      'Structured image differs from catalog image'
    )
  }

  for (const field of [
    '@context',
    '@type',
    'name',
    'sku',
    'brand'
  ]) {
    if (
      !isDeepStrictEqual(
        schema[field],
        expectedSchema[field]
      )
    ) {
      throw new Error(
        `Structured product field mismatch: ${field}`
      )
    }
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
