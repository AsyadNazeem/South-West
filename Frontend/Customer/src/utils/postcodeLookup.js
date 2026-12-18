import api from '@/services/api'

let lastLookup

export function lookupPostcode(code) {
  if (lastLookup?.code === code) return lastLookup.promise

  const lookup = { code }
  lookup.promise = api.get('/postcodes', { params: { code } })
    .then(({ data }) => data.results)
    .catch(error => {
      if (lastLookup === lookup && error.response?.status !== 404) lastLookup = undefined
      throw error
    })
  lastLookup = lookup
  return lookup.promise
}
