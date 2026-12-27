import { entryUrl } from './resources.js'
import { guestInviteUrl, readInvite } from './invite.js'
import { locale, t } from './i18n.js'

const minute = 60_000
const filename = 'room-to-meet.ics'
const fileType = 'text/calendar'
const invalidTime = 'Choose a valid local date, time and duration.'
const shareError = 'Could not share the file. Try downloading it instead.'
const encoder = new TextEncoder()

export function normalizeSchedule(value) {
  const { start, minutes } = value ?? {}
  if (!Number.isSafeInteger(start) || start < 0 || start % minute ||
      !Number.isInteger(minutes) || minutes < 1 || minutes > 1440 ||
      start + minutes * minute >= Date.UTC(10000, 0, 1)) return null
  return { start, minutes }
}

export function defaultSchedule(now = Date.now()) {
  // Advance the instant so rounding during a repeated hour never suggests a past time.
  const untilNext = 30 - new Date(now).getMinutes() % 30
  return { start: (Math.floor(now / minute) + untilNext) * minute, minutes: 30 }
}

function localMinute(timestamp) {
  const date = new Date(timestamp)
  return new Date(timestamp - date.getTimezoneOffset() * minute).toISOString().slice(0, 16)
}

export function localSchedule(date, time, minutes, previous) {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d$/.test(time)) return null
  const local = date + 'T' + time
  // Keep the original instant when reopening a time during a repeated autumn hour.
  const start = normalizeSchedule(previous) && localMinute(previous.start) === local
    ? previous.start : new Date(local).getTime()
  const schedule = normalizeSchedule({ start, minutes })
  // Reject a nonexistent local time instead of silently rolling forward across a DST gap.
  return schedule && localMinute(start) === local ? schedule : null
}

function calendarGuest(link, pageUrl) {
  const invite = typeof link === 'string' && readInvite(link)
  const base = entryUrl(pageUrl)
  if (!invite || invite.isOrganizer || !['http:', 'https:'].includes(base.protocol) ||
      guestInviteUrl(invite, base) !== link) throw new Error('A guest invite is required.')
  return invite
}

function utc(timestamp) {
  return new Date(timestamp).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function compactUtc(timestamp) {
  return utc(timestamp).replaceAll(/[-:]/g, '')
}

function escapeText(value) {
  return value.replaceAll(/[\\,;]/g, '\\$&').replaceAll(/\r\n?|\n/g, '\\n')
}

// RFC 5545 allows 75 UTF-8 octets on each line, including a continuation space.
function fold(line) {
  let result = ''
  let size = 0
  for (const character of line) {
    const bytes = encoder.encode(character).length
    if (size + bytes > 75) {
      result += '\r\n '
      size = 1
    }
    result += character
    size += bytes
  }
  return result
}

function eventDetails(guestUrl, schedule, pageUrl) {
  const invite = calendarGuest(guestUrl, pageUrl)
  if (!normalizeSchedule(schedule)) throw new RangeError('Invalid calendar schedule.')
  const { start, minutes } = schedule
  const title = invite.title === 'Meeting' ? 'Room to Meet' : invite.title
  return { title, roomId: invite.roomId, start, end: start + minutes * minute }
}

export function calendarText(guestUrl, schedule, pageUrl = location.href) {
  const { title, roomId, start, end } = eventDetails(guestUrl, schedule, pageUrl)
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Room to Meet//Calendar//EN',
    'BEGIN:VEVENT', 'UID:' + roomId + '-' + start + '@room-to-meet.invalid',
    'DTSTAMP:' + compactUtc(Date.now()), 'DTSTART:' + compactUtc(start), 'DTEND:' + compactUtc(end),
    'SUMMARY:' + escapeText(title), 'DESCRIPTION:' + escapeText(guestUrl), 'URL:' + guestUrl,
    'END:VEVENT', 'END:VCALENDAR', ''
  ].map(fold).join('\r\n')
}

const providers = {
  google: 'https://calendar.google.com/calendar/r/eventedit',
  outlook: 'https://outlook.live.com/calendar/0/deeplink/compose',
  microsoft: 'https://outlook.office.com/calendar/deeplink/compose',
}

