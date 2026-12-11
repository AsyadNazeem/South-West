export function resolveGoogleAuthStartUrl(
  configuredUrl,
  development = false
) {
  if (typeof configuredUrl !== 'string' || !configuredUrl.trim()) {
    return ''
  }

  try {
    const url = new URL(configuredUrl.trim())

    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/api/customer-auth/google'
    ) {
      return ''
    }

    if (!development) {
      return url.origin === 'https://api.southwest.lk'
        ? url.href
        : ''
    }

    if (url.protocol === 'https:') {
      return url.href
    }

    const localHosts = ['localhost', '127.0.0.1', '[::1]']

    if (
      url.protocol === 'http:' &&
      localHosts.includes(url.hostname)
    ) {
      return url.href
    }
  } catch {
    return ''
  }

  return ''
}

export function getGoogleAuthStartUrl() {
  if (import.meta.env?.MODE === 'staging') return ''
  return resolveGoogleAuthStartUrl(
    import.meta.env.VITE_GOOGLE_AUTH_START_URL,
    import.meta.env.DEV
  )
}

const googleErrors = Object.freeze({
  existing_account:
    'An account already exists with this email. Please sign in with your existing password.',
  cancelled:
    'Google sign-in was cancelled.',
  invalid_state:
    'Your sign-in session expired. Please try again.',
  not_configured:
    'Google sign-in is not configured yet.',
  unverified_email:
    'Google could not verify your email address.',
  profile_incomplete:
    'Your Google profile is missing your first or last name.',
  account_unavailable:
    'Your customer account is unavailable.',
  account_conflict:
    'Unable to sign in because of an account conflict. Please contact support.',
  google_verification_failed:
    'Google could not verify your account. Please try again.',
  invalid_google_profile:
    'Unable to verify your Google profile.',
  google_login_failed:
    'Google sign-in failed. Please try again.',
})

export function getGoogleAuthErrorMessage(reason) {
  if (typeof reason !== 'string' || !reason) {
    return ''
  }

  return Object.hasOwn(googleErrors, reason)
    ? googleErrors[reason]
    : 'Google sign-in failed. Please try again.'
}
