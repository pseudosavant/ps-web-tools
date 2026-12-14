import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderChatMarkdown } from '../chat-markdown.js'

class TestNode {
  constructor(tag, value = '') {
    this.tag = tag
    this.value = value
    this.childNodes = []
  }

  append(...nodes) { this.childNodes.push(...nodes) }

  set textContent(text) { this.childNodes = [new TestNode('#text', text)] }
  get textContent() { return this.tag === '#text' ? this.value : this.childNodes.map(node => node.textContent).join('') }
}

const doc = {
  createDocumentFragment: () => new TestNode('#fragment'),
  createElement: tag => {
    assert.ok(['p', 'br', 'strong', 'em', 'u', 'code', 'pre', 'blockquote', 'ol', 'ul', 'li'].includes(tag), `Unexpected element ${tag}`)
    return new TestNode(tag)
  },
  createTextNode: value => new TestNode('#text', value),
}

const render = text => renderChatMarkdown(text, doc)
const shape = node => node.tag === '#text' ? node.value : [node.tag, ...node.childNodes.map(shape)]

test('inline formatting supports emphasis, underline, and literal code', () => {
  assert.deepEqual(shape(render('**bold *both*** _italic_ ++underlined++ `**literal**`')), [
    '#fragment', ['p', ['strong', 'bold ', ['em', 'both']], ' ', ['em', 'italic'], ' ', ['u', 'underlined'], ' ', ['code', '**literal**']],
  ])
  assert.deepEqual(shape(render('``contains a ` backtick`` __bold__')), [
    '#fragment', ['p', ['code', 'contains a ` backtick'], ' ', ['strong', 'bold']],
  ])
})

test('quotes, lists, and fenced code use block structure', () => {
  const tree = render(['> A **quote**', '> with two lines', '- First', '+ Second', '3. Third', '4. Fourth', '```js', '  const raw = "<img>"', '', '  **literal**', '```', 'Afterward'].join('\n'))
  assert.deepEqual(shape(tree), [
    '#fragment',
    ['blockquote', ['p', 'A ', ['strong', 'quote'], ['br'], 'with two lines']],
    ['ul', ['li', 'First'], ['li', 'Second']],
    ['ol', ['li', 'Third'], ['li', 'Fourth']],
    ['pre', ['code', '  const raw = "<img>"\n\n  **literal**']],
    ['p', 'Afterward'],
  ])
  assert.equal(tree.childNodes[2].start, 3)
})

test('plain line breaks, escaped syntax, and incomplete markers stay readable', () => {
  assert.deepEqual(shape(render('One\r\n\r\nTwo\r  Three')), [
    '#fragment', ['p', 'One', ['br'], ['br'], 'Two', ['br'], '  Three'],
  ])
  const tree = render('\\*stars\\* snake_case_here **unfinished `tick')
  assert.equal(tree.textContent, '*stars* snake_case_here **unfinished `tick')
  assert.ok(tree.childNodes[0].childNodes.every(node => node.tag === '#text'))
})

test('HTML, image syntax, links, and bare URLs never build active elements', () => {
  const message = '<img src="https://bad.test/a" onerror="alert(1)"> <script>alert(1)</script> [**click**](javascript:alert(1)) ![pic](https://bad.test/b) <https://bad.test/c> https://bad.test/d &lt;video&gt;'
  const tree = render(message)
  assert.equal(tree.textContent, message)
  assert.deepEqual(shape(tree), ['#fragment', ['p', message]])
  assert.deepEqual(shape(render('**<iframe src="https://bad.test">**')), [
    '#fragment', ['p', ['strong', '<iframe src="https://bad.test">']],
  ])
})

test('dense markup falls back to a single plain paragraph without dropping content', () => {
  const text = '- **word**\n'.repeat(160) + '<img> end'
  assert.deepEqual(shape(render(text)), ['#fragment', ['p', text]])
  assert.deepEqual(shape(render('**next**')), ['#fragment', ['p', ['strong', 'next']]])
})
