import { entryUrl } from './resources.js'
import { createInvite, meetingLabel, readInvite } from './invite.js'
import { createCalendarPanel, createScheduleEditor } from './calendar.js'
import { setupSavedMeetings } from './saved-meetings.js'
import { initials } from './call-view.js'
import { t } from './i18n.js'

const id = name => document.getElementById(name)
const creationError = 'A secure invite could not be generated. Open Room to Meet over HTTPS or on localhost.'
const defaults = () => ({ title: 'Meeting', mode: 'controlled', admission: 'automatic' })

// Some mobile browsers pan the page behind a software keyboard without
// shrinking the CSS viewport. Keep the open form in the visible area.
function fitKeyboard(dialog) {
  const viewport = window.visualViewport
  if (!viewport) return
  function reset() {
    dialog.removeAttribute('data-keyboard')
    dialog.style.removeProperty('--invite-top')
    dialog.style.removeProperty('--invite-bottom')
    dialog.style.removeProperty('--invite-height')
  }
  function update(event) {
    if (viewport.scale !== 1 || innerHeight - viewport.height < 80) return reset()
    dialog.setAttribute('data-keyboard', '')
    dialog.style.setProperty('--invite-top', viewport.offsetTop + 'px')
    dialog.style.setProperty('--invite-bottom', Math.max(0, innerHeight - viewport.height - viewport.offsetTop) + 'px')
    dialog.style.setProperty('--invite-height', viewport.height + 'px')
    const field = document.activeElement
    if (event?.type !== 'scroll' && dialog.contains(field) && field.matches('input, select')) {
      field.scrollIntoView({ block: 'nearest' })
    }
  }
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
  dialog.addEventListener('close', () => {
    viewport.removeEventListener('resize', update)
    viewport.removeEventListener('scroll', update)
    reset()
  }, { once: true })
  update()
}

function policy({ mode, admission }) {
  if (mode === 'open') return 'Anyone with the link can start or join.'
  if (admission === 'organizer') return 'You start the call and approve each guest.'
  if (admission === 'participants') return 'You start the call. Anyone in the call can approve guests.'
  return 'You start the call. Guests join automatically.'
}

function formOptions() {
  const mode = id('room-type').value
  return {
    title: meetingLabel(id('meeting-name').value, 64, 'Meeting'), mode,
    admission: mode === 'open' ? 'automatic' : id('default-admission').value,
  }
}

function record(links, schedule = null, saved = false) {
  return { links, schedule, saved, invite: readInvite(links.organizerUrl || links.guestUrl) }
}

