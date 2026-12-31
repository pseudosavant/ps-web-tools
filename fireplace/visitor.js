import { rooms } from './architecture.js'

const stride = .12
const brake = .13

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

    const y = toy ? 0 : .5-1.28*(.5-toe)/(3.1*(.5-edge))
    const walk = hi-.56*(hi-lo)
    const w = (.5-y)/(.5-walk)
    const dir = this.random() < .5 ? 1 : -1
    this.start = w*(lens[2]+(dir < 0 ? lens[0] : 0))-dir*.065
    this.cruise = .59+.12*this.random()
    this.stop = .065+w*lens[0]*(.32+.36*this.random())
    this.hold = this.random() < .75 ? .36+.34*this.random() : 0
    this.pose = {x:this.start,y,z:3.1*(1-w),dir,phase:0,speed:1,curiosity:0,bend:0}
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
      // Integrate the speed ramps on either side of the sniff. Distance
      // drives the feet, so a pause never slides them along the floor.
      const t = time-stop/cruise-(brake+hold)*.5
      const moving = Math.max(0,Math.abs(t)-hold*.5)
      pose.speed = Math.min(1,moving/brake)
      const travel = moving < brake ? moving*pose.speed*.5 : moving-brake*.5
      distance = stop+Math.sign(t)*cruise*travel
      pose.curiosity = (1-pose.speed)*(.88+.12*Math.sin(2*Math.PI*9.5*t))
    }
    pose.x = this.start+pose.dir*distance
    pose.phase = distance/stride
    pose.bend = .65*Math.sin(1.1*pose.phase-.8*pose.speed)+.25*Math.sin(.42*pose.phase+1.75*time)

    // Keep the route fixed in world space even if the camera pans.
    const w = 1-pose.z/3.1
    const exit = w*(lens[2]+(pose.dir > 0 ? lens[0] : 0))
    if ((pose.x-exit)*pose.dir > .2) {
      this.pose = null
      this.time = -300-300*this.random()
      return null
    }
    const foot = .5+(pose.y-.5)/w
    if (foot+.08/w < lens[3] || foot > lens[3]+lens[1]) return null
    return pose
  }
}
