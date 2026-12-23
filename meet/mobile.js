// Include touch-first tablets even when they request the desktop site.
export function isMobileDevice() {
  const device = globalThis.navigator
  return Boolean(device?.userAgentData?.mobile ||
    (device?.maxTouchPoints > 0 && globalThis.matchMedia?.('(pointer: coarse)').matches))
}

export function backgroundLimits(outputHeight = 720, imageOnly = false) {
  const mobile = isMobileDevice()
  const compact = mobile && !imageOnly
  return { mobile, height: outputHeight === 1080 ? 1080 : compact ? 480 : 720, frameRate: compact ? 15 : 30 }
}
