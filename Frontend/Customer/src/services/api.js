
import axios from 'axios'

const api = axios.create({
    baseURL: import.meta.env.VITE_API_URL,
    headers: {
        'Content-Type': 'application/json',
    },
    timeout: 15000,
})

let progressRequestId = 0
function dispatchProgress(type, id) {
    if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent(`southwest:progress-${type}`, { detail: { id } }))
    }
}

// Attach the customer token to protected API requests.
api.interceptors.request.use(
    config => {
        try {
            if (config.method?.toLowerCase() === 'get' && !config.quiet) {
                config._progressId = ++progressRequestId
                dispatchProgress('start', config._progressId)
            }
            let token = null
            try {
                token = globalThis.sessionStorage?.getItem('customerToken') || null
            } catch {
                token = null
            }

            if (token) {
                config.headers.Authorization = `Bearer ${token}`
            } else {
                delete config.headers.Authorization
            }

            return config
        } catch (error) {
            if (config._progressId) dispatchProgress('end', config._progressId)
            return Promise.reject(error)
        }
    },
    error => Promise.reject(error),
)

api.interceptors.response.use(
    response => {
        if (response.config?._progressId) dispatchProgress('end', response.config._progressId)
        return response
    },
    error => {
        if (error.config?._progressId) dispatchProgress('end', error.config._progressId)
        return Promise.reject(error)
    },
)


// Shared-hosting optimization: bounded public GET cache.
const PUBLIC_CACHE_TTL = new Map([
    ['/store/categories', 300000],
    ['/store/brands', 300000],
    ['/store/homepage-banners', 120000],
    ['/store/homepage-sections', 120000],
    ['/store/contact-information', 300000],
])

const publicCache = new Map()
const pendingPublicRequests = new Map()
const MAX_CACHE_ENTRIES = 30

const originalGet = api.get.bind(api)

function hasCustomerSession() {
    try {
        return Boolean(
            globalThis.sessionStorage?.getItem('customerToken')
        )
    } catch {
        // Disable caching if session state cannot be verified.
        return true
    }
}

function copyPublicResponse(response) {
    return {
        ...response,
        data: structuredClone(response.data)
    }
}

api.get = function (url, config) {
    const ttl = PUBLIC_CACHE_TTL.get(url)

    // Only cache explicitly approved, anonymous requests
    // without custom request configuration.
    if (
        !ttl ||
        hasCustomerSession() ||
        config != null ||
        typeof structuredClone !== 'function'
    ) {
        return originalGet(url, config)
    }

    const key = url
    const now = Date.now()

    for (const [entryKey, entry] of publicCache) {
        if (entry.expiresAt <= now) {
            publicCache.delete(entryKey)
        }
    }

    const cached = publicCache.get(key)

    if (cached) {
        return Promise.resolve(
            copyPublicResponse(cached.response)
        )
    }

    const pending = pendingPublicRequests.get(key)

    if (pending) {
        return pending.then(copyPublicResponse)
    }

    const request = originalGet(url)
        .then(response => {
            const cacheControl = String(
                response.headers?.['cache-control'] || ''
            )

            if (
                response.status === 200 &&
                !hasCustomerSession() &&
                !response.config?.headers?.Authorization &&
                !/no-store|no-cache|private/i.test(cacheControl)
            ) {
                while (
                    publicCache.size >= MAX_CACHE_ENTRIES
                ) {
                    publicCache.delete(
                        publicCache.keys().next().value
                    )
                }

                publicCache.set(key, {
                    response: copyPublicResponse(response),
                    expiresAt: Date.now() + ttl
                })
            }

            return response
        })
        .finally(() => {
            pendingPublicRequests.delete(key)
        })

    pendingPublicRequests.set(key, request)

    return request.then(copyPublicResponse)
}

export default api
