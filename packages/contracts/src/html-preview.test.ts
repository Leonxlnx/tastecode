import { describe, expect, it } from 'vitest'
import type { Item } from './domain.js'
import { htmlPreviewCall, isHtmlPreviewItem } from './html-preview.js'

function call(text: string, type: Item['type'] = 'tool_call'): Item {
  return { id: 'i', turnId: 't', type, status: 'completed', text, createdAt: 0 }
}

describe('htmlPreviewCall', () => {
  it('reads the call as each engine writes it', () => {
    for (const name of [
      'mcp__tastecode__show_html',
      'tastecode.show_html',
      'tastecode/show_html',
      'tastecode:show_html',
      'show_html',
    ]) {
      const item = call(`${name}\n{"path":"/tmp/a.html","title":"Five"}\nShown in the chat.`)
      expect(isHtmlPreviewItem(item)).toBe(true)
      expect(htmlPreviewCall(item)).toEqual({
        path: '/tmp/a.html',
        title: 'Five',
        width: 1440,
        height: 900,
      })
    }
  })

  it('keeps a viewport in range and reads pretty-printed arguments', () => {
    const item = call(
      'tastecode.show_html\n\n{\n  "path": "C:\\\\work\\\\a {b}.html",\n  "width": 390,\n  "height": 99999\n}\n{"ok":true}',
    )
    expect(htmlPreviewCall(item)).toEqual({
      path: 'C:\\work\\a {b}.html',
      title: undefined,
      width: 390,
      height: 900,
    })
  })

  it('ignores other tools, other servers and other item types', () => {
    expect(htmlPreviewCall(call('mcp__other__show_html\n{"path":"/a.html"}'))).toBeUndefined()
    expect(isHtmlPreviewItem(call('show_html_later\n{"path":"/a.html"}'))).toBe(false)
    expect(htmlPreviewCall(call('show_html\n{"path":"/a.html"}', 'message'))).toBeUndefined()
    expect(htmlPreviewCall(call('show_html'))).toBeUndefined()
    expect(htmlPreviewCall(call('show_html\nnot json'))).toBeUndefined()
  })
})
