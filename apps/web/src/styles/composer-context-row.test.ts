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
 * In a new chat the project, branch and workspace mode are Sable's row of
 * chips under the prompt card. They used to be labels above the card, and
 * before that a grey band fused to its top edge.
 */
describe('new-chat context row', () => {
  it('stands under the card with no band of its own', () => {
    const row = rule(contextCss, '.composer__shelf.composer__shelf--context')

    expect(row).toContain('background: none;')
    expect(row).toContain('box-shadow: none;')
    expect(row).toContain('margin: 10px 0 0;')
    // The band's filler behind the card's top corners goes with the band.
    expect(rule(contextCss, '.composer__shelf.composer__shelf--context::after')).toContain(
      'content: none;',
    )
    // After the card in the source, so it lays out under it.
    expect(composerSource.indexOf('composer__shelf composer__shelf--context')).toBeGreaterThan(
      composerSource.indexOf('<ComposerCove />'),
    )
  })

  it("starts its first chip's mark where the prompt text starts", () => {
    // Row padding 7 + the chip's own 8: the mark stands on the card's 16px text edge.
    expect(rule(contextCss, '.composer__shelf.composer__shelf--context')).toContain(
      'padding: 0 4px 0 7px;',
    )
    const chip = rule(contextCss, '.composer__shelf--context .shelf-control')
    expect(chip).toContain('height: 28px;')
    expect(chip).toContain('padding: 0 9px 0 8px;')
    expect(chip).toContain('border-radius: var(--r-pill);')
    expect(rule(contextCss, '.menu.menu--project-picker')).toContain('margin-left: 0;')
  })

  it('outranks the shelf rules in app.css whichever file loads first', () => {
    expect(composerSource).toContain("import '../styles/composer-context.css'")
    expect(contextCss).not.toMatch(/^\.composer__shelf--context \{/m)
    expect(contextCss).not.toMatch(/^\.composer__shelf--context \.menuwrap \{/m)
    expect(appCss).not.toContain('composer__shelf--context')
  })

  it('orders the chips project, branch, workspace mode, each with a mark and a caret', () => {
    const row = composerSource.slice(
      composerSource.indexOf('composer__shelf composer__shelf--context'),
      composerSource.indexOf('{viewingMedia ?'),
    )
    const project = row.indexOf('shelf-control--project')
    const branch = row.indexOf('shelf-control--branch')
    const mode = row.indexOf('shelf-control--mode')

    expect(project).toBeGreaterThan(-1)
    expect(branch).toBeGreaterThan(project)
    expect(mode).toBeGreaterThan(branch)
    expect(row.match(/className="shelf-control__chevron"/g)).toHaveLength(3)
    // The agent, project and branch chips lead with their mark; the mode has its own.
    expect(row.match(/className="shelf-control__icon"/g)).toHaveLength(3)
    // The agent leads, read-only: no menu and no caret of its own.
    const agent = row.indexOf('shelf-control--agent')
    expect(agent).toBeGreaterThan(-1)
    expect(agent).toBeLessThan(project)
  })

  it('rests a new chat about three lines tall and the docked bar on one line', () => {
    expect(rule(contextCss, '.composer.is-new-session textarea')).toContain('min-height: 66px;')
    expect(rule(appCss, '.composer textarea')).toContain('min-height: 40px;')
    expect(composerSource).toContain('const COMPOSER_NEW_CHAT_MIN_HEIGHT = 66')
  })

  it('lays a docked bar out as the new-chat card: the text, then the last line', () => {
    // Sable's composer is one card on home and in a chat: the text on top and
    // a last line of 28px controls under it, the send key in the carved
    // corner (composer-sable.css). The one-row docked bar is gone.
    const sable = read('./composer-sable.css')
    expect(composerSource).not.toContain("' is-inline'")
    expect(composerSource).toContain('<ComposerCove />')
    const tools = rule(sable, '.composer .composer__box .composer__prompt > .tools')
    expect(tools).toContain('height: 28px;')
    expect(tools).toContain('padding: 0 46px 0 0;')
    const key = rule(sable, '.composer .composer__box .composer__prompt .composer__send-beam')
    expect(key).toContain('position: absolute;')
    expect(key).toContain('right: 0;')
    expect(key).toContain('bottom: 0;')
  })

  it('puts Attach and Permission on the left, Creatify and the model on the right', () => {
    const tools = composerSource.slice(composerSource.indexOf('<div className="tools">'))
    const add = tools.indexOf('composer__add')
    const permission = tools.indexOf('label="Permissions"')
    const spacer = tools.indexOf('tools__spacer')
    const design = tools.indexOf('composer__design-button-beam')
    const model = tools.indexOf('<ModelSelector')
    const send = tools.indexOf('composer__send-beam')

    expect(add).toBeGreaterThan(-1)
    expect(permission).toBeGreaterThan(add)
    expect(spacer).toBeGreaterThan(permission)
    expect(design).toBeGreaterThan(spacer)
    expect(model).toBeGreaterThan(design)
    expect(send).toBeGreaterThan(model)
    // Dictation folds both option groups away, each in its own wrapper.
    expect(tools.match(/className="composer__dictation-options[ "]/g)).toHaveLength(2)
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
    expect(composerSource).toContain('<Plus size={16} aria-hidden />')
    expect(tokensCss).toContain(
      '--composer-add-bg: color-mix(in srgb, var(--text) 6%, transparent);',
    )
    expect(appCss).toMatch(
      /@media \(hover: hover\) and \(pointer: fine\) \{[\s\S]*?\.tools \.composer__add:hover:not\(:disabled\) \{\s*background: var\(--composer-add-bg-hover\);/,
    )
  })
})
