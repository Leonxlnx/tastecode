import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EditorIcon } from './EditorIcon'

/** The ids the desktop host lists (apps/desktop/src/host/editors.ts). */
const EDITORS =
  'cursor vscode vscode-insiders windsurf antigravity kiro trae vscodium zed sublime webstorm intellij pycharm phpstorm goland rider clion rubymine rustrover android-studio'

const shown = (id: string, name: string) =>
  renderToStaticMarkup(<EditorIcon editor={{ id, name }} />)

describe('an editor’s icon', () => {
  it.each(EDITORS.split(' '))('%s wears its own mark', (id) => {
    expect(shown(id, 'Editor')).toMatch(/data-tone="[a-z]+"/)
  })

  it('stands in its first letter where no mark is to be had', () => {
    expect(decodeURIComponent(shown('xcode', 'Xcode'))).toContain('X</text>')
    expect(shown('xcode', 'Xcode')).not.toContain('data-tone')
  })

  it('is the plain one where no editor is named', () => {
    expect(renderToStaticMarkup(<EditorIcon />)).toContain('<svg')
  })
})