export function setupInvitations({ showDialogue, notify, setFeedback, canStart, onStart, onName, prepare }) {
  let next = defaults()
  let draft, editor, shown, pending
  const create = id('create-dialog')
  const ready = id('ready-dialog')
  const guestDialog = id('links-dialog')
  const calendar = createCalendarPanel(id('meeting-calendar'))
  const scheduleEditor = createScheduleEditor(id('edit-schedule'))
  const saved = setupSavedMeetings({
    showDialogue, notify,
    onStart: links => { if (canStart()) onStart(links, false) },
    onInvite: (links, schedule) => showReady(record(links, schedule, true)),
    onEdit: (links, schedule) => edit('edit', record(links, schedule, true)),
    onForget(roomId) {
      if (draft && (!roomId || draft.invite.roomId === roomId)) setDraft(null)
      if (shown?.entry && (!roomId || shown.entry.invite.roomId === roomId)) ready.close()
      if (editor?.entry && (!roomId || editor.entry.invite.roomId === roomId)) create.close()
    },
  })

  function setDraft(entry) {
    draft = entry
    id('reopen-invite').hidden = !draft
  }

  function identity() {
    const name = id('display-name').value.trim() || t(next.mode === 'controlled' ? 'Organizer' : 'Guest')
    id('home-name').textContent = name
    id('home-initials').textContent = initials(name)
  }

  function refreshForm() {
    const options = formOptions()
    id('default-admission-field').hidden = options.mode === 'open'
    id('policy-summary').textContent = t(policy(options))
    const prior = editor?.entry?.invite
    const revised = prior && Object.keys(options).some(key => prior[key] !== options[key])
    id('revision-note').hidden = !revised
    id('create-submit').textContent = t(revised ? 'Create new links' : editor?.kind === 'later' ? 'Create link' : 'Done')
    create.querySelector('.saving-choice').hidden = Boolean(prior && !revised)
  }

  function edit(kind, entry) {
    const now = kind === 'now'
    editor = { kind, entry }
    const options = entry?.invite ?? (now ? next : defaults())
    id('create-title').textContent = t(now ? 'Meeting options' : entry ? 'Edit meeting' : 'Link for later')
    id('creator-field').hidden = !now
    id('creator-name').value = id('display-name').value
    id('meeting-name').value = options.title === 'Meeting' ? '' : options.title
    id('room-type').value = options.mode
    id('default-admission').value = options.admission
    id('room-options').open = now || Boolean(entry)
    if (entry) scheduleEditor.show(entry.schedule)
    else scheduleEditor.clear()
    id('create-error').textContent = ''
    id('create-submit').disabled = false
    refreshForm()
    showDialogue('create-dialog')
    fitKeyboard(create)
    id(now ? 'creator-name' : 'meeting-name').focus()
  }

  async function remember(entry) {
    entry.saved = await saved.remember(entry.links, entry.schedule)
    if (entry.saved && draft === entry) setDraft(null)
    if (shown?.entry === entry) savedMessage(entry)
  }

  function savedMessage(entry) {
    const backup = id('private-details')
    const unsaved = !entry.saved && Boolean(entry.links.organizerUrl)
    id('ready-saved').hidden = !entry.saved
    id('keep-private').hidden = !unsaved
    if (unsaved) ready.setAttribute('aria-describedby', 'keep-private')
    else ready.removeAttribute('aria-describedby')
    // Storage can finish after someone has already used the backup controls.
    // Never hide a focused control, manual copy field or download feedback.
    if (!backup.contains(document.activeElement) && !id('private-feedback').textContent &&
        id('private-copy-field').hidden) backup.open = unsaved
    id('save-start').classList.toggle('button-primary', unsaved)
    id('save-start').classList.toggle('button-secondary', !unsaved)
  }

  id('create-form').addEventListener('input', refreshForm)
  id('create-form').addEventListener('submit', async event => {
    event.preventDefault()
    const form = editor
    if (!form || id('create-submit').disabled) return
    refreshForm()
    const options = formOptions()
    if (form.kind === 'now') {
      next = options
      onName(meetingLabel(id('creator-name').value, 40, ''))
      identity()
      create.close()
      return
    }
    const schedule = form.entry ? scheduleEditor.read() : null
    if (schedule === undefined) return
    if (form.entry && id('revision-note').hidden) {
      const prior = form.entry.schedule
      if (form.entry.saved && (schedule?.start !== prior?.start || schedule?.minutes !== prior?.minutes)) {
        id('create-submit').disabled = true
        const ok = await saved.updateSchedule(form.entry.links, schedule, true)
        if (form !== editor || !create.open) return
        id('create-submit').disabled = false
        if (!ok) {
          id('create-error').textContent = t('Could not update saved meetings.')
          return
        }
      }
      form.entry.schedule = schedule
      create.close()
      showReady(form.entry)
      return
    }
    id('create-submit').disabled = true
    try {
      const links = await createInvite(options, entryUrl(location.href))
      if (editor !== form || !create.open) return
      const entry = record(links, schedule)
      setDraft(entry)
      create.close()
      showReady(entry, true)
      void remember(entry)
    } catch {
      if (editor === form) id('create-error').textContent = t(creationError)
    } finally {
      if (editor === form) id('create-submit').disabled = false
    }
  })
  create.addEventListener('close', () => {
    if (create.open) return
    editor = null
    scheduleEditor.clear()
  })
  id('edit-options').addEventListener('click', () => edit('now'))
  id('open-later').addEventListener('click', () => edit('later'))
  id('reopen-invite').addEventListener('click', () => { if (draft) showReady(draft) })

  async function meetNow() {
    if (!canStart() || pending) return
    const token = pending = {}
    const page = location.href
    id('entry-actions').inert = true
    setFeedback()
    try {
      prepare()
      const links = await createInvite(next, entryUrl(page))
      if (pending !== token || location.href !== page || !canStart()) return
      next = defaults()
      onStart(links, true, !saved.enabled)
      void saved.remember(links)
    } catch {
      if (pending === token) setFeedback(creationError)
    } finally {
      if (pending === token) {
        pending = null
        id('entry-actions').inert = false
      }
    }
  }
  id('open-create').addEventListener('click', meetNow)

  function resetFields() {
    id('guest-qr').open = false
    id('guest-qr-image').hidden = id('guest-qr-error').hidden = true
    const canvas = id('guest-qr-canvas')
    canvas.width = canvas.height = 1
    id('guest-copy-field').hidden = id('private-copy-field').hidden = true
    id('private-details').open = false
    id('guest-link').value = id('private-copy-value').value = ''
    id('link-feedback').textContent = id('private-feedback').textContent = ''
  }

  function present(guestUrl, entry) {
    // The in-call guest dialog never receives the organizer capability.
    const dialog = entry ? ready : guestDialog
    resetFields()
    if (entry) savedMessage(entry)
    shown = { guestUrl, entry, dialog }
    id(entry ? 'ready-slot' : 'guest-slot').append(id('guest-tools'))
    const share = id('share-guest')
    share.hidden = true
    try {
      share.hidden = !(navigator.share && (!navigator.canShare || navigator.canShare({ url: guestUrl })))
    } catch { /* Copy and QR remain available. */ }
    showDialogue(dialog.id)
    fitKeyboard(dialog)
    dialog.scrollTop = 0
    id('copy-guest').focus()
  }

  function showCalendar(entry) {
    calendar.show(entry.links.guestUrl, entry.schedule, schedule => {
      entry.schedule = schedule
      void saved.updateSchedule(entry.links, schedule, entry.saved === true)
    })
  }

  function showReady(entry, created = false) {
    id('ready-done').disabled = false
    const { invite, links } = entry
    id('ready-title').textContent = t(created ? 'Invite ready' : 'Meeting details')
    id('ready-name').textContent = invite.title === 'Meeting' ? '' : invite.title
    id('ready-policy').textContent = t(policy(invite))
    id('ready-policy').hidden = created && invite.mode === 'controlled' && invite.admission === 'automatic'
    id('private-link-section').hidden = !links.organizerUrl
    showCalendar(entry)
    present(links.guestUrl, entry)
  }

  id('ready-done').addEventListener('click', async () => {
    const current = shown
    id('ready-done').disabled = true
    await saved.flush()
    if (current === shown && ready.open) ready.close()
  })

  function organizer(links) {
    if (!links?.organizerUrl) return
    const entry = record(links)
    showReady(entry)
    void saved.find(links).then(found => {
      if (!found || shown?.entry !== entry || !ready.open) return
      entry.saved = true
      savedMessage(entry)
      if (found.schedule && !entry.schedule && !id('meeting-calendar').querySelector('details[open]')) {
        entry.schedule = found.schedule
        showCalendar(entry)
      }
    })
  }

  for (const dialog of [guestDialog, ready]) {
    dialog.addEventListener('close', () => {
      if (dialog.open) return
      if (dialog === ready) calendar.clear()
      if (shown?.dialog !== dialog) return
      shown = null
      resetFields()
    })
  }
  id('revise-invite').addEventListener('click', () => {
    if (!shown?.entry) return
    ready.close()
    edit('edit', shown.entry)
  })
  id('private-details').addEventListener('toggle', event => {
    const details = event.currentTarget
    if (details.open && details.contains(document.activeElement)) details.scrollIntoView({ block: 'nearest' })
  })
  id('guest-qr').addEventListener('toggle', async event => {
    const details = event.currentTarget
    const current = shown
    const focus = document.activeElement
    const image = id('guest-qr-image')
    const visible = () => current && shown === current && current.dialog.open && details.open && image.hidden
    if (!visible()) return
    id('guest-qr-error').hidden = true
    try {
      // A slow or unavailable QR library must never block joining a call.
      const { drawGuestInviteQr } = await import('./invite-qr.js')
      if (!visible()) return
      drawGuestInviteQr(id('guest-qr-canvas'), current.guestUrl)
      image.hidden = false
      if (document.activeElement === focus) id('guest-qr-canvas').scrollIntoView({ block: 'nearest' })
    } catch {
      if (visible()) id('guest-qr-error').hidden = false
    }
  })
  id('share-guest').addEventListener('click', async () => {
    const current = shown
    if (!current?.dialog.open) return
    id('link-feedback').textContent = ''
    try {
      await navigator.share({ url: current.guestUrl })
    } catch (error) {
      if (error.name !== 'AbortError' && shown === current && current.dialog.open) {
        id('link-feedback').textContent = t('Could not share. Copy the guest link instead.')
      }
    }
  })
  id('save-start').addEventListener('click', () => {
    const url = shown?.entry?.links.organizerUrl
    if (!ready.open || !url) return
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([url + '\n'], { type: 'text/plain' }))
    link.download = 'room-to-meet-private.txt'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
    id('private-feedback').textContent = t('Private link downloaded. Keep the file safe.')
  })

  async function copy(value, privateLink = false, current = shown) {
    if (!value || (current && !current.dialog.open)) return
    const line = id(privateLink ? 'private-feedback' : 'link-feedback')
    const page = location.href
    try {
      await navigator.clipboard.writeText(value)
      const message = privateLink ? 'Private start link copied.' : 'Guest link copied.'
      if (current && current === shown && current.dialog.open) line.textContent = t(message)
      if (!current) notify(message, 2300)
    } catch {
      if (!current && page === location.href && !document.querySelector('dialog[open]')) {
        present(value)
      } else if (!current || shown !== current || !current.dialog.open) return
      const input = id(privateLink ? 'private-copy-value' : 'guest-link')
      input.parentElement.hidden = false
      input.value = value
      input.focus()
      input.select()
      line.textContent = t('Copy the selected link.')
    }
  }
  id('copy-guest').addEventListener('click', () => void copy(shown?.guestUrl))
  id('copy-private').addEventListener('click', () => void copy(shown?.entry?.links.organizerUrl, true))

  return {
    identity, meetNow, organizer, organizerFor: saved.organizerFor,
    copyGuest: links => copy(links?.guestUrl, false, null),
    guest: links => { if (links?.guestUrl) present(links.guestUrl) },
    reset() {
      pending = null
      id('entry-actions').inert = false
      next = defaults()
    },
  }
}
