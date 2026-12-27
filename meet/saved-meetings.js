import { entryUrl } from './resources.js'
import { importOrganizerKeys, inviteLinks, readInvite, toToken } from './invite.js'
import { normalizeSchedule } from './calendar.js'
import { locale, t } from './i18n.js'

const databaseName = 'ps-web-tools-meeting-saved'
const storeName = 'rooms'
export const savePreference = 'ps-web-tools-meeting-save-meetings'
const capacity = 100
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
let generation = 0

// Each record has its own non-extractable browser key. This avoids keeping raw
// invite secrets in storage. Anyone who can run code on this origin or use
// this profile can still open the meetings. Never expose keys to a share UI.
async function idFor(invite) {
  return toToken(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(invite.roomId))))
}

function checkInvite(url) {
  const invite = readInvite(url)
  if (!invite || (invite.mode === 'controlled' && !invite.isOrganizer)) {
    throw new Error('A start link is required.')
  }
  return invite
}

function parameters(id, iv) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode('meeting-v1/' + id) }
}

export async function sealMeeting(links, schedule, page, saved = Date.now()) {
  const url = links.organizerUrl || links.guestUrl
  const invite = checkInvite(url)
  const pair = inviteLinks(invite, page)
  if (links.organizerUrl !== pair.organizerUrl || links.guestUrl !== pair.guestUrl) {
    throw new Error('Mismatched links.')
  }
  await importOrganizerKeys(invite)
  const id = await idFor(invite)
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  return encryptMeeting({ id, key }, url, schedule, saved)
}

async function encryptMeeting({ id, key }, url, schedule, saved) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = { saved, fragment: new URL(url).hash, schedule: normalizeSchedule(schedule) }
  const ciphertext = await crypto.subtle.encrypt(parameters(id, iv), key, encoder.encode(JSON.stringify(data)))
  return { id, key, iv, ciphertext }
}

export async function openMeeting({ id, key, iv, ciphertext }, page) {
  if (typeof id !== 'string' || id.length !== 43 || key?.extractable !== false ||
      !(iv instanceof Uint8Array) || iv.length !== 12 || !(ciphertext instanceof ArrayBuffer) || ciphertext.byteLength > 2048) {
    throw new Error('Invalid record.')
  }
  const bytes = await crypto.subtle.decrypt(parameters(id, iv), key, ciphertext)
  const { saved, fragment, schedule } = JSON.parse(decoder.decode(bytes))
  if (!Number.isSafeInteger(saved) || !Number.isFinite(new Date(saved).getTime()) ||
      typeof fragment !== 'string' || !fragment.startsWith('#meeting=')) throw new Error('Invalid record.')
  const invite = checkInvite(new URL(fragment, page))
  if (id !== await idFor(invite)) throw new Error('Invalid record.')
  await importOrganizerKeys(invite)
  return { id, links: inviteLinks(invite, page), invite, saved, schedule: normalizeSchedule(schedule) }
}

// A calendar contains only a guest link. A room ID alone cannot establish
// that its embedded secret, policy and public key match a saved meeting.
export async function openFromGuestLink(row, guestUrl, page) {
  if (!row) return null
  const { invite, links } = await openMeeting(row, page)
  return invite.isOrganizer && guestUrl === links.guestUrl ? links : null
}

// Close on transaction completion so deletion and other tabs never wait on
// an idle connection. Keep crypto out of IndexedDB transactions for WebKit.
function transaction(mode, run) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    let db, tx, result, done = false
    function finish(error) {
      if (done) return
      done = true
      clearTimeout(timer)
      db?.close()
      if (error) reject(error)
      else resolve(result)
    }
    const timer = setTimeout(() => {
      try { tx?.abort() } catch { /* Already finished. */ }
      finish(new Error('Storage timeout.'))
    }, 3000)
    request.onerror = request.onblocked = () => finish(new Error('Storage unavailable.'))
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: 'id' })
    request.onsuccess = () => {
      db = request.result
      if (done) return db.close()
      try {
        tx = db.transaction(storeName, mode)
        tx.onabort = () => finish(tx.error || new Error('Transaction aborted.'))
        tx.oncomplete = () => finish()
        run(tx.objectStore(storeName), value => { result = value })
      } catch (error) { finish(error) }
    }
  })
}

function read(operation) {
  return transaction('readonly', (store, complete) => {
    const result = operation(store)
    result.onsuccess = () => complete(result.result)
  })
}

