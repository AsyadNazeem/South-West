import { loadEnv } from 'vite';

const env = {
    ...loadEnv('production', process.cwd(), 'VITE_'),
    ...process.env
};

const required = {
    VITE_API_URL: 'https://api.southwest.lk/api',
    VITE_PAYABLE_LIVE: 'true',
    VITE_META_PIXEL_ENABLED: 'true',
    VITE_META_PIXEL_ID: '28480896388253316',
    VITE_META_CAPI_EXTERNAL_ID_ENABLED: 'true'
};

for (const [key, expected] of Object.entries(required)) {
    if (env[key] !== expected) {
        console.error(`Invalid production configuration: ${key}`);
        process.exit(1);
    }
}

console.log('PASS: Production payment and Meta configuration');