export function calendarUrl(provider, guestUrl, schedule, pageUrl = location.href) {
  if (!Object.hasOwn(providers, provider)) throw new Error('Unknown calendar provider.')
  const { title, start, end } = eventDetails(guestUrl, schedule, pageUrl)
  const fields = provider === 'google'
    ? { action: 'TEMPLATE', text: title, dates: compactUtc(start) + '/' + compactUtc(end), details: guestUrl }
    : { path: '/calendar/action/compose', rru: 'addevent', subject: title, startdt: utc(start), enddt: utc(end), body: guestUrl }
  return providers[provider] + '?' + new URLSearchParams(fields).toString().replaceAll('+', '%20')
}

function download(file) {
  const anchor = document.createElement('a')
  anchor.href = URL.createObjectURL(file)
  anchor.download = filename
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  setTimeout(() => URL.revokeObjectURL(anchor.href), 60_000)
}

function canShareFile() {
  try {
    return Boolean(navigator.share && navigator.canShare?.({ files: [new File(['ics'], filename, { type: fileType })] }))
  } catch { return false }
}

function when({ start, minutes }) {
  const options = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }
  const formatter = new Intl.DateTimeFormat(locale(), options)
  const end = start + minutes * minute
  // A range formatter can collapse an hour-long event when the clocks repeat.
  if (formatter.formatRange && new Date(start).getTimezoneOffset() === new Date(end).getTimezoneOffset()) {
    return formatter.formatRange(start, end)
  }
  return [formatter.format(start), formatter.format(end)].join(' – ')
}

function scheduleFields(container, optional = false) {
  const labels = new Map()
  function element(tag, className, message) {
    const node = document.createElement(tag)
    node.className = className
    if (message) labels.set(node, message)
    return node
  }
  const details = element('details', 'meeting-calendar')
  const summary = element('summary', '', 'Add to calendar')
  const body = element('div', 'calendar-body')
  const fields = element('div', 'calendar-fields')
  function field(name, type, label) {
    const wrapper = element('label', 'field')
    const input = element('input', 'calendar-' + name)
    input.type = type
    input.required = !optional
    wrapper.append(element('span', '', label), input)
    fields.append(wrapper)
    return input
  }
  const date = field('date', 'date', 'Date')
  const time = field('time', 'time', 'Start time')
  const minutes = field('minutes', 'number', 'Minutes')
  minutes.inputMode = 'numeric'
  minutes.min = '1'
  minutes.max = '1440'
  const preview = element('p', 'calendar-preview')
  preview.setAttribute('role', 'status')
  body.append(fields, preview, element('p', 'hint', 'Calendar only. The link works at other times too.'))
  details.append(summary, body)
  container.replaceChildren(details)
  let previous = null

  function read() {
    if (container.hidden) return null
    if (optional && !date.value && !time.value && !minutes.value &&
        ![date, time, minutes].some(input => input.validity.badInput)) return null
    return localSchedule(date.value, time.value, minutes.valueAsNumber, previous) ?? undefined
  }
  function update() {
    const schedule = read()
    if (optional) {
      summary.textContent = schedule
        ? t('Scheduled for {time}', { time: new Intl.DateTimeFormat(locale(), { dateStyle: 'medium', timeStyle: 'short' }).format(schedule.start) })
        : t('Add to calendar')
    }
    preview.hidden = schedule === null
    preview.textContent = schedule ? when(schedule) : schedule === null ? '' : t(invalidTime)
    preview.classList.toggle('calendar-error', schedule === undefined)
  }
  function translate() {
    for (const [node, message] of labels) node.textContent = t(message)
    if (!container.hidden) update()
  }
  function clear() {
    previous = null
    container.hidden = true
    details.open = false
    for (const input of [date, time, minutes]) input.disabled = true
    date.value = time.value = minutes.value = preview.textContent = summary.textContent = ''
  }
  function show(schedule) {
    clear()
    previous = normalizeSchedule(schedule)
    if (previous) {
      const [day, clock] = localMinute(previous.start).split('T')
      date.value = day
      time.value = clock
      minutes.value = previous.minutes
    }
    for (const input of [date, time, minutes]) input.disabled = false
    container.hidden = false
    translate()
  }
  details.addEventListener('toggle', () => {
    // These fields open near the bottom of an already scrollable dialog.
    if (details.open) details.scrollIntoView({ block: 'nearest' })
  })
  fields.addEventListener('invalid', () => { details.open = true }, true)
  fields.addEventListener('input', update)
  window.addEventListener('meeting-languagechange', translate)
  clear()
  return { element, details, fields, body, show, read, clear }
}

