import { createLabWorker } from './client.js'
import { outputSize } from '../../background-effects.js'

const round = n => +n.toFixed(4)
const surface = (w,h) => new OffscreenCanvas(w,h).getContext('2d', { willReadFrequently: true })
async function load(index, type) {
  const image = new Image()
  image.src = './fixture/' + index + '/' + type
  await image.decode()
  return image
}

// A square boundary band of the same scene width at either output resolution.
export function classify(alpha, w, h, radius) {
  const stride = w + 1
  const sums = new Uint32Array(stride * (h+1))
  for (let y=0; y<h; y++) {
    let total = 0
    for (let x=0; x<w; x++) {
      if (alpha[4*(x+y*w)] >= 128) total++
      sums[(y+1)*stride+x+1] = total + sums[y*stride+x+1]
    }
  }
  const labels = new Uint8Array(w*h)
  for (let y=0; y<h; y++) {
    for (let x=0; x<w; x++) {
      const l = Math.max(x-radius,0), r = Math.min(x+radius+1,w)
      const t = Math.max(y-radius,0), b = Math.min(y+radius+1,h)
      const area = sums[b*stride+r] - sums[b*stride+l] - sums[t*stride+r] + sums[t*stride+l]
      const a = alpha[4*(x+y*w)]
      if (area && area < (r-l)*(b-t)) labels[x+y*w] = 1
      else if (a >= 250) labels[x+y*w] = 2
      else if (a <= 5) labels[x+y*w] = 3
    }
  }
  return labels
}

const decode = Float32Array.from({length:256}, (_,i) =>
  i/255 <= .04045 ? i/255/12.92 : ((i/255+.055)/1.055)**2.4)
const encode = Uint8ClampedArray.from({length:8193}, (_,i) => 255 * (
  i/8192 <= .0031308 ? 12.92*i/8192 : 1.055*(i/8192)**(1/2.4)-.055))

// Independent target for Low. Blur premultiplied, foreground-excluded colors
// in linear light at the full evaluation resolution, then restore the person.
// The target is a reference, not a perceptual score or an actual lens.
function reference(rgb, alpha, w, h) {
  const work = surface(w,h)
  const image = new ImageData(w,h)
  for (let p=0; p<rgb.length; p+=4) {
    image.data[p+3] = 255 * (1-alpha[p]/255)**2
    for (let j=0; j<3; j++) image.data[p+j] = 255 * decode[rgb[p+j]]
  }
  work.putImageData(image,0,0)
  const result = surface(w,h)
  result.filter = 'blur(' + Math.min(w,h)*.15/24 + 'px)'
  result.drawImage(work.canvas,0,0)
  const target = result.getImageData(0,0,w,h).data
  for (let p=0; p<rgb.length; p+=4) {
    const a = target[p+3] ? alpha[p]/255 : 1
    for (let j=0; j<3; j++) {
      target[p+j] = encode[Math.round(8192*(a*decode[rgb[p+j]] + (1-a)*target[p+j]/255))]
    }
  }
  return target
}

function pixels(ctx, frame) {
  const { width, height } = ctx.canvas
  ctx.drawImage(frame,0,0,width,height)
  return ctx.getImageData(0,0,width,height).data
}
async function run(worker, ctx, source, config, i, reset, size) {
  const frame = config.original ? await createImageBitmap(source) : new VideoFrame(source, { timestamp: Math.round(i*1e6/30) })
  const { output, inferences } = await worker.render(frame, i*1000/30, { reset, size })
  try { return { bytes: pixels(ctx, output), inferences } } finally { output.close() }
}

