import { locale, t } from './i18n.js'

const percentages = new Map()
const interrupted = new Set(['failed', 'closed', 'disconnected'])
const grades = { good: 'Good connection', fair: 'Fair connection', poor: 'Poor connection' }

function percent(value) {
  const language = locale()
  if (!percentages.has(language)) {
    percentages.set(language, new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }))
  }
  return percentages.get(language).format(value / 100)
}

// A local estimate of this particular path. Never turn missing counters into
// zero loss or continue showing a good rating after several missed polls.
function recent(stats, now) {
  const connected = stats?.state === 'connected' ||
    (!stats?.state && ['connected', 'completed'].includes(stats?.iceState))
  return connected && !interrupted.has(stats.iceState) && Number.isFinite(stats.sampledAt) &&
    now >= stats.sampledAt && now - stats.sampledAt <= 6000
}

export function connectionSummary(person, stats, now = Date.now()) {
  if (interrupted.has(stats?.state) || interrupted.has(stats?.iceState)) {
    return { detail: t('Connection issue') }
  }
  if (person.connected === false) return { detail: t('Reconnecting') }
  if (!recent(stats, now)) {
    return { detail: t('Checking connection') }
  }
  const parts = []
  if (stats.route === 'direct') parts.push(t('Direct connection'))
  if (stats.route === 'relay') parts.push(t('Relayed connection'))
  const rtt = Number.isFinite(stats.rttMs) && stats.rttMs >= 0 ? Math.round(stats.rttMs) : null
  const loss = Number.isFinite(stats.incomingLossPct) && stats.incomingLossPct >= 0 && stats.incomingLossPct <= 100
    ? Math.round(stats.incomingLossPct * 10) / 10 : null
  if (rtt !== null) parts.push(t('{ms} ms round trip', { ms: rtt }))
  if (loss !== null) parts.push(t('{loss} incoming packet loss', { loss: percent(loss) }))
  const detail = parts.join(' · ') || t('Checking connection')
  if (rtt === null && loss === null) return { detail }
  const grade = rtt >= 400 || loss >= 5 ? 'poor' : rtt >= 200 || loss >= 2 ? 'fair' : 'good'
  return { detail, grade, label: t(grades[grade]) }
}

function appendCamera(item, stats, sending) {
  const row = document.createElement('div')
  row.className = 'camera-health'
  const heading = document.createElement('strong')
  heading.textContent = sending ? t('Camera sent') : t('Camera received')
  const modes = [stats.codec]
  if (stats.efficient != null) modes.push(stats.efficient ? t('Power efficient') : t('Standard power'))
  const label = document.createElement('span')
  label.textContent = modes.filter(Boolean).join(' · ')
  row.append(heading, label)
  const values = []
  if (stats.width && stats.height) values.push(`${stats.width}×${stats.height}`)
  if (stats.fps !== null) values.push(t('{value} fps', { value: stats.fps }))
  if (stats.kbps !== null) values.push(t('{value} kbps', { value: stats.kbps }))
  if (stats.target !== null) values.push(t('Target {value} kbps', { value: stats.target }))
  if (stats.ms !== null) values.push(t('{value} ms/frame', { value: stats.ms }))
  const detail = document.createElement('div')
  detail.textContent = values.join(' · ')
  row.append(detail)
  if (sending && stats.ceiling) {
    const line = document.createElement('div')
    const limits = []
    if (stats.source > 0) limits.push(t('Source {height}p', { height: String(stats.source) }))
    limits.push(t('Limit {height}p', { height: String(stats.ceiling) }))
    if (stats.thumbnail) limits.push(t('Thumbnail'))
    if (stats.limitation === 'cpu') limits.push(t('CPU limited'))
    if (stats.limitation === 'bandwidth') limits.push(t('Bandwidth limited'))
    line.textContent = limits.join(' · ')
    row.append(line)
  }
  if (stats.rates.length > 1) {
    const chart = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    chart.setAttribute('viewBox', '0 0 240 24')
    chart.setAttribute('preserveAspectRatio', 'none')
    const peak = Math.max(1, ...stats.rates)
    const label = t('Recent bitrate, peak {value} kbps', { value: peak })
    chart.setAttribute('role', 'img')
    chart.setAttribute('aria-label', label)
    const title = document.createElementNS(chart.namespaceURI, 'title')
    title.textContent = label
    const path = document.createElementNS(chart.namespaceURI, 'path')
    path.setAttribute('d', stats.rates.map((v, i) =>
      `M${243 - 6 * (stats.rates.length - i)} 24v-${Math.round(v * 23 / peak)}`).join(' '))
    chart.append(title, path)
    row.append(chart)
  }
  item.append(row)
}

export function renderPeerConnections(list, state, connections, failures) {
  const rows = []
  const remaining = new Map(failures)
  for (const person of state?.participants ?? []) {
    if (person.peerId === state.selfPeerId) continue
    const failure = remaining.get(person.peerId)
    if (failure) {
      rows.push({ detail: t(failure.message, failure.values) })
      remaining.delete(person.peerId)
    } else {
      const stats = connections.get(person.peerId)
      const now = Date.now()
      const summary = connectionSummary(person, stats, now)
      const camera = person.connected !== false && recent(stats, now)
      rows.push({ name: person.name, ...summary, sending: camera && stats.sending, receiving: camera && stats.receiving })
    }
  }
  for (const failure of remaining.values()) rows.push({ detail: t(failure.message, failure.values) })
  if (!rows.length) rows.push({ detail: t('Peer connections will appear when someone joins.') })
  const snapshot = JSON.stringify(rows)
  if (list.dataset.snapshot === snapshot) return
  list.dataset.snapshot = snapshot
  list.replaceChildren(...rows.map(({ name, detail, grade, label, sending, receiving }) => {
    const item = document.createElement('li')
    if (name) {
      const header = document.createElement('div')
      header.className = 'connection-header'
      const participant = document.createElement('bdi')
      participant.textContent = name
      header.append(participant)
      if (grade) {
        const status = document.createElement('span')
        status.dataset.grade = grade
        status.textContent = label
        header.append(status)
      }
      item.append(header)
    }
    item.append(detail)
    if (sending) appendCamera(item, sending, true)
    if (receiving) appendCamera(item, receiving, false)
    return item
  }))
}

// Browser connectivity is only a hint. Do not probe a server, restart media,
// or infer that a peer has left from an offline event.
export function watchNetwork(group, target = window) {
  const notice = group.ownerDocument.createElement('div')
  notice.className = 'notice'
  let offline = false
  let timer
  function translate() {
    notice.textContent = offline
      ? t('Your browser is offline. Existing calls may still work.')
      : t('Your browser is back online.')
  }
  function update() {
    const next = target.navigator.onLine === false
    if (offline === next) return
    offline = next
    clearTimeout(timer)
    notice.dataset.network = offline ? 'offline' : 'online'
    translate()
    if (!notice.parentNode) group.append(notice)
    if (!offline) timer = setTimeout(() => notice.remove(), 5000)
  }
  target.addEventListener('offline', update)
  target.addEventListener('online', update)
  target.addEventListener('meeting-languagechange', translate)
  update()
  return () => {
    target.removeEventListener('offline', update)
    target.removeEventListener('online', update)
    target.removeEventListener('meeting-languagechange', translate)
    clearTimeout(timer)
    notice.remove()
  }
}