// Count and save in a single transaction. Never silently evict a start link.
// A late calendar callback cannot recreate a forgotten room.
function commit(row, update, allowed) {
  return transaction('readwrite', (store, complete) => {
    const found = store.getKey(row.id)
    const count = store.count()
    count.onsuccess = () => {
      if (!allowed() || (update && !found.result)) return complete(false)
      if (!found.result && count.result >= capacity) return complete('full')
      store.put(row)
      complete(true)
    }
  })
}

export function clearSavedMeetings() {
  generation++
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(databaseName)
    const timer = setTimeout(() => reject(new Error('Storage timeout.')), 3000)
    request.onsuccess = () => {
      clearTimeout(timer)
      globalThis.window?.dispatchEvent(new Event('meeting-library-cleared'))
      resolve()
    }
    request.onerror = request.onblocked = () => {
      clearTimeout(timer)
      reject(new Error('Storage unavailable.'))
    }
  })
}

export function sortMeetings(rows, now = Date.now()) {
  const upcoming = ({ schedule }) => schedule && schedule.start + schedule.minutes * 60_000 > now
    ? schedule.start : Infinity
  return rows.sort((a, b) => upcoming(a) - upcoming(b) || b.saved - a.saved)
}

function element(tag, className, label) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (label) node.textContent = label
  return node
}

function button(label, action, style = 'secondary') {
  const control = element('button', 'button button-' + style, t(label))
  control.type = 'button'
  control.addEventListener('click', action)
  return control
}

