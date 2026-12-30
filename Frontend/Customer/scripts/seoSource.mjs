import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {dirname,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

export function sourceIdentity() {
  const root=dirname(fileURLToPath(import.meta.url))
  const seen=new Set(), hash=createHash('sha256')
  function visit(file) {
    if(seen.has(file)) return
    seen.add(file)
    const source=readFileSync(file,'utf8')
    hash.update(source).update('\0')
    for(const match of source.matchAll(/\bfrom\s*['"](\.[^'"]+)['"]/g)) visit(resolve(dirname(file),match[1]))
  }
  visit(resolve(root,'generate-sitemap.mjs'))
  return hash.digest('hex')
}
