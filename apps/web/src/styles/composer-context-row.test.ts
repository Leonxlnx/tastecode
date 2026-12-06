import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const contextCss = read('./composer-context.css')
const appCss = read('./app.css')
const tokensCss = read('./tokens.css')
const composerSource = read('../ui/Composer.tsx')

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`^${escaped} \\{(?<body>[\\s\\S]*?)\\n\\}`, 'm'))?.groups?.body ?? ''
}

/*
 * In a new chat the project, branch and workspace mode are plain labels above
 * the prompt card. They used to be a grey band fused to the card's top edge.
 */
describe('new-chat context row', () => {
  it('opens the project picker flush with the prompt card edge', () => {
    // The shelf is inset by --chat-text-inset less the label's 6px padding.
    expect(contextCss).toContain('padding: 0 calc(var(--chat-text-inset) - 6px);')
    expect(rule(contextCss, '.menu.menu--project-picker')).toContain(
      'margin-left: calc(6px - var(--chat-text-inset));',
    )
  })

  it('floats above the card with no band of its own', () => {
    const row = rule(contextCss, '.composer__shelf.composer__shelf--context')

    expect(row).toContain('background: none;')
    expect(row).toContain('box-shadow: none;')
    expect(row).toContain('margin: 0 0 5px;')
    // The band's filler behind the card's top corners goes with the band.
    expect(rule(contextCss, '.composer__shelf.composer__shelf--context::after')).toContain(
      'content: none;',
    )
  })

  it('starts its first label where the prompt text starts', () => {
    // Row padding + the label's own 6px = the prompt's text inset.
    expect(rule(contextCss, '.composer__shelf.composer__shelf--context')).toContain(
      'padding: 0 calc(var(--chat-text-inset) - 6px);',
    )
    expect(rule(contextCss, '.composer__shelf--context .shelf-control')).toContain(
      'padding: 4px 6px;',
    )
  })

  it('outranks the shelf rules in app.css whichever file loads first', () => {
    expect(composerSource).toContain("import '../styles/composer-context.css'")
    expect(contextCss).not.toMatch(/^\.composer__shelf--context \{/m)
    expect(contextCss).not.toMatch(/^\.composer__shelf--context \.menuwrap \{/m)
    expect(appCss).not.toContain('composer__shelf--context')
  })

  it('orders the labels project, branch, workspace mode, each with a chevron', () => {
    const row = composerSource.slice(
      composerSource.indexOf('composer__shelf composer__shelf--context'),
      composerSource.indexOf('<ComposerErrors'),
    )
    const project = row.indexOf('shelf-control--project')
    const branch = row.indexOf('shelf-control--branch')
    const mode = row.indexOf('shelf-control--mode')

    expect(project).toBeGreaterThan(-1)
    expect(branch).toBeGreaterThan(project)
    expect(mode).toBeGreaterThan(branch)
    expect(row.match(/className="shelf-control__chevron"/g)).toHaveLength(3)
  })

  it('rests a new chat about three lines tall and the docked bar on one line', () => {
    expect(rule(contextCss, '.composer.is-new-session textarea')).toContain('min-height: 66px;')
    expect(rule(appCss, '.composer textarea')).toContain('min-height: 40px;')
    expect(composerSource).toContain('const COMPOSER_NEW_CHAT_MIN_HEIGHT = 66')
  })

  it('puts a docked bar on one row: Attach, the text, then the controls', () => {
    const inline = (
      appCss.match(/@container chat-stage \(min-width: 621px\) \{[\s\S]*?\n\}/)?.[0] ?? ''
    ).replaceAll('\n  ', '\n')

    const row = rule(inline, '.composer__prompt.is-inline:not([data-wraps])')
    expect(row).toContain('grid-template-columns: minmax(0, 1fr) auto;')
    expect(row).toContain('align-items: end;')
    // The controls centre on the text line whatever their height.
    const tools = rule(inline, '.composer__prompt.is-inline:not([data-wraps]) > .tools')
    expect(tools).toContain('min-height: 40px;')
    expect(tools).toContain('padding-block: 0;')
    // Attach leaves the tool row for the left edge; the text starts after it.
    expect(inline).toMatch(
      /> :is\(\.composer__add, \.composer-skeleton-attachment\) \{\s*position: absolute;\s*bottom: 8px;\s*left: 8px;/,
    )
    expect(rule(inline, '.composer__prompt.is-inline.has-add:not([data-wraps])')).toContain(
      '--composer-text-start: 40px;',
    )
    // New chats, dictation and a wrapping draft stay on two rows.
    expect(composerSource).toContain(
      "props.newSession || voiceState !== 'idle' ? '' : ' is-inline'",
    )
    expect(composerSource).toContain("box.toggleAttribute('data-wraps', wraps)")
  })

  it('keeps Permission and Design with the model on the right of the tool row', () => {
    const tools = composerSource.slice(composerSource.indexOf('<div className="tools">'))
    const add = tools.indexOf('composer__add')
    const spacer = tools.indexOf('tools__spacer')
    const model = tools.indexOf('<ModelSelector')
    const options = tools.indexOf('composer__dictation-options')
    const send = tools.indexOf('composer__send-beam')

    expect(add).toBeGreaterThan(-1)
    expect(spacer).toBeGreaterThan(add)
    expect(model).toBeGreaterThan(spacer)
    expect(options).toBeGreaterThan(model)
    expect(send).toBeGreaterThan(options)
  })

  it('draws Attach as a disc with one fill step and one even hairline, a step lighter on hover', () => {
    // Was a bare paperclip that filled only on hover; the bar now takes Sable's
    // attach disc (composer-cove.css), so the fill is there at rest.
    const add = rule(appCss, '.tools .composer__add')
    const cove = readFileSync(new URL('./composer-cove.css', import.meta.url), 'utf8')
    const disc = rule(cove, '.composer .tools .composer__add')

    expect(add).toContain('border-radius: var(--r-circle);')
    expect(disc).toContain('background: var(--composer-add-bg);')
    expect(disc).toContain('box-shadow: var(--press-up);')
    expect(disc).toContain('width: 28px;')
    expect(composerSource).toContain('<Paperclip size={16} aria-hidden />')
    expect(tokensCss).toContain(
      '--composer-add-bg: color-mix(in srgb, var(--text) 6%, transparent);',
    )
    expect(appCss).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\) \{[\s\S]*?\.tools \.composer__add:hover:not\(:disabled\) \{\s*background: var\(--composer-add-bg-hover\);/,
    )
  })
})