function summarize(rows) {
  const totals = {}
  for (const key of Object.keys(rows[0])) {
    if (key !== 'id') totals[key] = round(rows.reduce((v,row) => v+row[key],0)/rows.length)
  }
  return totals
}
async function stills(config, matte, effect, photos, save) {
  const scores = []
  const samples = save ? {} : undefined
  let portrait
  // Keep calibration examples 0–5 out of all comparisons, including the baseline.
  for (const { id } of photos) {
    const [image, label] = await Promise.all([load(id,'image'),load(id,'alpha')])
    const { width:w, height:h } = outputSize(image.naturalWidth, image.naturalHeight,1080)
    if (portrait !== (w<h)) {
      portrait = w<h
      await matte.init({ ...config, mask:true, videoOutput:!config.original && !config.bitmap },portrait)
      if (effect) await effect.init({ ...config, videoOutput:!config.original && !config.bitmap },portrait)
    }
    const ctx = surface(w,h)
    const alpha = pixels(ctx,label)
    const rgb = pixels(ctx,image)
    const limit = outputSize(w,h,config.hd ? 1080 : 720)
    // Direct upload keeps the camera-sized input, but both branches must
    // render to the same output size before scoring on the reference grid.
    const input = config.directInput ? new OffscreenCanvas(w,h) : new OffscreenCanvas(limit.width,limit.height)
    input.getContext('2d',{alpha:false}).drawImage(ctx.canvas,0,0,input.width,input.height)
    const segment = (await run(matte,ctx,input,config,0,true,limit)).bytes
    const blur = effect && (await run(effect,ctx,input,config,0,true,limit)).bytes
    const target = effect && reference(rgb,alpha,w,h)
    if (save && effect && [6,7,9,11].includes(id)) {
      const [x,y] = { 6:[185,10], 7:[1110,30], 9:[805,327], 11:[340,335] }[id]
      function patch(bytes) {
        const crop = document.createElement('canvas')
        crop.width = 300
        crop.height = 272
        crop.getContext('2d').putImageData(new ImageData(bytes,w,h),-x,-y)
        return crop.toDataURL('image/webp',.955)
      }
      samples[id] = { mask:patch(segment), blur:patch(blur), label:patch(alpha), target:patch(target) }
    }
    const region = classify(alpha,w,h,18)
    if (save && (!effect || id>=90)) {
      // Pick the same patch for all candidates, using only the annotation.
      // Favor the upper part of the silhouette and partially covered edges.
      let best = -1, x = 0, y = 0
      for (let top=0;top<h*.65 && top+320<=h;top+=80) {
        for (let left=0;left+320<=w;left+=80) {
          let score = 0
          for (let j=top+48;j<top+272;j+=2) for (let i=left+48;i<left+272;i+=2) {
            const a = alpha[4*(j*w+i)]/255
            if (region[j*w+i] === 1) score += .1 + a*(1-a)
          }
          if (score > best) { best = score; x = left; y = top }
        }
      }
      const patch = document.createElement('canvas')
      patch.width = patch.height = 320
      function png(bytes) {
        patch.getContext('2d').putImageData(new ImageData(bytes,w,h),-x,-y)
        return patch.toDataURL()
      }
      samples[id] = { mask:png(segment), label:png(alpha), x,y }
      if (effect) {
        for (const [key,bytes] of Object.entries({blur,target,source:rgb})) {
          patch.getContext('2d').putImageData(new ImageData(bytes,w,h),-x,-y)
          samples[id][key] = patch.toDataURL('image/webp',.955)
        }
      }
    }
    let outline = 0, leaks = 0, spill = 0, foreground = 0, background = 0, n=0, nf=0, nb=0
    let full = 0, missing = 0
    for (let i=0; i<w*h; i++) {
      const p = i*4
      full += Math.abs(segment[p]-alpha[p])
      if (region[i] === 1) {
        outline += Math.abs(segment[p]-alpha[p])
        if (effect) for (let j=0; j<3; j++) spill += Math.abs(blur[p+j]-target[p+j])
        n++
      } else if (region[i] === 2) {
        missing += Math.max(0, alpha[p]-segment[p])
        if (effect) for (let j=0; j<3; j++) foreground += Math.abs(blur[p+j]-rgb[p+j])
        nf++
      } else if (region[i] === 3) {
        leaks += Math.max(0, segment[p]-alpha[p])
        if (effect) for (let j=0; j<3; j++) background += Math.abs(blur[p+j]-target[p+j])
        nb++
      }
    }
    if (!(n && nf && nb)) throw Error('Empty comparison region for sample '+id)
    scores.push({ id, outline:100*outline/(255*n), full:100*full/(255*w*h),
      ...(effect && { foreground:foreground/(3*nf), edgeRGB:spill/(3*n), backRGB:background/(3*nb) }),
      missing:100*missing/(255*nf), excess:100*leaks/(255*nb) })
  }
  return { ...summarize(scores), photos:scores.map(s=>[s.id,round(s.outline)]), samples }
}

// Start each sequence with a fresh keyframe. Translate labeled images by
// integer pixels. Compare aligned masks only in the common visible rectangle.
async function moving(config, matte) {
  const w = 1280, h = 720
  const ctx = surface(w,h)
  const input = new OffscreenCanvas(w,h)
  const draw = input.getContext('2d',{alpha:false})
  const rows = []
  await matte.init({ ...config, mask:true, videoOutput:!config.original && !config.bitmap })
  let total = 0, inferred = 0
  for (const id of [6,7,9]) {
    const [image,label] = await Promise.all([load(id,'image'), load(id,'alpha')])
    const scale = Math.max((w+128)/image.naturalWidth,(h+80)/image.naturalHeight)
    const dw = Math.round(image.naturalWidth*scale), dh = Math.round(image.naturalHeight*scale)
    const fixed = new OffscreenCanvas(dw,dh)
    fixed.getContext('2d').drawImage(image,0,0,dw,dh)
    const labels = surface(dw,dh)
    const alpha = pixels(labels,label)
    const region = classify(alpha,dw,dh,12)
    for (const speed of [4,16]) {
      let error=0, jitter=0, count=0, previous, lastX, lastY, skipError=0, skips=0
      for (let f=0; f<13; f++) {
        const x = Math.floor((dw-w)/2) + speed*(3-Math.abs(f-6))
        const y = Math.floor((dh-h)/2) + Math.round(speed*Math.sin(f/2))
        draw.drawImage(fixed,-x,-y)
        const {bytes, inferences} = await run(matte,ctx,input,config,f,f===0)
        total++
        if (previous) {
          for (let j=24; j<h-24; j++) for (let i=24; i<w-24; i++) {
            const truth = x+i+(j+y)*dw
            if (region[truth] !== 1) continue
            const value = bytes[4*(j*w+i)]
            const delta = Math.abs(value-alpha[4*truth])
            error += delta
            if (inferences===inferred) { skipError += delta; skips++ }
            jitter += Math.abs(value-previous[4*((j+y-lastY)*w+i+x-lastX)])
            count++
          }
        }
        inferred = inferences
        previous=bytes
        lastX=x
        lastY=y
      }
      rows.push({id, speed, error:error*100/count/255, jitter:jitter*100/count/255,
        skipError: skips ? skipError*100/skips/255 : 0 })
    }
  }
  const subset = speed => summarize(rows.filter(row=>row.speed===speed))
  return { inferred, total, slow:subset(4), fast:subset(16) }
}

export async function measure({config,suite,photos,save}) {
  const matte = createLabWorker()
  const effect = suite === 'mask' ? null : createLabWorker()
  try {
    return suite === 'motion' ? await moving(config,matte) : await stills(config,matte,effect,photos,save)
  } finally {
    matte.close()
    effect?.close()
  }
}
