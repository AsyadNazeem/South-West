// Run one catalog size per process so peak RSS is independently measurable.
import { mkdtemp, mkdir, writeFile, stat, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { writeLandings, landingMarker } from './landingPages.mjs'
const size = Number(process.argv[2])
if (![228,1000,5000].includes(size)) throw new Error('Choose 228, 1000 or 5000 products')
const root = await mkdtemp(join(tmpdir(),'sw-taxonomy-benchmark-'))
try {
  const stage=join(root,'stage')
  await mkdir(join(stage,'product'),{recursive:true})
  const entities=[]
  function add(kind,id,ancestors=[]) {
    entities.push({kind,id:String(id),slug:kind+'-'+id,name:kind+' '+id,ancestors})
  }
  for(let i=1;i<=40;i++) add('category',i,i<=5?[]:[String(1+i%4)])
  for(let i=1;i<=17;i++) add('brand',i)
  const products=[], offers=new Map()
  for(let i=0;i<size;i++) {
    const public_id='00000000-0000-0000-0000-'+String(i).padStart(12,'0'), path='/product/lamp-'+public_id
    // Absent IDs model catalog items assigned to an inactive taxonomy.
    const p={id:i+1,public_id,slug:'lamp',item_name:'Lamp '+i,path,brand_id:i%19===0?99:1+(i%16),category_id:i%23===0?99:6+i%34}
    products.push(p)
    offers.set(path,{image:'https://api.southwest.lk/uploads/products/lamp.png',offers:{priceCurrency:'LKR',price:'1999.00',availability:'https://schema.org/InStock'}})
    await writeFile(join(stage,path.slice(1)+'.html'),'<script id="southwest-product-data" type="application/json">'+JSON.stringify({product:p})+'</script>')
  }
  const shell='<html><head>'+landingMarker+'<title>Store</title></head><body><div id="app"></div></body></html>'
  const start=performance.now()
  await writeLandings(shell,{success:true,count:entities.length,data:entities},products,offers,stage,'https://api.southwest.lk')
  const renderMs=Math.round(performance.now()-start)
  const files=(await readdir(stage)).filter(name=>name!=='product')
  let bytes=0
  for(const f of files) bytes+=(await stat(join(stage,f))).size
  const verification=spawnSync('python3',['-c',`
import json,sys,time
from pathlib import Path
sys.path.insert(0,sys.argv[2])
from landing_inventory import validate_landings,MARKER
from product_seo_recovery import PublicationTransaction,atomic_write
stage=Path(sys.argv[1]).resolve()
live=stage.parent/'live'
(live/'product').mkdir(parents=True)
(live/'app-shell.html').write_bytes(MARKER)
start=time.monotonic()
files,urls=validate_landings(stage)
validated=time.monotonic()
pending=[(live/name,(stage/name).read_bytes()) for name in sorted(files)]
tx=PublicationTransaction.prepare(live,stage.parent/'recovery',pending,[])
tx.bind_frontend_identity()
tx.begin()
for path,data in pending: atomic_write(path,data)
tx.commit()
elapsed=time.monotonic()-validated
print(json.dumps(dict(validationMs=round((validated-start)*1000),publishMs=round(elapsed*1000),journalBytes=sum(p.stat().st_size for p in tx.directory.rglob('*') if p.is_file()))))
`,stage,fileURLToPath(new URL('.',import.meta.url))],{encoding:'utf8'})
  if(verification.status!==0) throw new Error(verification.stderr)
  console.log(JSON.stringify({size,renderMs,files:files.length,bytes,nodePeakMiB:Math.round(process.resourceUsage().maxRSS/1024),...JSON.parse(verification.stdout.trim().split('\n').at(-1))}))
} finally {
  await rm(root,{recursive:true,force:true})
}
