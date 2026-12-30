import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { organizationSchema } from '../src/utils/structuredData.js'

import { homeTitle, homeDescription, homeLinks } from '../src/utils/homeIntroduction.js'
import { escapeHtml } from './htmlMeta.mjs'

export function renderHomeIntroduction(catalogue = []) {
  const anchors = links => links.map(([path, name]) =>
    '<a href="' + escapeHtml(path) + '">' + escapeHtml(name) + '</a>').join(' ')
  return '<main class="home-introduction" data-static-home-intro><div class="home-introduction-overview"><h1 id="home-store-title">' + escapeHtml(homeTitle) + '</h1><p>' +
    escapeHtml(homeDescription) + '</p><nav aria-label="Store navigation">' + anchors(homeLinks) + '</nav></div>' +
    '<!-- southwest-home-catalogue:start -->' + (catalogue.length ? '<section data-home-catalogue><h2>Explore the catalogue</h2><nav aria-label="Catalogue highlights">' +
      anchors(catalogue) + '</nav></section>' : '') + '<!-- southwest-home-catalogue:end --></main>'
}

export function removeHomeIntroduction(html) {
  return html.replace(/<div id="app"><main class="home-introduction" data-static-home-intro>[\s\S]*?<\/main><\/div>/,
    '<div id="app"></div>')
}

const SCRIPT_ID = 'southwest-jsonld-organization'

export function removeHomepageOrganizationSchema(html) {
  return html.replace(
    /<script\b[^>]*\bid\s*=\s*(["'])southwest-jsonld-organization\1[^>]*>[\s\S]*?<\/script\s*>/gi,
    ''
  )
}

export function insertHomepageOrganizationSchema(html) {
  const cleaned = removeHomepageOrganizationSchema(html)

  if (cleaned.split('</head>').length !== 2) {
    throw new Error('Expected exactly one closing head tag.')
  }

  const json = JSON.stringify(organizationSchema())
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')

  const script =
    `<script id="${SCRIPT_ID}" type="application/ld+json">${json}</script>`

  return cleaned.replace(
    '</head>',
    () => `${script}</head>`
  )
}

export async function writeHomepageOrganizationSchema(
  indexPath = resolve('dist/index.html'), catalogue
) {
  const html = await readFile(indexPath, 'utf8')
  const updated = insertHomepageOrganizationSchema(catalogue === undefined ? html : removeHomeIntroduction(html))
    .replace('<div id="app"></div>', () => '<div id="app">' + renderHomeIntroduction(catalogue) + '</div>')

  if (updated !== html) {
    await writeFile(indexPath, updated, 'utf8')
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const highlights = process.env.SW_SEO_STRICT_REFRESH === '1'
    ? JSON.parse(await readFile(resolve('dist/home-catalogue.json'), 'utf8'))
    : undefined
  await writeHomepageOrganizationSchema(undefined, highlights)
  console.log('Generated static homepage Organization schema.')
}
