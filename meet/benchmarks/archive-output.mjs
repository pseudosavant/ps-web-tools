// Some benchmarks read RECORDING_ARCHIVE. A later export in the same
// terminal must never replace that input, even if it appears mid-call.
import { constants, copyFile, lstat } from 'node:fs/promises'

export async function checkOutput(path) {
  if (!path) return
  try { await lstat(path) }
  catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  throw Error('Recording output already exists. Choose a new RECORDING_ARCHIVE path.')
}

export async function saveOutput(download, path) {
  await copyFile(await download.path(), path, constants.COPYFILE_EXCL)
}
