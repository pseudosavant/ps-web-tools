// The single-file build substitutes portable/resources.js at bundle time.
export const embedded = false
export const entryUrl = page => new URL('./', page)
export const createWorker = name => new Worker(new URL(name, import.meta.url), { type: 'module' })
export const readAsset = (name, options) => fetch(new URL(name, import.meta.url), options)

export async function readBinary(name, options) {
  const response = await readAsset(name, options)
  if (!response.ok) throw Error('Unavailable model')
  return response.arrayBuffer()
}
