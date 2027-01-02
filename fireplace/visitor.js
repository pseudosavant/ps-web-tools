import { rooms } from './architecture.js'

const stride = .12
const brake = .24
const ease = u => u*u*(3-2*u)

// Share the two diagonal foot trajectories across all vertices. In stance,
// the paw moves back by exactly the distance traveled by the body. At rest
// both trajectories meet at zero reach, with the last paw settling down.
function foot(paws,index,phase,speed) {
  const step = phase-Math.floor(phase)
  const swing = Math.max(0,(step-.36)/.64)
  const arc = 4*swing*(1-swing)
  paws[index] = stride*(.18-step+ease(swing))
  paws[index+1] = .007*speed*arc*arc
}

export class Visitor {
  constructor(random = Math.random) {
    this.random = random
    this.room = null
  }

  enter(room, lens) {
    // Invert the floor intersection in architecture.surface. The raised
    // hearth ends at step[3]. In Blocks, clear the stand 13.5 studs deep.
    const {floor,unit,step} = room
    const toy = room === rooms.toy
    const edge = (floor-step[2])/unit
    const toe = toy ? .5-.5/(1-13.5*.074/3.1) : (floor-step[3])/unit
    const lo = Math.max(lens[3],(floor-941)/unit)
    const hi = Math.min(lens[3]+lens[1],toe)
    if (hi-lo < .055) return

    const y = room.ground ?? (toy ? 0 : .5-1.28*(.5-toe)/(3.1*(.5-edge)))
    const walk = hi-.56*(hi-lo)
    const w = (.5-y)/(.5-walk)
    let dir = this.random() < .5 ? 1 : -1
    this.cruise = .59+.12*this.random()
    const fraction = .32+.36*this.random()
    const halt = w*(lens[2]+lens[0]*(dir > 0 ? fraction : 1-fraction))
    const behavior = this.random()
    this.hold = behavior < .3 ? .9+.25*this.random() : behavior < .75 ? .36+.34*this.random() : 0
    // At the far edge of a panned view, approach the same stopping
    // point from the other side instead of twisting the neck too far.
    this.turn = behavior < .3 ? Math.atan2(3.1*w,-dir*halt-.025) : 0
    if (this.turn > 1.9) {
      dir = -dir
      this.turn = Math.atan2(3.1*w,-dir*halt-.025)
    }
    this.start = w*(lens[2]+(dir < 0 ? lens[0] : 0))-dir*.065
    this.stop = dir*(halt-this.start)
    this.pose = {x:this.start,y,z:3.1*(1-w),dir,phase:0,speed:1,curiosity:0,bend:0,
      look:0,yaw:0,sniff:0,flick:0,tail:0,lean:0,tilt:0,breath:0,paws:new Float32Array(4)}
  }

  // Advance in unscaled playback seconds. Only allocate a pose on entry.
  update(dt, enabled, room, lens) {
    if (!enabled || !room) {
      this.room = null
      return null
    }
    if (room !== this.room) {
      this.room = room
      this.pose = null
      this.time = -5
    }
    this.time += dt
    if (this.time < 0) return null
    if (!this.pose) {
      this.enter(room,lens)
      if (!this.pose) {
        // Keep a visit pending while the floor is out of shot.
        this.time = 0
        return null
      }
    }

    const {pose,time,cruise,stop,hold} = this
    let distance = cruise*time
    if (hold) {
      // Integrate a smoothstep velocity profile. Both speed and acceleration
      // join the stationary and constant-speed portions continuously.
      const t = time-stop/cruise-(brake+hold)*.5
      const moving = Math.max(0,Math.abs(t)-hold*.5)
      const u = Math.min(1,moving/brake)
      pose.speed = ease(u)
      const travel = moving < brake ? moving*u*u*(1-.5*u) : moving-brake*.5
      distance = stop+Math.sign(t)*cruise*travel
      pose.lean = Math.sign(t)*16*u*u*(1-u)*(1-u)
      // The flexible tip trails the hindquarters on either change
      // of pace. Keep the follow-through independent of frame rate.
      const delay = t+hold*.5-.025
      pose.tail = ease(Math.max(0,1-Math.abs(delay)/(delay < 0 ? .19 : .34)))
        + .48*ease(Math.max(0,1-Math.abs(t-hold*.5-.18)/.17))
      pose.sniff = (1-pose.speed)*Math.sin(2*Math.PI*9.5*t)
      pose.breath = (1-pose.speed)*Math.sin(2*Math.PI*3.7*t+.83)
      if (this.turn) {
        // Finish planting the feet before turning, look back down the
        // route before pushing off again. Only one glance per crossing.
        pose.look = ease(Math.min(1,Math.max(0,(hold*.5-.045-Math.abs(t))/.26)))
        pose.yaw = pose.look*this.turn
        // A small tilt follows the ear. Level the head again before
        // turning away. Short pauses still leave time to look straight.
        const tiltIn = Math.min(1,Math.max(0,(t+hold*.5-.34)/.18))
        const tiltOut = Math.min(1,Math.max(0,(hold*.5-.155-t)/.19))
        pose.tilt = .128*pose.dir*ease(tiltIn)*ease(tiltOut)
        // Prick up one ear quickly, then relax it more slowly.
        const beat = t+hold*.5-.39
        pose.flick = ease(Math.max(0,1-Math.abs(beat)/(beat < 0 ? .06 : .11)))
      }
      // The nose keeps moving while the head steadies for eye contact.
      pose.curiosity = .88*(1-pose.speed)+(.045-.037*pose.look)*pose.sniff
    }
    pose.x = this.start+pose.dir*distance
    pose.phase = distance/stride
    const gait = (distance-stop)/stride
    foot(pose.paws,0,gait+.18,pose.speed)
    foot(pose.paws,2,gait+.68,pose.speed)
    pose.bend = .65*Math.sin(1.1*pose.phase-.8*pose.speed)+.25*Math.sin(.42*pose.phase+1.75*time)

    // Keep the route fixed in world space even if the camera pans.
    const w = 1-pose.z/3.1
    const exit = w*(lens[2]+(pose.dir > 0 ? lens[0] : 0))
    if ((pose.x-exit)*pose.dir > .2) {
      this.pose = null
      this.time = -300-300*this.random()
      return null
    }
    const ground = .5+(pose.y-.5)/w
    if (ground+.08/w < lens[3] || ground > lens[3]+lens[1]) return null
    return pose
  }
}
