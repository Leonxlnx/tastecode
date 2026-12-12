import { describe, expect, it } from 'vitest'
import { designPreviewPrompt, parsePreviewPhaseOutput, parsePreviewPlan } from './preview.js'
import { PRODUCT_NAME } from '@harness/contracts/product'

const plan = {
  version: 1,
  command: 'pnpm',
  args: ['dev', '--host', '127.0.0.1'],
  cwd: '.',
  url: 'http://127.0.0.1:5173',
  readyPattern: 'ready',
  viewports: [
    { name: 'desktop', width: 1440, height: 1000 },
    { name: 'mobile', width: 390, height: 844 },
  ],
}

describe('preview plan', () => {
  it('asks for a shell-free local plan and parses the response', () => {
    const prompt = designPreviewPrompt()
    expect(prompt).toContain('Preview Setup phase')
    expect(prompt).toContain('127.0.0.1')
    expect(prompt).toContain('Do not install dependencies')
    expect(prompt).toContain('package-lock.json means npm')
    expect(prompt).toContain('Never invoke another package manager')
    expect(prompt).toContain(`${PRODUCT_NAME} serves static projects itself`)
    expect(prompt).not.toContain('write one small static file server')
    expect(parsePreviewPhaseOutput(JSON.stringify(plan))).toMatchObject({ command: 'pnpm' })
  })

  // #2193: Preview served a legacy index.html the project's AGENTS.md put out of scope, while
  // Build had changed msa-portal.html and ui/*.css, served by a launcher outside npm start.
  it('points Preview at the page Build reported, not at a legacy root page', () => {
    const prompt = designPreviewPrompt(['msa-portal.html', 'ui/portal.css', 'ui/tokens.css'])
    expect(prompt).toContain(
      'Build reported these files: msa-portal.html, ui/portal.css, ui/tokens.css.',
    )
    expect(prompt).toContain("the command's url with that page's path")
    expect(prompt).toContain('such as a legacy prototype or a demo')
    expect(prompt).toContain('(AGENTS.md, CLAUDE.md, README)')
    expect(prompt).toContain('use a static plan with that page as its entry')
    const many = designPreviewPrompt(Array.from({ length: 45 }, (_, index) => `img/${index}.png`))
    expect(many).toContain('img/39.png, and 5 more.')
    expect(many).not.toContain('img/40.png')
    expect(designPreviewPrompt()).not.toContain('Build reported these files')
  })

  it('normalizes a TasteCode-owned static preview plan', () => {
    expect(
      parsePreviewPlan({
        version: 1,
        kind: 'static',
        entry: 'index.html',
        cwd: '.',
        url: 'http://127.0.0.1:4173/site/',
        viewports: [{ name: 'desktop', width: 1440, height: 1000 }],
      }),
    ).toMatchObject({ kind: 'static', entry: 'index.html', url: 'http://127.0.0.1:4173/site/' })
  })

  it('reads a static url that names the entry page or its folder without the slash', () => {
    const staticPlan = (url: string, entry = 'index.html') =>
      parsePreviewPlan({
        version: 1,
        kind: 'static',
        entry,
        cwd: '.',
        url,
        viewports: [{ name: 'desktop', width: 1440, height: 1000 }],
      })
    expect(staticPlan('http://127.0.0.1:4173/index.html').url).toBe('http://127.0.0.1:4173/')
    expect(staticPlan('http://127.0.0.1:4173/site/index.html').url).toBe(
      'http://127.0.0.1:4173/site/',
    )
    expect(staticPlan('http://127.0.0.1:4173/pages/index.html', 'pages/index.html').url).toBe(
      'http://127.0.0.1:4173/',
    )
    expect(staticPlan('http://127.0.0.1:4173/site').url).toBe('http://127.0.0.1:4173/site/')
    // Another page than the entry names no folder.
    expect(() => staticPlan('http://127.0.0.1:4173/about.html')).toThrow(
      'static preview url must end with /',
    )
  })

  it('keeps a static entry inside its preview root', () => {
    expect(() =>
      parsePreviewPlan({
        version: 1,
        kind: 'static',
        entry: '../secret.html',
        cwd: '.',
        url: 'http://127.0.0.1:4173/',
        viewports: [{ name: 'desktop', width: 1440, height: 1000 }],
      }),
    ).toThrow('must stay inside the workspace')
  })

  it('normalizes a shell-free local preview plan', () => {
    expect(parsePreviewPlan(plan)).toMatchObject({
      command: 'pnpm',
      url: 'http://127.0.0.1:5173/',
      viewports: [{ name: 'desktop' }, { name: 'mobile' }],
    })
  })

  it('rejects remote preview targets', () => {
    expect(() => parsePreviewPlan({ ...plan, url: 'https://example.com' })).toThrow(
      'must use http://127.0.0.1',
    )
  })

  it('rejects shell command composition', () => {
    expect(() => parsePreviewPlan({ ...plan, command: 'pnpm && upload' })).toThrow(
      'must be an executable name',
    )
  })

  it('rejects disallowed executables at parse time, so the model can correct', () => {
    // Leon's run died at execution with 'preview command is not allowed'
    // after the model chose python; parse-time rejection feeds the one
    // correction attempt instead of failing the whole flow.
    expect(() => parsePreviewPlan({ ...plan, command: 'python' })).toThrow(
      'must be one of bun, node, npm, pnpm, yarn',
    )
    expect(() => parsePreviewPlan({ ...plan, command: 'npx' })).toThrow('is not executed')
  })

  it('rejects cwd traversal', () => {
    expect(() => parsePreviewPlan({ ...plan, cwd: '../other-project' })).toThrow(
      'must stay inside the workspace',
    )
  })

  it('bounds capture work to supported viewport sizes', () => {
    expect(() =>
      parsePreviewPlan({
        ...plan,
        viewports: [{ name: 'oversized', width: 7_680, height: 4_320 }],
      }),
    ).toThrow('between 320 and 3840')
    expect(() =>
      parsePreviewPlan({
        ...plan,
        viewports: Array.from({ length: 5 }, (_, index) => ({
          name: `viewport-${index}`,
          width: 390,
          height: 844,
        })),
      }),
    ).toThrow('between one and four')
  })

  it('rejects duplicate capture dimensions before the desktop request', () => {
    expect(() =>
      parsePreviewPlan({
        ...plan,
        viewports: [
          { name: 'desktop', width: 1440, height: 1000 },
          { name: 'same-size', width: 1440, height: 1000 },
        ],
      }),
    ).toThrow('viewport dimensions must be unique')
  })
})
