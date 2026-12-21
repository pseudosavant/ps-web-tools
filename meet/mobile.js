// Include touch-first tablets even when they request the desktop site.
export function isMobileDevice() {
  const device = globalThis.navigator
  return Boolean(device?.userAgentData?.mobile ||
    (device?.maxTouchPoints > 0 && globalThis.matchMedia?.('(pointer: coarse)').matches))
}

export function backgroundLimits(outputHeight = 720) {
  const mobile = isMobileDevice()
  return { mobile, height: outputHeight === 1080 ? 1080 : mobile ? 480 : 720, frameRate: mobile ? 15 : 30 }
}
