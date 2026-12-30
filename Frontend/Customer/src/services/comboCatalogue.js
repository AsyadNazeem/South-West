import api from './api'

const root = '/store/combo-offers'
export function featuredCombos() {
  return api.get(root, {
    params: { placement: 'homepage' },
    quiet: true
  }).then(response => response.data.data)
}

export async function listCombos(params, signal) {
  return (await api.get(root, { params, signal })).data
}

export async function getCombo(slug, signal) {
  return (await api.get(root + '/' + encodeURIComponent(slug), { signal })).data.data
}

export function comboImageUrl(image, size) {
  if (!/^\/api\/store\/combo-offers\/[a-z0-9-]+\/images\/[1-9][0-9]*$/.test(image?.url || '')) return ''
  const route = image.url.slice('/api'.length)
  return api.getUri({ url: route, params: size ? { size } : undefined })
}

export async function previewComboConfiguration(slug, input, signal) {
  const url = root + '/' + encodeURIComponent(slug) + '/configuration'
  return (await api.post(url, input, { signal })).data.data
}
