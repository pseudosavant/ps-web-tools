// GPU-only veto for an otherwise scheduled warp. Emit both choices in one
// command buffer. The selected path uses nonzero draw and dispatch counts.
import {change} from './profile18.mjs'

// Both adaptive policies use identical camera probes and cut detection.
export function motionKernel18(binding,decision) {
  return `
  enable f16;
  @group(0) @binding(0) var<storage,read> rgb: array<vec4h>;
  @group(0) @binding(1) var prior: texture_2d<f32>;
  @group(0) @binding(2) var<storage,read_write> ${binding};
  var<workgroup> moved: atomic<u32>;
  var<workgroup> outline: atomic<u32>;
  var<workgroup> cut: atomic<u32>;

  fn delta(p: vec2u, old: vec3f) -> f32 {
    let now = vec3f(rgb[p.y * textureDimensions(prior).x + p.x].rgb);
    let d = abs(now-old);
    return max(d.r,max(d.g,d.b));
  }

  @compute @workgroup_size(256)
  fn plan(@builtin(local_invocation_index) lane: u32) {
    let size = textureDimensions(prior);
    var changed = 0u;
    var edges = 0u;
    for (var k = lane; k < 1024u; k += 256u) {
      let p = size * (2u * vec2u(k%32u,k/32u) + 1u) / 64u;
      let old = textureLoad(prior,p,0);
      let d = delta(p,old.gba);
      changed += select(0u,1u,d > .12);
      edges += select(0u,1u,d > .08 && old.r > .05 && old.r < .95);
    }
    atomicAdd(&moved,changed);
    atomicAdd(&outline,edges);
    if (lane == 0u) {
      var scene = 0.;
      for (var k = 0u; k < 9u; k++) {
        let p = size * (2u * vec2u(k%3u,k/3u) + 1u) / 6u;
        scene += delta(p,textureLoad(prior,p,0).gba);
      }
      atomicStore(&cut,select(0u,1u,scene > 1.4));
    }
    workgroupBarrier();${decision}
  }`
}

const gate = motionKernel18('commands: array<vec4u>',`
    let key = atomicLoad(&cut) != 0u || atomicLoad(&moved) >= 26u || atomicLoad(&outline) >= 8u;
    if (lane == 0u) {
      commands[0] = vec4u(select(3u,0u,key),1u,0u,0u);
      commands[1] = vec4u(select(0u,3u,key),1u,0u,0u);
    }
    let i = lane + 2u;
    if (i < arrayLength(&commands)) {
      commands[i].x = select(0u,commands[i].w,key);
    }`)

// Record the static XL dispatch shapes after pipeline creation, without
// submitting any work. Restore the backend before the first real image.
// Each 16-byte slot stores [x,y,z,originalX] for dispatchWorkgroupsIndirect.
// The two preceding slots are drawIndirect arguments for flow and fresh XL.
function indirectXL18(gpu,model,program,input,masks,resources) {
  const calls = []
  let pipeline, group
  const recorder = {
    setPipeline(p) { pipeline=p },
    setBindGroup(i,g) {
      if (i!==0) throw Error('Expected a single XL bind group')
      group=g
    },
    dispatchWorkgroups(x,y=1,z=1) {
      if (!pipeline || !group || ![x,y,z].every(v=>Number.isInteger(v) && v>0 && v<=65535)) {
        throw Error('Unexpected XL dispatch')
      }
      calls.push({pipeline,group,x,y,z})
    }
  }
  const original = gpu.computePass
  try {
    gpu.computePass = () => recorder
    model.run()
  } finally { gpu.computePass = original }
  if (!calls.length || calls.length>256) throw Error('Unsupported adaptive XL graph')
  const buffer = gpu.device.createBuffer({
    size:(calls.length+2)*16,usage:GPUBufferUsage.INDIRECT|GPUBufferUsage.STORAGE,mappedAtCreation:true
  })
  const words = new Uint32Array(buffer.getMappedRange())
  calls.forEach(({x,y,z},i)=>words.set([x,y,z,x],(i+2)*4))
  buffer.unmap()
  const plans = masks.map(prior => resources(program,{buffer:input.buffer},prior,{buffer}))
  return {
    buffer,
    run(pass,i) {
      pass.setPipeline(program)
      pass.setBindGroup(0,plans[i])
      pass.dispatchWorkgroups(1)
      // End the writable pass before the indirect argument reads.
      gpu.batchEncoder()
      const exec = gpu.computePass()
      for (let k=0;k<calls.length;k++) {
        exec.setPipeline(calls[k].pipeline)
        exec.setBindGroup(0,calls[k].group)
        exec.dispatchWorkgroupsIndirect(buffer,(k+2)*16)
      }
    }
  }
}

export function adaptive18(source,shader) {
  const swap=(from,to)=>{source=change(source,from,to)}
  swap('pipeline(shaders.matte)',`jobs.push(compute.call(device, {
      layout:'auto',compute:{module:device.createShaderModule({code:${shader(gate)}}),entryPoint:'plan'}
    }))
    pipeline(shaders.matte)`)
  swap('warp18, refine, finish,','warp18, plan18, refine, finish,')
  swap('const smoothing = masks.map',`const adaptive18 = indirectXL18(gpu,model,plan18,input,masks,resources)
    const smoothing = masks.map`)
  swap('if (!predict18) model.run()',`if (predict18) adaptive18.run(pass,1-index)
          else model.run()`)
  swap('function draw(encoder, program, group, view)', 'function draw(encoder, program, group, view, conditional, backup)')
  swap('pass.draw(3)',`if (conditional) {
        pass.drawIndirect(adaptive18.buffer,0)
        if (backup) {
          pass.setPipeline(refine)
          pass.setBindGroup(0,backup)
          pass.drawIndirect(adaptive18.buffer,16)
        }
      } else pass.draw(3)`)
  swap('groups[0],grid18)','groups[0],grid18,true)')
  swap('groups[1],field18)','groups[1],field18,true)')
  swap('groups[2],masks[index])','groups[2],masks[index],true,smoothing[1-index])')
  return indirectXL18.toString()+'\n'+source
}
