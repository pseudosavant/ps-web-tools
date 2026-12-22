// Local inference weights derived from Longpipe. See
// vendor/background-effects/longpipe/WEIGHTS_LICENSE for the MIT notice.
// Expand once in the camera worker. Rendering still uses the FP16 kernels.
// Each block stores a half-precision peak and 32 symmetric integer codes.
const block = 32

function check(valid) {
  if (!valid) throw Error('Invalid packed background model')
}

export function unpackWeights(buffer) {
  check(buffer instanceof ArrayBuffer && buffer.byteLength >= 8 && buffer.byteLength <= 20_000_000)
  const header = new DataView(buffer)
  check(header.getUint32(0) === 0x52544d31) // RTM1
  const size = header.getUint32(4, true)
  check(size > 0 && size <= 65536 && size % 2 === 0 && size <= buffer.byteLength - 8)
  const tree = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, size)))
  const bytes = new Uint8Array(buffer)
  let offset = size + 8
  let remaining = 8_000_000
  function read(n) {
    check(offset + 2*n <= bytes.length)
    const a = new Uint16Array(buffer, offset, n)
    offset += 2*n
    return a
  }
  function layer({bits, count, biases}) {
    check([4,6,8,16].includes(bits) && Number.isInteger(count) && count > 0 &&
      Number.isInteger(biases) && biases > 0 && count + biases <= remaining)
    remaining -= count + biases
    // Copies prevent a small bias tensor retaining the packed download.
    const bias = read(biases).slice()
    if (bits === 16) return { weights: read(count).slice(), bias }
    check(count % block === 0)
    const peaks = read(count / block)
    const end = offset + count * bits / 8
    check(end <= bytes.length)
    const weights = new Uint16Array(count)
    const dest = typeof Float16Array === 'function' ? new Float16Array(weights.buffer) : null
    const center = (1 << (bits - 1)) - 1
    const mask = (1 << bits) - 1
    let index = 0
    // Production XL uses whole bytes. Skip the bit reservoir and read
    // the FP16 peaks directly when the browser supports them.
    if (bits === 8 && dest) {
      check(!bytes.subarray(offset,end).includes(255))
      const levels = new Float16Array(peaks.buffer,peaks.byteOffset,peaks.length)
      for (let b = 0; b < peaks.length; b++) {
        check(peaks[b] < 0x7c00)
        const scale = levels[b] / 127
        for (let j = 0; j < block; j++) dest[index++] = (bytes[offset++] - 127) * scale
      }
      return { weights, bias }
    }
    for (let b = 0; b < peaks.length; b++) {
      const peak = peaks[b]
      check(peak < 0x7c00)
      const exp = peak >> 10
      const mantissa = exp ? 1024 + (peak & 1023) : peak
      const exponent = Math.max(0,exp-1)
      const scale = mantissa * 2 ** (exponent-24) / center
      let word = 0, available = 0
      for (let j = 0; j < block; j++) {
        if (available < bits) {
          word |= bytes[offset++] << available
          available += 8
        }
        const code = (word & mask) - center
        check(code <= center)
        if (dest) dest[index++] = code * scale
        else {
          // Older engines. Normalize the integer mantissa and round to
          // binary16. An odd denominator prevents ties. Stop at exponent
          // zero for subnormals. Zero has no implied leading bit.
          const product = Math.abs(code) * mantissa
          const shift = Math.min(exponent, Math.clz32(product / center) - 21)
          const scaled = Math.round((product << shift) / center)
          weights[index++] = product ? (code & 0x8000) | (((exponent-shift) << 10) + scaled) : 0
        }
        word >>>= bits
        available -= bits
      }
    }
    check(offset === end)
    return { weights, bias }
  }
  function unpack(item, depth = 0) {
    check(item && typeof item === 'object' && depth <= 10)
    if (Object.hasOwn(item, 'bits')) return layer(item)
    if (Array.isArray(item)) return item.map(x => unpack(x, depth+1))
    return Object.fromEntries(Object.entries(item).map(([k,v]) => [k, unpack(v, depth+1)]))
  }
  const model = unpack(tree)
  check(model.base?.encoder && model.base?.decoder && model.wrapper && offset === bytes.length)
  return model
}
