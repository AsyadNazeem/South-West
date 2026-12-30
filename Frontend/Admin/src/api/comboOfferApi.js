import api from './axios.js'

const root = '/admin/combo-offers'
const url = (id, path = '') => root + (id == null ? '' : `/${encodeURIComponent(id)}`) + path
const json = pending => pending.then(response => response.data)
const data = pending => json(pending).then(response => response.data)

export const comboApi = {
  list: (params, signal) => json(api.get(root, { params, signal })),
  detail: (id, signal) => data(api.get(url(id), { signal })),
  create: body => data(api.post(root, body)),
  update: (id, body) => data(api.patch(url(id), body)),
  duplicate: (id, revision) => data(api.post(url(id, '/duplicate'), { revision })),
  archive: (id, revision) => data(api.post(url(id, '/archive'), { revision })),
  status: (id, revision, status) => data(api.patch(url(id, '/status'), { revision, status })),
  products: (params, signal) => json(api.get(url(null, '/products'), { params, signal })),
  variants: (itemId, params, signal) => json(api.get(url(null, `/products/${encodeURIComponent(itemId)}/variants`), { params, signal })),
  add: (id, revision, item_id) => data(api.post(url(id, '/components'), { revision, item_id })),
  remove: (id, revision, componentId) => data(api.delete(url(id, `/components/${componentId}`), { data: { revision } })),
  order: (id, revision, component_ids) => data(api.put(url(id, '/components/order'), { revision, component_ids })),
  setVariants: (id, revision, componentId, variants) =>
    data(api.put(url(id, `/components/${componentId}/variants`), { revision, variants })),
  price: (id, selections, signal) => data(api.post(url(id, '/pricing-preview'), { selections }, { signal })),
  readiness: (id, signal) => data(api.get(url(id, '/readiness'), { signal })),
  inventory: (id, variants, signal) => {
    const params = new URLSearchParams()
    for (const variant of variants) params.append('variant_ids', variant)
    return data(api.get(url(id, '/inventory'), { params, signal }))
  },
  stockHistory: (id, after, signal) => json(api.get(url(id, '/stock/events'), { params: { after_id: after }, signal })),
  adjustStock: (id, body) => data(api.post(url(id, '/stock/adjustments'), body)),
  history: (id, allocationId, after, signal) =>
    json(api.get(url(id, `/allocations/${allocationId}/events`), { params: { after_id: after }, signal })),
  image: (previewUrl, signal) => {
    if (!/^\/api\/admin\/combo-offers\/[1-9]\d*\/images\/[1-9]\d*\/content$/.test(previewUrl)) {
      return Promise.reject(new Error('Invalid image preview path.'))
    }
    return api.get(previewUrl.slice(4), { responseType: 'blob', signal }).then(response => response.data)
  },
  upload: (id, revision, file, role, onUploadProgress) => {
    const body = new FormData()
    body.append('revision', revision)
    body.append('image', file)
    body.append('role', role)
    return data(api.post(url(id, '/images'), body, { onUploadProgress }))
  },
  cover: (id, revision, imageId) => data(api.put(url(id, `/images/${imageId}/cover`), { revision })),
  imageOrder: (id, revision, image_ids) => data(api.put(url(id, '/images/order'), { revision, image_ids })),
  imageAlt: (id, revision, imageId, alt_text) => data(api.patch(url(id, `/images/${imageId}`), { revision, alt_text })),
  imageDelete: (id, revision, imageId) => data(api.delete(url(id, `/images/${imageId}`), { data: { revision } }))
}
