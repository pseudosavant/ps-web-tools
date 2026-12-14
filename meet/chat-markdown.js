const fenceStart = /^ {0,3}```[^`]*$/
const fenceEnd = /^ {0,3}```[ \t]*$/
const quote = /^ {0,3}>[ \t]?(.*)$/
const listItem = /^ {0,3}([-+*]|(\d{1,9})[.)])[ \t]+(.*)$/
const inertMarkup = /!?\[[^\]\n]*\]\([^\n)]*\)|<[^<>\n]*>/y
const escapable = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/
const word = /[\p{L}\p{N}]/u
const formatTags = { '*': ['em', 'strong'], '_': ['em', 'strong'], '+': [null, 'u'] }
const maxFormattingNodes = 160
const formattingLimit = Symbol('formatting limit')

function runLength(text, start) {
  let end = start + 1
  while (text[end] === text[start]) end++
  return end - start
}

function closingBacktick(text, start, length) {
  while ((start = text.indexOf('`', start)) !== -1) {
    const run = runLength(text, start)
    if (run === length) return start
    start += run
  }
  return -1
}

function appendInline(parent, text, doc) {
  const stack = [{ node: parent }]
  let plain = ''
  const current = () => stack.at(-1)
  function flush() {
    if (plain) current().node.append(doc.createTextNode(plain))
    plain = ''
  }

  for (let i = 0; i < text.length;) {
    const char = text[i]
    if (char === '\\' && text[i + 1] && escapable.test(text[i + 1])) {
      plain += text[i + 1]
      i += 2
      continue
    }
    if (char === '<' || char === '[' || char === '!') {
      inertMarkup.lastIndex = i
      const match = inertMarkup.exec(text)
      if (match) {
        plain += match[0]
        i += match[0].length
        continue
      }
    }
    if (char === '`') {
      const length = runLength(text, i)
      const end = closingBacktick(text, i + length, length)
      if (end === -1) {
        plain += text.slice(i, i + length)
        i += length
        continue
      }
      flush()
      const code = doc.createElement('code')
      code.textContent = text.slice(i + length, end)
      current().node.append(code)
      i = end + length
      continue
    }
    const tags = formatTags[char]
    if (!tags) {
      plain += char
      i++
      continue
    }

    let left = runLength(text, i)
    const before = text[i - 1] ?? ' '
    const after = text[i + left] ?? ' '
    const underscoreInWord = char === '_' && word.test(before) && word.test(after)
    const canClose = !/\s/u.test(before) && !underscoreInWord
    const canOpen = !/\s/u.test(after) && !underscoreInWord
    i += left
    while (canClose && current().marker === char && current().length <= left) {
      flush()
      const formatted = stack.pop()
      current().node.append(formatted.node)
      left -= formatted.length
    }
    while (canOpen && left && stack.length < 16) {
      const length = Math.min(2, left)
      const tag = tags[length - 1]
      if (!tag) break
      flush()
      stack.push({ marker: char, length, node: doc.createElement(tag) })
      left -= length
    }
    plain += char.repeat(left)
  }

  flush()
  while (stack.length > 1) {
    const unclosed = stack.pop()
    current().node.append(doc.createTextNode(unclosed.marker.repeat(unclosed.length)), ...unclosed.node.childNodes)
  }
}

function isBlock(line, depth) {
  return fenceStart.test(line) || (depth < 8 && quote.test(line)) || listItem.test(line)
}

function appendBlocks(parent, lines, doc, depth = 0) {
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]
    if (fenceStart.test(line)) {
      const body = []
      while (i < lines.length && !fenceEnd.test(lines[i])) body.push(lines[i++])
      if (i < lines.length) i++
      const pre = doc.createElement('pre')
      const code = doc.createElement('code')
      code.textContent = body.join('\n')
      pre.append(code)
      parent.append(pre)
      continue
    }

    const quoted = depth < 8 ? quote.exec(line) : null
    if (quoted) {
      const body = [quoted[1]]
      let next
      while (i < lines.length && (next = quote.exec(lines[i]))) {
        body.push(next[1])
        i++
      }
      const block = doc.createElement('blockquote')
      appendBlocks(block, body, doc, depth + 1)
      parent.append(block)
      continue
    }

    let item = listItem.exec(line)
    if (item) {
      const ordered = item[2] !== undefined
      const list = doc.createElement(ordered ? 'ol' : 'ul')
      if (ordered && Number(item[2]) !== 1) list.start = Number(item[2])
      while (item && (item[2] !== undefined) === ordered) {
        const entry = doc.createElement('li')
        appendInline(entry, item[3], doc)
        list.append(entry)
        item = i < lines.length ? listItem.exec(lines[i]) : null
        if (item && (item[2] !== undefined) === ordered) i++
      }
      parent.append(list)
      continue
    }

    const paragraph = doc.createElement('p')
    appendInline(paragraph, line, doc)
    while (i < lines.length && !isBlock(lines[i], depth)) {
      paragraph.append(doc.createElement('br'))
      appendInline(paragraph, lines[i++], doc)
    }
    parent.append(paragraph)
  }
}

// The chat protocol carries plain text. Only these formatting nodes are built
// locally, and user text never becomes DOM markup or a resource URL.
export function renderChatMarkdown(text, doc = globalThis.document) {
  const fragment = doc.createDocumentFragment()
  if (typeof text !== 'string' || !text) return fragment
  // Even a short message can create thousands of elements. Preserve all the
  // text and line breaks if formatting would exceed the per-message budget.
  let remaining = maxFormattingNodes
  const bounded = {
    createElement(tag) {
      if (remaining-- <= 0) throw formattingLimit
      return doc.createElement(tag)
    },
    createTextNode(value) {
      if (remaining-- <= 0) throw formattingLimit
      return doc.createTextNode(value)
    }
  }
  try {
    appendBlocks(fragment, text.split(/\r\n?|\n/), bounded)
    return fragment
  } catch (error) {
    if (error !== formattingLimit) throw error
    const plain = doc.createDocumentFragment()
    const paragraph = doc.createElement('p')
    paragraph.textContent = text
    plain.append(paragraph)
    return plain
  }
}
