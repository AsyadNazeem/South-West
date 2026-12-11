import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(
    new URL('../src/utils/mediaUrl.js', import.meta.url),
    'utf8'
);

async function loadUtility(env) {
    const code = source.replaceAll(
        'import.meta.env',
        JSON.stringify(env)
    );

    return import(
        'data:text/javascript;base64,' +
        Buffer.from(code).toString('base64')
    );
}

const production = await loadUtility({
    VITE_API_URL: 'https://southwest.lk/api',
    VITE_MEDIA_URL: 'https://api.southwest.lk'
});

const cases = [
    [
        '/uploads/brands/images/logo.webp',
        'https://api.southwest.lk/uploads/brands/images/logo.webp'
    ],
    [
        'uploads/brands/images/logo.webp',
        'https://api.southwest.lk/uploads/brands/images/logo.webp'
    ],
    [
        'brands/images/logo.webp',
        'https://api.southwest.lk/uploads/brands/images/logo.webp'
    ],
    [
        'https://api.southwest.lk/uploads/logo.webp',
        'https://api.southwest.lk/uploads/logo.webp'
    ],
    [
        'https://external.example/logo.webp',
        'https://external.example/logo.webp'
    ],
    [
        '/uploads/products/images/product.webp',
        'https://api.southwest.lk/uploads/products/images/product.webp'
    ],
    [
        '/uploads/categories/images/category.webp',
        'https://api.southwest.lk/uploads/categories/images/category.webp'
    ],
    ['', ''],
    [null, '']
];

for (const [input, expected] of cases) {
    test(`Media URL: ${JSON.stringify(input)}`, () => {
        assert.equal(
            production.getMediaUrl(input),
            expected
        );
    });
}

test('Original brand image uses media origin', () => {
    assert.equal(
        production.getResponsiveImageUrl({
            image_url: '/uploads/brands/images/logo.webp'
        }),
        'https://api.southwest.lk/uploads/brands/images/logo.webp'
    );
});

test('Responsive image candidates use media origin', () => {
    assert.equal(
        production.getResponsiveImageSrcSet([
            {
                width: 320,
                url: '/uploads/brands/images/logo-320.webp'
            },
            {
                width: 160,
                url: '/uploads/brands/images/logo-160.webp'
            }
        ]),
        'https://api.southwest.lk/uploads/brands/images/logo-160.webp 160w, ' +
        'https://api.southwest.lk/uploads/brands/images/logo-320.webp 320w'
    );
});

test('Local development retains API origin fallback', async () => {
    const development = await loadUtility({
        VITE_API_URL: 'http://localhost:3000/api'
    });

    assert.equal(
        development.getMediaUrl('/uploads/logo.webp'),
        'http://localhost:3000/uploads/logo.webp'
    );
});

test('Blank media configuration retains API fallback', async () => {
    const utility = await loadUtility({
        VITE_API_URL: 'http://localhost:3000/api',
        VITE_MEDIA_URL: '   '
    });

    assert.equal(
        utility.getMediaUrl('/uploads/logo.webp'),
        'http://localhost:3000/uploads/logo.webp'
    );
});

test('Relative API configuration keeps uploaded media same-origin', async () => {
    const gatewayTest = await loadUtility({
        VITE_API_URL: '/api'
    });

    assert.equal(
        gatewayTest.getMediaUrl('/uploads/brands/images/logo.webp'),
        '/uploads/brands/images/logo.webp'
    );
    assert.equal(
        gatewayTest.getResponsiveImageUrl({
            image_url: 'categories/images/category.webp'
        }),
        '/uploads/categories/images/category.webp'
    );
});

test('Absolute responsive image URLs remain unchanged', () => {
    assert.equal(
        production.getResponsiveImageSrcSet([
            {
                width: 160,
                url: 'https://external.example/logo.webp'
            }
        ]),
        'https://external.example/logo.webp 160w'
    );
});

test('Invalid responsive candidates are ignored', () => {
    assert.equal(
        production.getResponsiveImageSrcSet([
            { width: 0, url: '/uploads/logo.webp' },
            { width: -160, url: '/uploads/logo.webp' },
            { width: 160, url: '' },
            { width: '320', url: '/uploads/logo.webp' }
        ]),
        ''
    );
});

test('staging projects legacy upload URLs onto staging storage', async () => {
  const utility = await loadUtility({ MODE: 'staging', VITE_API_URL: 'https://api-staging.southwest.lk/api' });
  assert.equal(utility.getMediaUrl('https://api.southwest.lk/uploads/brands/example.webp'),
    'https://api-staging.southwest.lk/uploads/brands/example.webp');
  assert.equal(utility.getMediaUrl('https://api.southwest.lk/private/example.webp'), '');
});
