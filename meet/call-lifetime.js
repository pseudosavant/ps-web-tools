export function elapsedTime(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
  return parts.map(part => String(part).padStart(2, '0')).join(':')
}

// One timer per active call. Hidden tabs need neither repaints nor a screen lock.
export function createCallLifetime({ timer, keepAwake, wakeLock = navigator.wakeLock }) {
  let session = null
  let started = 0
  let interval
  let lock
  let requesting = false
  const supported = typeof wakeLock?.request === 'function'
  keepAwake.parentElement.hidden = !supported

  function tick() {
    const value = elapsedTime(Date.now() - started)
    if (timer.textContent !== value) timer.textContent = value
  }

  function wanted() {
    return supported && session && keepAwake.checked && !document.hidden
  }

  async function updateLock() {
    if (!wanted()) {
      const previous = lock
      lock = null
      if (previous) await previous.release().catch(() => {})
      return
    }
    if (requesting || lock) return
    requesting = true
    try {
      const acquired = await wakeLock.request('screen')
      if (!wanted()) {
        // A slow release must not block a new request after switching back.
        void acquired.release().catch(() => {})
        return
      }
      lock = acquired
      acquired.addEventListener('release', () => {
        // Respect power-saving decisions until the next visibility or settings change.
        if (acquired === lock) lock = null
      }, { once: true })
    } catch {
      // Power saving, browser policy or user preferences can prevent a lock.
    } finally {
      requesting = false
    }
  }

  function refresh() {
    clearInterval(interval)
    if (session && !document.hidden) {
      tick()
      interval = setInterval(tick, 1000)
    }
    void updateLock()
  }
  keepAwake.addEventListener('change', updateLock)
  document.addEventListener('visibilitychange', refresh)
  return function setSession(next) {
    if (session === next) return
    session = next
    started = Date.now()
    timer.textContent = ''
    refresh()
  }
}
