import { storedZip } from './recording-files.js'
import { openRecording } from './recording-import.js'

// Only one job per worker. Coalesce progress to whole percentages.
self.onmessage = async ({ data }) => {
  let last = -1
  function progress(value) {
    const percent = Math.floor(value * 100)
    if (last !== percent) self.postMessage({ progress: value })
    last = percent
  }
  try {
    const process = Array.isArray(data) ? storedZip : openRecording
    self.postMessage({ result: await process(data, { progress }) })
  } catch {
    self.postMessage({ failed: true })
  }
}
