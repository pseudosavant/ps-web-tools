// Preserve the beta 16 benchmark protocol. Only substitute the model source.
import { readFile } from 'node:fs/promises'
const worker=process.argv.includes('--worker')
const runner=new URL(worker?'./kernels16-worker.mjs':'./kernels16-run.mjs',import.meta.url)
const module=new URL('./buffers17.mjs',import.meta.url)
const code=(await readFile(runner,'utf8'))
  .replace("import { variant, beta15Integer } from './kernels16.mjs'",
    "import { buffers17 as variant } from '"+module.href+"'")
  .replace(/beta15Integer\(\)/g,'undefined')
  .replaceAll('variant(original,name,calibration)','variant(name)')
  .replaceAll('variant(source,name,calibration)','variant(name)')
  .replaceAll('import.meta.url',JSON.stringify(runner.href))
await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
