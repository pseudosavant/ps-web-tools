// Include touch-first tablets even when they request the desktop site.
export function isMobileDevice() {
  const device = globalThis.navigator
  return Boolean(device?.userAgentData?.mobile ||
    (device?.maxTouchPoints > 0 && globalThis.matchMedia?.('(pointer: coarse)').matches))
}

export function backgroundLimits() {
  return isMobileDevice()
    ? { mobile: true, height: 480, frameRate: 15 }
    : { mobile: false, height: 720, frameRate: 30 }
}