export function setupSavedMeetings({ showDialogue, notify, onStart, onInvite, onEdit, onForget }) {
  const page = entryUrl(location.href)
  const opener = document.getElementById('saved-button')
  const dialog = document.getElementById('saved-dialog')
  const content = document.getElementById('saved-content')
  const toggles = document.querySelectorAll('#save-meetings, [data-save-meetings]')
  const messages = document.querySelectorAll('[data-save-status]')
  const known = new Map()
  const updates = new WeakMap()
  const unavailable = 'Saved meetings are unavailable in this browser.'
  const couldNotUpdate = 'Could not update saved meetings.'
  const savingOff = 'Saving is off. Existing meetings stay here until you forget them.'
  let channel, count = 0, revision = 0, status = '', enabled = false, pending = Promise.resolve()

  function controls() {
    const suffix = count ? ' (' + new Intl.NumberFormat(locale()).format(count) + ')' : ''
    opener.textContent = t('Saved meetings') + suffix
    opener.hidden = count === 0
    for (const toggle of toggles) {
      toggle.checked = enabled
      toggle.disabled = status === unavailable
    }
    for (const node of messages) {
      node.textContent = t(status)
      node.hidden = !status
    }
  }

  function report(message, error = false) {
    status = message
    controls()
    if (!error) return
    const modal = document.activeElement?.closest('dialog[open]') || document.querySelector('dialog[open]')
    if (Array.from(messages).some(node => (!modal || modal.contains(node)) && node.getClientRects().length)) return
    // Notifications outside the top-layer dialog are obscured and inert.
    const notice = notify(message)
    if (modal && notice instanceof Element) {
      notice.setAttribute('role', 'alert')
      modal.querySelector('.dialog-header')?.after(notice)
    }
  }

  function preference() {
    try {
      enabled = localStorage.getItem(savePreference) !== 'off'
      report(!enabled && count ? savingOff : '')
    } catch {
      enabled = false
      report(unavailable)
    }
  }

  for (const toggle of toggles) {
    toggle.addEventListener('change', () => {
      enabled = toggle.checked
      if (!enabled) generation++
      try {
        localStorage.setItem(savePreference, enabled ? 'on' : 'off')
        preference()
      } catch {
        enabled = false
        report(couldNotUpdate, true)
      }
    })
  }

  function forgotten(id) {
    const roomId = known.get(id)
    known.delete(id)
    if (roomId) onForget?.(roomId)
  }

  function syncCount(ids) {
    count = ids.length
    const saved = new Set(ids)
    for (const id of known.keys()) if (!saved.has(id)) forgotten(id)
    if (!enabled && status !== unavailable) {
      status = count ? savingOff : ''
    }
    controls()
  }

  function closeAndRun(callback, row) {
    dialog.close()
    callback(row.links, row.schedule)
  }

  function renderList(rows, damaged) {
    const list = element('ul', 'saved-list')
    const date = new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' })
    for (const row of rows) {
      const { invite, schedule, saved } = row
      const item = element('li', 'saved-row')
      const title = element('h3', '', invite.title === 'Meeting' ? t('Meeting') : invite.title)
      title.dir = 'auto'
      const time = t(schedule ? 'Scheduled for {time}' : 'Saved {time}', { time: date.format(schedule?.start ?? saved) })
      const description = element('p', 'hint', time + ' · ' + t(invite.mode === 'open' ? 'Open room' : 'Organizer-controlled'))
      const actions = element('div', 'saved-actions')
      actions.setAttribute('role', 'group')
      actions.setAttribute('aria-label', title.textContent)
      const forget = button('Forget', event => confirm(row, event.currentTarget), 'quiet')
      actions.append(
        button('Start meeting', () => closeAndRun(onStart, row), 'primary'),
        button('Invite', () => closeAndRun(onInvite, row)),
        button('Edit', () => closeAndRun(onEdit, row)),
        forget,
      )
      item.append(title, description, actions)
      list.append(item)
    }
    content.replaceChildren()
    if (damaged) content.append(element('p', 'hint', t('Some saved meetings could not be opened.')))
    if (!count) {
      const empty = element('p', 'hint', t('No meetings saved on this device.'))
      empty.setAttribute('role', 'status')
      content.append(empty)
      return
    }
    content.append(list, button('Forget all', event => confirm(null, event.currentTarget), 'quiet'))
  }

  function confirm(row, source) {
    const previous = [...content.childNodes]
    const actions = element('div', 'saved-actions')
    actions.setAttribute('role', 'group')
    actions.setAttribute('aria-labelledby', 'forget-title')
    actions.setAttribute('aria-describedby', 'forget-description')
    const cancel = button('Cancel', () => {
      content.replaceChildren(...previous)
      source.focus()
    })
    const remove = button(row ? 'Forget' : 'Forget all', async () => {
      cancel.disabled = remove.disabled = true
      try {
        if (row) {
          await transaction('readwrite', store => store.delete(row.id))
          forgotten(row.id)
          channel?.postMessage('refresh')
          await refresh(true)
        } else {
          await clearSavedMeetings()
        }
      } catch {
        cancel.disabled = remove.disabled = false
        content.querySelector('[role="alert"]')?.remove()
        const error = element('p', 'hint', t(couldNotUpdate))
        error.setAttribute('role', 'alert')
        content.prepend(error)
      }
    }, 'danger')
    actions.append(cancel, remove)
    const title = element('h3', '', t(row ? 'Forget this meeting?' : 'Forget all saved meetings?'))
    title.id = 'forget-title'
    const description = element('p', 'hint', t('This removes saved links from this device. Invitations still work.'))
    description.id = 'forget-description'
    content.replaceChildren(title)
    if (row) {
      const name = element('bdi', '', row.invite.title === 'Meeting' ? t('Meeting') : row.invite.title)
      name.id = 'forget-name'
      actions.setAttribute('aria-labelledby', 'forget-title forget-name')
      content.append(name)
    }
    content.append(description, actions)
    cancel.focus()
  }

  async function refresh(focus = false) {
    const token = ++revision
    try {
      const open = dialog.open
      const items = await read(store => open ? store.getAll(undefined, capacity) : store.getAllKeys(undefined, capacity))
      if (token !== revision) return
      syncCount(open ? items.map(row => row.id) : items)
      if (!open || !dialog.open) return
      const results = await Promise.allSettled(items.map(row => openMeeting(row, page)))
      if (token !== revision || !dialog.open) return
      const rows = results.filter(result => result.status === 'fulfilled').map(result => result.value)
      for (const row of rows) known.set(row.id, row.invite.roomId)
      renderList(sortMeetings(rows), rows.length !== items.length)
      if (focus) (content.querySelector('button') || dialog.querySelector('[data-close]'))?.focus()
    } catch {
      if (token !== revision) return
      enabled = false
      report(unavailable)
      if (dialog.open) content.replaceChildren(element('p', 'hint', t(unavailable)))
    }
  }

  async function matchingRow(links, id) {
    const row = await read(store => store.get(id))
    if (!row) return null
    const saved = await openMeeting(row, page)
    if (saved.links.guestUrl !== links.guestUrl || saved.links.organizerUrl !== links.organizerUrl) return null
    return { id, key: row.key, saved: saved.saved, schedule: saved.schedule }
  }

  async function find(links) {
    try {
      await pending
      const token = generation
      const invite = checkInvite(links.organizerUrl || links.guestUrl)
      const id = await idFor(invite)
      const row = await matchingRow(links, id)
      if (!row || token !== generation) return null
      known.set(id, invite.roomId)
      return { schedule: row.schedule }
    } catch { return null }
  }

  function allowed(token) {
    return enabled && generation === token && localStorage.getItem(savePreference) !== 'off'
  }

  async function organizerFor(guestUrl) {
    const token = generation
    try {
      if (!allowed(token) || typeof guestUrl !== 'string') return null
      const invite = readInvite(guestUrl)
      if (invite?.mode !== 'controlled' || invite.isOrganizer || inviteLinks(invite, page).guestUrl !== guestUrl) return null
      await pending
      const id = await idFor(invite)
      const row = await read(store => store.get(id))
      const links = await openFromGuestLink(row, guestUrl, page)
      if (!links || !await read(store => store.getKey(id)) || !allowed(token)) return null
      known.set(id, invite.roomId)
      return links
    } catch { return null }
  }

  function write(links, schedule, update, editExisting = false) {
    // Opt-out stops new saves. An explicit edit to a previously saved
    // schedule can only replace that exact, still-present record.
    const editing = update && editExisting === true
    if (!enabled && (!editing || status === unavailable)) {
      if (status === unavailable) report(unavailable, true)
      return Promise.resolve(false)
    }
    const token = generation
    const permitted = () => editing ? generation === token && status !== unavailable : allowed(token)
    // Date, time and duration controls can fire changes back-to-back. Merge
    // edits until encryption begins, then serialize any subsequent changes.
    const queued = update && updates.get(links)
    if (queued?.token === token) {
      queued.schedule = schedule
      return queued.promise
    }
    const job = { token, schedule }
    if (update) updates.set(links, job)
    pending = pending.then(async () => {
      try {
        if (!permitted()) return false
        const url = links.organizerUrl || links.guestUrl
        const invite = checkInvite(url)
        const id = await idFor(invite)
        let row
        if (update) {
          const previous = await matchingRow(links, id)
          if (!previous) return false
          if (updates.get(links) === job) updates.delete(links)
          row = await encryptMeeting(previous, url, job.schedule, previous.saved)
        } else {
          row = await sealMeeting(links, schedule, page)
        }
        const result = await commit(row, update, permitted)
        if (result === 'full') {
          report('Your list is full. Forget a meeting to save another.', true)
          return false
        }
        if (!result || !permitted()) return false
        known.set(id, invite.roomId)
        report(!enabled && count ? savingOff : '')
        channel?.postMessage('refresh')
        if (!update || dialog.open) await refresh()
        return true
      } catch {
        report(update ? couldNotUpdate : 'Could not save this meeting. Keep a copy of your start link.', true)
        return false
      } finally {
        if (update && updates.get(links) === job) updates.delete(links)
      }
    })
    job.promise = pending
    return pending
  }

  function cleared() {
    generation++
    revision++
    status = ''
    known.clear()
    onForget?.(null)
    syncCount([])
    if (dialog.open) {
      renderList([], false)
      dialog.querySelector('[data-close]')?.focus()
    }
  }

  function listen() {
    try {
      channel = new BroadcastChannel(databaseName)
      channel.onmessage = event => event.data === 'clear' ? cleared() : void refresh()
    } catch { /* Refresh again when the page regains focus. */ }
  }
  opener.addEventListener('click', async () => {
    showDialogue('saved-dialog')
    content.replaceChildren(element('p', 'hint', t('Loading saved meetings…')))
    await pending
    if (dialog.open) void refresh()
  })
  dialog.addEventListener('close', () => {
    if (dialog.open) return
    revision++
    content.replaceChildren()
  })
  window.addEventListener('meeting-library-cleared', () => {
    cleared()
    channel?.postMessage('clear')
  })
  window.addEventListener('storage', event => {
    if (event.key === savePreference || event.key === null) preference()
  })
  window.addEventListener('meeting-languagechange', () => {
    controls()
    if (dialog.open) void refresh()
  })
  window.addEventListener('focus', () => { if (!channel) void refresh() })
  window.addEventListener('pagehide', () => {
    channel?.close()
    channel = null
  })
  window.addEventListener('pageshow', event => {
    if (event.persisted) {
      listen()
      preference()
      void refresh()
    }
  })
  preference()
  listen()
  void refresh()
  return {
    get enabled() { return enabled },
    find,
    organizerFor,
    flush: () => pending,
    remember: (links, schedule) => write(links, schedule, false),
    updateSchedule: (links, schedule, editExisting) => write(links, schedule, true, editExisting),
  }
}
