// Run from the frontend package after Vite has emitted its staging SPA.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, basename } from 'node:path'

const root = 'dist-staging'
const files = readdirSync(root, { recursive: true }).filter(name => statSync(join(root, name)).isFile())
const contents = name => readFileSync(join(root, name), 'utf8')
const html = contents('index.html')
assert.match(html, /name="robots" content="noindex, nofollow"/)
assert.match(html, /connect-src https:\/\/api-staging\.southwest\.lk;/)
assert.equal(contents('robots.txt').trim(), 'User-agent: *\nDisallow: /')
assert.ok(files.includes('Favicon.webp'))
assert.ok(files.every(name => !/(^|\/)(\.htaccess|\.env[^/]*|sitemap[^/]*)$|\.(php|map)$/i.test(name)))
for (const [, asset] of html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)) assert.ok(files.includes(asset))
const code = files.filter(name => name.endsWith('.js')).map(contents).join('\n')
assert.ok(code.includes('https://api-staging.southwest.lk/api'))
assert.doesNotMatch(code + html, /https:\/\/api\.southwest\.lk|GTM-WVVWN69R|BEGIN (?:RSA |EC )?PRIVATE KEY/)
if (basename(process.cwd()) === 'Customer') {
  assert.ok(html.includes('https://api-staging.southwest.lk/api'))
  assert.ok(files.includes('SWShareImage.png'))
}
console.log('Verified staging shell, API, public assets and crawler controls.')
