import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/*
 * Windows and Linux have no title bar row any more (stage-sable.css): the
 * window is dragged by the chat header, the sidebar's brand row and the
 * gutter. Electron folds the page's app regions in document order (drag adds,
 * no-drag cuts), so a control that comes earlier in the document than a drag
 * surface it sits on cannot be pressed: the press moves the window. These pin
 * the rules that keep every control off a later drag surface; a headless
 * geometry check of the same thing lives with the design-branch audit.
 */
const css = readFileSync(new URL('./stage-sable.css', import.meta.url), 'utf8')

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    css.match(new RegExp(`^${escaped} \\{(?<body>[\\s\\S]*?)\\n\\}`, 'm'))?.groups?.['body'] ?? ''
  )
}

describe('window drag regions without a title bar row', () => {
  it('keeps the chat header drag surface off the sidebar toggle and the pane buttons', () => {
    // The toggle stands in the header's left padding; the drag surface starts after it.
    expect(rule('.shell:not(.is-macos) .stagehead')).toContain('padding-left: 46px;')
    const drag = rule('.shell:not(.is-macos) .stagehead__drag-region')
    expect(drag).toContain('-webkit-app-region: drag;')
    expect(drag).toContain('inset: 0 var(--stagehead-end, 0px) 0 46px;')

    // The pane buttons float over the header's end; the room kept for them is
    // the same number the drag surface stops short of.
    const withButtons = rule(
      '.shell:not(.is-macos):has(> .panel-toggles:not(.is-workspace-open)) .stagehead',
    )
    expect(withButtons).toContain('--stagehead-end: calc(var(--caption-w) + 52px);')
    expect(withButtons).toContain('padding-right: var(--stagehead-end);')
    expect(
      rule(
        '.shell:not(.is-macos):has(> .panel-toggles:not(.is-workspace-open) > .panel-toggles__terminal)\n  .stagehead',
      ),
    ).toContain('--stagehead-end: calc(var(--caption-w) + 88px);')
  })
})