export function createScheduleEditor(container) {
  const controls = scheduleFields(container, true)
  const { element, details, fields, body, show, clear } = controls
  const reset = element('button', 'button button-secondary calendar-reset', 'Clear')
  reset.type = 'button'
  reset.addEventListener('click', () => {
    show(null)
    details.querySelector('summary').focus()
  })
  body.append(reset)
  function read() {
    const schedule = controls.read()
    if (schedule === undefined) {
      details.open = true
      const inputs = [...fields.querySelectorAll('input')]
      const invalid = inputs.find(input => !input.value || !input.validity.valid) ?? inputs[1]
      invalid.focus()
    }
    return schedule
  }
  return { show, read, clear }
}

export function createCalendarPanel(container) {
  const controls = scheduleFields(container)
  const { element, fields, body, read } = controls
  const buttons = []
  function button(action, message, primary = false) {
    const control = element('button', 'button ' + (primary ? 'button-primary' : 'button-secondary'), message)
    control.type = 'button'
    control.dataset.calendar = action
    buttons.push(control)
    return control
  }
  const files = element('div', 'calendar-actions')
  const share = button('share', 'Share .ics')
  share.hidden = !canShareFile()
  files.append(button('download', 'Download .ics', true), share)
  const web = element('div', 'calendar-actions')
  web.append(button('google', 'Google Calendar'), button('outlook', 'Outlook.com'), button('microsoft', 'Microsoft 365'))
  const disclosure = element('p', 'hint calendar-disclosure', 'Opening a web calendar sends the guest link and event details to that provider.')
  disclosure.id = 'calendar-disclosure'
  for (const control of web.children) control.setAttribute('aria-describedby', disclosure.id)
  const feedback = element('p', 'calendar-error')
  feedback.setAttribute('role', 'status')
  body.append(files, feedback, element('p', 'hint', 'Open the file in Apple Calendar or another calendar app.'),
    disclosure, web)
  let current = null
  function remember(schedule) {
    if (current.saved && current.schedule.start === schedule.start && current.schedule.minutes === schedule.minutes) return
    current.saved = true
    current.schedule = schedule
    current.onChange?.({ ...schedule })
  }
  fields.addEventListener('input', () => {
    feedback.textContent = ''
    const valid = Boolean(read())
    for (const control of buttons) control.disabled = !valid
  })
  fields.addEventListener('change', () => {
    const schedule = read()
    if (current && schedule) remember(schedule)
  })
  body.addEventListener('click', async event => {
    const action = event.target.closest('button[data-calendar]')?.dataset.calendar
    if (!current || !action) return
    const schedule = read()
    if (!schedule) return
    const entry = current
    feedback.textContent = ''
    remember(schedule)
    if (current !== entry) return
    if (Object.hasOwn(providers, action)) {
      // A link in the DOM could be prefetched. Only construct it on an explicit choice.
      window.open(calendarUrl(action, entry.guestUrl, schedule), '_blank', 'noopener,noreferrer')
      return
    }
    const contents = calendarText(entry.guestUrl, schedule)
    if (action === 'download') download(new Blob([contents], { type: fileType + ';charset=utf-8' }))
    if (action === 'share') {
      try {
        await navigator.share({ files: [new File([contents], filename, { type: fileType })] })
      } catch (error) {
        if (current === entry && error?.name !== 'AbortError') feedback.textContent = t(shareError)
      }
    }
  })
  window.addEventListener('meeting-languagechange', () => {
    if (feedback.textContent) feedback.textContent = t(shareError)
  })

  function clear() {
    current = null
    feedback.textContent = ''
    controls.clear()
  }
  function show(guestUrl, schedule, onChange) {
    clear()
    try { calendarGuest(guestUrl, location.href) } catch { return }
    const saved = normalizeSchedule(schedule)
    const selection = saved ?? defaultSchedule()
    current = { guestUrl, schedule: selection, onChange, saved: Boolean(saved) }
    controls.show(selection)
    for (const control of buttons) control.disabled = false
  }
  return { show, clear }
}
