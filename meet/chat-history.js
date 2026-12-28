import { t } from './i18n.js'

const id = name => document.getElementById(name)

// Save the original plain text and Markdown. Never interpret it as HTML.
// Indent continuation lines so a quote cannot look like a new author.
export function chatText(messages) {
  return messages.map(({ name, date, message }) => {
    const author = name.replace(/[\r\n\u2028\u2029]+/gu, ' ')
    return '[' + date + '] ' + author + '\n  ' +
      message.replace(/\r\n?|[\n\u2028\u2029]/gu, '\n  ')
  }).join('\n\n') + '\n'
}

const normalize = text => text.normalize('NFKC').toLowerCase()
export function chatMatches(messages, input) {
  const query = normalize(input.trim())
  return query ? messages.filter(item => item.search.includes(query)) : []
}

export function setupChatHistory(notify) {
  const log = id('chat-log')
  const tools = id('chat-tools')
  const field = id('chat-search')
  const count = id('chat-matches')
  const back = id('chat-previous')
  const forward = id('chat-next')
  const download = id('chat-save')
  const messages = []
  let matches = [], selected, frame
  function display(next, move = false) {
    if (selected !== next) {
      selected?.entry.classList.remove('chat-match')
      if (frame) cancelAnimationFrame(frame)
      frame = null
    }
    selected = next
    if (selected) {
      selected.entry.classList.add('chat-match')
      // One scroll per paint even during rapid key repeats. Searching
      // must not force synchronous layout of every long message.
      if (move && !frame) frame = requestAnimationFrame(() => {
        frame = null
        if (!selected || !log.clientHeight) return
        const row = selected.entry.getBoundingClientRect()
        const panel = log.getBoundingClientRect()
        if (row.top < panel.top || row.bottom > panel.bottom) {
          log.scrollTop += row.top - panel.top - Math.max(6, (panel.height - row.height) / 2)
        }
      })
    }
    const searching = Boolean(field.value.trim())
    back.hidden = forward.hidden = !searching
    back.disabled = forward.disabled = matches.length < 2
    download.hidden = searching
    count.hidden = !searching
    const position = searching ? (matches.indexOf(next) + 1) + ' / ' + matches.length : ''
    if (count.textContent !== position) count.textContent = position
  }
  function search(move) {
    matches = chatMatches(messages, field.value)
    display(!move && matches.includes(selected) ? selected : matches.at(-1), move)
  }
  function step(direction) {
    if (matches.length) display(matches[(matches.indexOf(selected) + direction + matches.length) % matches.length], true)
  }
  field.addEventListener('input', () => search(true))
  field.addEventListener('keydown', event => {
    if (event.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      step(event.shiftKey ? 1 : -1)
    } else if (event.key === 'Escape' && field.value) {
      event.preventDefault()
      event.stopPropagation()
      field.value = ''
      search(false)
    }
  })
  back.addEventListener('click', () => step(-1))
  forward.addEventListener('click', () => step(1))
  log.addEventListener('click', async event => {
    const button = event.target.closest('.chat-copy')
    const item = button && messages.find(message => message.button === button)
    if (!item) return
    try {
      await navigator.clipboard.writeText(item.message)
      if (button.isConnected) notify('Copied', 1700)
    } catch {
      if (button.isConnected) notify('Select the message and copy it manually.')
    }
  })
  download.addEventListener('click', () => {
    if (!messages.length) return
    const link = document.createElement('a')
    link.download = 'room-to-meet-chat.txt'
    link.href = URL.createObjectURL(new Blob([chatText(messages)], { type: 'text/plain;charset=utf-8' }))
    try { link.click() } finally { setTimeout(() => URL.revokeObjectURL(link.href), 30000) }
  })
  return {
    get searching() { return Boolean(field.value.trim()) },
    refreshLanguage() {
      const copy = t('Copy message')
      for (const { button } of messages) {
        button.title = copy
        button.setAttribute('aria-label', copy)
      }
    },
    append(entry, label, name, date, message) {
      const button = document.createElement('button')
      button.className = 'chat-copy icon-button'
      button.type = 'button'
      button.title = t('Copy message')
      button.setAttribute('aria-label', button.title)
      label.append(button)
      messages.push({ entry, name, date, message, button, search: normalize(name + '\n' + message) })
      if (messages.length > 200) messages.shift().entry.remove()
      tools.hidden = false
      if (field.value) search(false)
    },
    clear() {
      tools.hidden = true
      messages.length = 0
      field.value = ''
      search(false)
    },
    clearSearch() {
      if (field.value) {
        field.value = ''
        search(false)
      }
    },
  }
}
