import { t } from './i18n.js'
import { clearPrivateField } from './privacy-tools.js'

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

// Mobile browsers can leave the layout viewport unchanged while a keyboard
// covers the composer. Only follow the visual viewport during text entry.
function chatViewport() {
  const viewport = window.visualViewport
  if (!viewport) return () => {}
  const panel = id('side-panel')
  const chat = id('panel-chat')
  const notices = id('notices')
  let mode = 'compose'
  let tracking = false
  function update(event) {
    const target = document.activeElement
    const editing = target === id('chat-input') || target === id('chat-search')
    if (panel.hidden || chat.hidden || !panel.contains(target)) {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
      tracking = false
    } else if (editing && !tracking) {
      tracking = true
      viewport.addEventListener('resize', update)
      viewport.addEventListener('scroll', update)
    }
    if (!tracking || viewport.scale !== 1 || innerHeight - viewport.height < 80) {
      if (!panel.hasAttribute('data-keyboard')) return
      panel.removeAttribute('data-keyboard')
      panel.style.removeProperty('--keyboard-top')
      panel.style.removeProperty('--keyboard-height')
      if (notices.parentElement === panel) document.body.append(notices)
      return
    }
    if (editing) mode = target.id === 'chat-search' ? 'search' : 'compose'
    panel.dataset.keyboard = viewport.height < 300 ? mode : 'open'
    panel.style.setProperty('--keyboard-top', viewport.offsetTop + 'px')
    panel.style.setProperty('--keyboard-height', viewport.height + 'px')
    if (notices.parentElement === document.body) panel.prepend(notices)
    if (editing && event?.type !== 'scroll') target.scrollIntoView({ block: 'nearest' })
  }
  panel.addEventListener('focusin', update)
  // Tapping Send blurs the input before the click. Moving the panel between
  // those two events would send the tap to the message list instead.
  panel.addEventListener('focusout', event => {
    if (tracking && !panel.contains(event.relatedTarget)) requestAnimationFrame(update)
  })
  return update
}

export function setupChatHistory(notify) {
  const log = id('chat-log')
  const tools = id('chat-tools')
  let field = id('chat-search')
  const count = id('chat-matches')
  const back = id('chat-previous')
  const forward = id('chat-next')
  const download = id('chat-save')
  const messages = []
  let currentCopy, nextId = 0
  let matches = [], selected, frame

  // Keep a single copy button in the Tab order, even in a full 200-message log.
  function markCurrent(button) {
    if (button === currentCopy) return
    if (currentCopy) currentCopy.tabIndex = -1
    currentCopy = button
    if (button) button.tabIndex = 0
  }
  function copyLabel({ button, entry }) {
    const label = button.parentElement
    const name = label.firstElementChild.textContent + ' · ' + label.querySelector('time').textContent
    button.title = t('Copy message')
    button.setAttribute('aria-label', t('{action} ({name})', { action: button.title, name }))
    button.setAttribute('aria-describedby', entry.lastElementChild.id)
  }
  log.addEventListener('focusin', event => {
    if (event.target.matches('.chat-copy')) markCurrent(event.target)
  })
  log.addEventListener('keydown', event => {
    if (event.target !== currentCopy || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
    const index = messages.findIndex(item => item.button === currentCopy)
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: messages.length - 1 }
    if (!Object.hasOwn(next, event.key)) return
    event.preventDefault()
    messages[next[event.key]]?.button.focus()
  })

  function display(next, move = false) {
    if (selected !== next) {
      selected?.entry.classList.remove('chat-match')
      if (frame) cancelAnimationFrame(frame)
      frame = null
    }
    selected = next
    if (move) markCurrent(selected?.button ?? messages.at(-1)?.button)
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
  tools.addEventListener('input', event => { if (event.target === field) search(true) })
  tools.addEventListener('keydown', event => {
    if (event.target !== field || event.isComposing) return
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
    updateViewport: chatViewport(),
    markEntry(entry) { markCurrent(entry?.querySelector('.chat-copy') ?? messages.at(-1)?.button) },
    get searching() { return Boolean(field.value.trim()) },
    refreshLanguage() {
      for (const item of messages) copyLabel(item)
    },
    append(entry, label, name, date, message) {
      const button = document.createElement('button')
      button.className = 'chat-copy icon-button'
      button.type = 'button'
      button.tabIndex = -1
      button.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Home End')
      entry.lastElementChild.id = 'chat-message-' + ++nextId
      label.append(button)
      const item = { entry, name, date, message, button, search: normalize(name + '\n' + message) }
      copyLabel(item)
      messages.push(item)
      if (!selected && document.activeElement !== currentCopy) markCurrent(button)
      if (messages.length > 200) {
        const expired = messages.shift()
        const focused = document.activeElement === expired.button
        if (currentCopy === expired.button) markCurrent(messages[0].button)
        expired.entry.remove()
        if (focused) currentCopy.focus({ preventScroll: true })
      }
      tools.hidden = false
      if (field.value) search(false)
    },
    clear() {
      tools.hidden = true
      markCurrent(null)
      messages.length = 0
      field = clearPrivateField(field)
      clearPrivateField(id('chat-input'))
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
