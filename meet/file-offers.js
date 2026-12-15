// The picker and a drag can stay open while participants join, leave or reconnect.
// Bind every file to the exact audience and transport the sender saw.
export function setupFileOffers({ getRun, callState, connectedFileRecipients, notify, doc = document }) {
  const form = doc.getElementById('file-form')
  const select = doc.getElementById('file-recipient')
  const input = doc.getElementById('file-input')
  const drop = doc.getElementById('file-drop')
  let picker
  let drag

  function audience() {
    const run = getRun()
    const recipient = select.value
    if (!recipient || !run?.transfers || !run.callRoom || run.exiting) return null
    const state = callState(run.session)
    if (state?.phase !== 'active') return null
    const people = connectedFileRecipients(state, new Set(run.session.activeCall.targets()))
    const peers = run.callRoom.getPeers()
    const targets = new Map()
    for (const { peerId, userId } of people) {
      if (recipient !== 'everyone' && peerId !== recipient) continue
      const peer = peers[peerId]
      if (!userId || peer?.userId !== userId || !peer.connection) return null
      targets.set(peerId, { userId, connection: peer.connection })
    }
    if (!targets.size) return null
    return { run, recipient, targets, sessionId: state.sessionId, room: run.callRoom }
  }

  function sameAudience(choice, current) {
    if (!current || choice.run !== current.run || choice.room !== current.room ||
        choice.sessionId !== current.sessionId || choice.recipient !== current.recipient ||
        choice.targets.size !== current.targets.size) return false
    for (const [id, target] of choice.targets) {
      const peer = current.targets.get(id)
      if (!peer || peer.userId !== target.userId || peer.connection !== target.connection) return false
    }
    return true
  }

  function offer(choice, files) {
    if (!files.length || !choice) return
    if (!sameAudience(choice, audience())) {
      notify('The file audience changed. Choose a recipient and offer the file again.')
      return
    }
    try {
      const offers = choice.run.transfers.offerFiles(files, [...choice.targets.keys()])
      if (!offers.length) notify('No selected recipient is connected.')
    } catch (error) {
      notify(error.message)
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault()
    picker = audience()
    if (!picker) {
      notify('No selected recipient is connected.')
      return
    }
    input.value = ''
    input.click()
  })
  input.addEventListener('change', () => {
    const choice = picker
    picker = null
    const files = Array.from(input.files)
    input.value = ''
    offer(choice, files)
  })
  input.addEventListener('cancel', () => { picker = null })

  function clearDrag() {
    drag = null
    drop.removeAttribute('data-dragging')
  }

  // Swallow missed file drops during a meeting so the browser doesn't navigate away.
  // Leave text, links and other non-file drags alone.
  function isFileDrag(event) {
    return getRun()?.transfers && event.dataTransfer?.types.includes('Files')
  }

  function dragOver(event) {
    if (!isFileDrag(event)) return
    event.preventDefault()
    if (!drop.contains(event.target)) {
      clearDrag()
      event.dataTransfer.dropEffect = 'none'
      return
    }
    drag ??= { choice: audience() }
    event.dataTransfer.dropEffect = drag.choice ? 'copy' : 'none'
    drop.toggleAttribute('data-dragging', Boolean(drag.choice))
  }

  doc.addEventListener('dragenter', dragOver)
  doc.addEventListener('dragover', dragOver)
  drop.addEventListener('dragleave', event => {
    if (!drop.contains(event.relatedTarget)) clearDrag()
  })
  doc.addEventListener('dragend', clearDrag)
  doc.addEventListener('drop', event => {
    if (!isFileDrag(event)) return
    event.preventDefault()
    const choice = drag?.choice
    clearDrag()
    if (!drop.contains(event.target)) return
    if (!choice) {
      notify('No selected recipient is connected.')
      return
    }
    const { items, files } = event.dataTransfer
    if (!files.length || Array.from(items).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
      notify('Choose individual files instead of folders.')
      return
    }
    offer(choice, Array.from(files))
  })

  return {
    reset(run) {
      if (picker?.run === run) {
        picker = null
        input.value = ''
      }
      if (!drag?.choice || drag.choice.run === run) clearDrag()
    },
  }
}
