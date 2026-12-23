export function variantSeoImage(product, variant) {
  const id = variant?.verified_image_id

  if (id == null || !Array.isArray(product?.images)) {
    return null
  }

  const matches = product.images.filter(image =>
    image &&
    image.id != null &&
    String(image.id) === String(id) &&
    ![false, 0, '0'].includes(image.is_active)
  )

  if (matches.length !== 1) return null

  const image = matches[0]

  try {
    const url = new URL(image.url)

    if (
      url.origin !== 'https://api.southwest.lk' ||
      url.username ||
      url.password ||
      !url.pathname.startsWith('/uploads/') ||
      url.search ||
      url.hash
    ) return null

    return url.href
  } catch {
    return null
  }
}
