const TOKEN_KEY = 'guestCheckoutToken'
const TOKEN_PATTERN = /^[a-f0-9]{64}$/i

function isInvalidSession(error) {
  return error?.response?.status === 401 &&
    error?.response?.data?.message ===
      'Guest checkout session is invalid or expired.'
}

export async function addGuestCartItem(api, payload, storage) {
  const token = storage.getItem(TOKEN_KEY)

  if (TOKEN_PATTERN.test(token || '')) {
    try {
      return await api.post(
        '/guest-checkout/session/items',
        payload,
        {
          headers: {
            'x-guest-checkout-token': token
          }
        }
      )
    } catch (error) {
      if (!isInvalidSession(error)) throw error

      if (storage.getItem(TOKEN_KEY) !== token) {
        throw error
      }

      storage.removeItem(TOKEN_KEY)
    }
  } else if (token) {
    storage.removeItem(TOKEN_KEY)
  }

  const response = await api.post(
    '/guest-checkout/session',
    payload
  )

  const newToken = response?.data?.token

  if (!TOKEN_PATTERN.test(newToken || '')) {
    throw new Error(
      'Unable to start your guest cart. Please try again.'
    )
  }

  storage.setItem(TOKEN_KEY, newToken)

  return response
}
