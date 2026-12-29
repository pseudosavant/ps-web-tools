// Keep the same thin strokes in both themes and in the portable build.
const paths = {
  open: 'M3 19V5h7l2 3h8v3M3 19l3-8h16l-3 8Z',
  settings: 'M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M17 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  transcript: 'M14 3H5v18h14V8l-5-5v5h5M9 12h6m-6 4h6',
  notes: 'M11 4H4v16h15v-7M8 11h3m-3 5h7M17 2c0 3-2 5-5 5 3 0 5 2 5 5 0-3 2-5 5-5-3 0-5-2-5-5Z',
  mix: 'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',
  zip: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  copy: 'M9 9h12v12H9zM5 15H3V3h12v2',
  edit: 'M4 16 17 3l4 4L8 20l-5 1 1-5ZM14 6l4 4',
  refresh: 'M20 10a8 8 0 1 0-1 7M20 4v6h-6',
  pause: 'M8 5v14M16 5v14',
  stop: 'M5 5h14v14H5z',
  check: 'm4 12 5 5L20 6',
  key: 'M13 14a6 6 0 1 0-3-3l-7 7v3h4v-3h3v-1zM16 8h.1',
  estimate: 'M4 18a9 9 0 1 1 16 0ZM12 14l4-5',
  record: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
}

export function actionIcon(button, name, label) {
  const current = button.querySelector('.action-icon')
  if (current?.dataset.icon === name && (label === undefined || label === button.textContent)) return
  if (label !== undefined) button.textContent = label
  else current?.remove()
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', 'action-icon')
  svg.setAttribute('aria-hidden', 'true')
  svg.dataset.icon = name
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  button.prepend(svg)
}

export function setupRecordingIcons() {
  const icons = {
    'record-import': 'open', 'record-ai': 'settings', 'record-start': 'record',
    'record-browse': 'mix', 'record-resume': 'record', 'ai-forget': 'trash',
    'summary-copy': 'copy', 'summary-pause': 'pause', 'summary-download': 'download',
    'transcript-srt': 'download', 'transcript-review': 'transcript', 'transcript-edit': 'edit',
    'transcript-copy': 'copy', 'meeting-archive': 'zip', 'edit-line-save': 'check', estimate: 'estimate',
  }
  for (const [id, name] of Object.entries(icons)) actionIcon(document.getElementById(id), name)
}
