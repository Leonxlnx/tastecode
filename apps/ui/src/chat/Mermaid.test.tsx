// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { setThemeChoice } from '../theme'
import { Markdown } from './Markdown'
import { loadMath } from './MathFormula'
import {
  clean,
  configFor,
  drawDiagram,
  lightness,
  loadsSomething,
  protectLabels,
  shadesOf,
  type Inks,
} from './mermaid-engine'

vi.mock('./store', () => ({ openLink: () => {} }))
vi.mock('../host', () => ({
  host: { available: false, engine: false, send: () => {}, on: () => () => {} },
  listAllFiles: async () => ({ files: [] }),
  listFolder: async () => ({ entries: [] }),
}))
vi.mock('../icons', () => ({
  DuplicateIcon: () => null,
  PlusIcon: () => null,
  RunningIcon: () => null,
}))
vi.mock('../Tip', () => ({ Tip: () => null }))

/** What a hostile diagram could make a careless renderer hand back. */
const HOSTILE = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 200 100" onload="window.hit=1">
  <style>@import url(https://evil.example/x.css); .n{fill:url(https://evil.example/p.png)} .m{marker-end:url(#arrow)}</style>
  <script>window.hit=2</script>
  <defs><marker id="arrow"><path d="M0 0L5 5"/></marker></defs>
  <a href="javascript:window.hit=3" xlink:href="https://evil.example"><text class="n">Go</text></a>
  <foreignObject width="50" height="20"><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="window.hit=4"/></div></foreignObject>
  <image href="https://evil.example/track.png" width="1" height="1"/>
  <g onclick="window.hit=5" style="fill:url(http://evil.example/a)"><rect width="10" height="10" fill="url(https://evil.example/f)"/></g>
  <animate attributeName="href" to="javascript:window.hit=6"/>
  <set attributeName="onclick" to="window.hit=7"/>
  <use href="#arrow"/><use href="https://evil.example/s.svg#x"/>
  <path marker-end="url(#arrow)" d="M0 0L10 10"/>
</svg>`

const drawn = vi.hoisted(() => ({
  config: [] as unknown[],
  renders: 0,
  svg: '',
  /** Called while Mermaid draws, with the element it draws in. */
  during: null as ((desk: Element) => void) | null,
}))

vi.mock('mermaid', () => ({
  default: {
    initialize: (config: unknown) => drawn.config.push(config),
    parse: async (source: string) => !source.includes('broken'),
    render: async (_id: string, _source: string, desk: Element) => {
      drawn.renders++
      drawn.during?.(desk)
      return { svg: drawn.svg }
    },
  },
}))

type HappyWindow = {
  happyDOM: { settings: { device: { prefersReducedMotion: string } } }
}

describe('clean', () => {
  it('takes out everything that could run, load or link, and keeps the drawing', () => {
    const svg = clean(HOSTILE)!
    const markup = new XMLSerializer().serializeToString(svg)
    for (const bad of ['script', 'foreignObject', 'image', 'animate', '<set', 'onload', 'onclick'])
      expect(markup).not.toContain(bad)
    expect(markup).not.toMatch(/evil\.example|javascript:|@import/)
    // The drawing itself stays: the link's text, in-drawing references, markers.
    expect(svg.querySelector('text')?.textContent).toBe('Go')
    expect(svg.querySelector('a')).toBeNull()
    expect(markup).toContain('marker-end="url(#arrow)"')
    expect(markup).toContain('href="#arrow"')
    expect(svg.querySelectorAll('use')).toHaveLength(2)
    expect(svg.querySelectorAll('use')[1]!.getAttribute('href')).toBeNull()
  })

  it('reads a link whose xlink prefix is never declared (as Mermaid writes them) and takes it out', () => {
    const svg = clean(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><a xlink:href="javascript:window.hit=8"><g><text>Click me</text></g></a></svg>',
    )!
    expect(svg).not.toBeNull()
    expect(svg.querySelector('text')?.textContent).toBe('Click me')
    expect(svg.querySelector('a')).toBeNull()
    expect(svg.outerHTML).not.toContain('javascript:')
  })

  it('refuses what is not an SVG', () => {
    expect(clean('<div>hi</div>')).toBeNull()
    expect(clean('not markup')).toBeNull()
  })
})

describe('label characters', () => {
  it('hands < and > in flowchart labels to Mermaid in the form it keeps, and leaves arrows alone', () => {
    const source =
      'flowchart LR\n  A["Pick x₀ > 0"] --> B[a < b]\n  B -->|x > y| C{"5 > 3 & \'q\'"}\n  C -.-> D'
    expect(protectLabels(source)).toBe(
      'flowchart LR\n  A["Pick x₀ #gt; 0"] --> B[a #lt; b]\n  B -->|x #gt; y| C{"5 #gt; 3 & \'q\'"}\n  C -.-> D',
    )
    // Other diagrams are handed over as written.
    expect(protectLabels('sequenceDiagram\n  A->>B: x > y')).toBe('sequenceDiagram\n  A->>B: x > y')
  })

  it('draws <, >, & and quotes in a label as written, as text, never as markup', () => {
    const svg = clean(
      '<svg xmlns="http://www.w3.org/2000/svg"><text><tspan>Pick x₀ &amp;gt; 0 &amp;lt;b&amp;gt; &amp;amp; &amp;quot;q&amp;quot; &amp;#39;s&amp;#39;</tspan></text></svg>',
    )!
    expect(svg.querySelector('tspan')?.textContent).toBe('Pick x₀ > 0 <b> & "q" \'s\'')
    expect(svg.querySelector('b')).toBeNull()
    expect(svg.querySelectorAll('tspan')).toHaveLength(1)
  })
})

/** Mermaid loads these while it draws, before the drawing is cleaned. */
const ICON = 'properties A: {"icon": "http://127.0.0.1:9/a.png"}'
const LOADING = [
  'flowchart LR\n  A@{ img: "file://host.example/share/a.png", label: "Chart" } --> B',
  'flowchart LR\n  A@{ "\\x69mg": "file://host.example/share/a.png" }',
  'flowchart LR\n  A@{ shape: rect, i%%{wrap}%%mg: "file://host.example/a.png" }',
  'sequenceDiagram\n  participant A\n  properties A: {"icon": "file://host.example/share/a.png"}\n  A->>B: hi',
  'stateDiagram-v2\n  classDef hot fill:url(http://127.0.0.1:9/a)\n  [*] --> A:::hot',
  'stateDiagram-v2\n  classDef hot fill:u\\72l(http://127.0.0.1:9/a)\n  [*] --> A:::hot',
  'C4Context\n  Person(a, "A")\n  UpdateElementStyle(a, $bgColor="url(//host.example/a.png)")',
  // What Mermaid takes out before it reads a diagram, and the white space it steps over.
  `%%{init: {"theme":"dark"}}%%sequenceDiagram\n  participant A\n  ${ICON}\n  A->>B: hi`,
  `sequenceDiagram\n  participant A\n  %%{wrap}%%${ICON}\n  A->>B: hi`,
  `sequenceDiagram\n  participant A\n\u00a0${ICON}\n  A->>B: hi`,
  `sequenceDiagram\r  participant A\r  ${ICON}\r  A->>B: hi`,
  `---\ntitle: "%%{init:"\n---\nsequenceDiagram\n  participant A\n  %%{wrap}%%${ICON}`,
  `sequenceDiagram\n  participant A\n  opt x\n  A->>B: hi\n  end ${ICON}`,
  `sequenceDiagram ${ICON}\n  A->>B: hi`,
  `sequenceDiagram\n  accDescr { x } ${ICON}\n  A->>B: hi`,
  `sequenceDiagram\n  participant A\n  ${ICON.replace(': ', ': wrap: ')}`,
  'stateDiagram-v2\n  %%{wrap}%%classDef hot fill:u\\72l(http://127.0.0.1:9/a)\n  [*] --> A:::hot',
  'sequenceDiagram\n  rect u\\72l(http://127.0.0.1:9/a)\n  A->>B: hi\n  end',
]

describe('a diagram that asks for something to be loaded', () => {
  it.each(LOADING)('is seen: %s', (source) => {
    expect(loadsSomething(source)).toBe(true)
  })

  it.each([
    'flowchart LR\n  A@{ shape: cyl, label: "Images" } --> B["Fetch url(s)"]\n  style A fill:#eee',
    'flowchart LR\n  A["https://example.com/a.png"] --> B["C:\\dev\\img"]\n  style B fill:#eee',
    'flowchart LR\n  click A "https://example.com"\n  A --> B[style.css, properties: {x}]',
    '%%{init: {"theme": "dark"}}%%\nsequenceDiagram\n  A->>B: properties\n  B->>A: url(#x)',
    'classDiagram\n  class Img {\n    +String src\n  }',
    'sequenceDiagram\n  %% properties A: {"icon": "a.png"} is left out\n  A->>B: PATCH properties: {name: "x"}',
    '---\ntitle: Pages\n---\n%%{init: {"theme": "dark"}}%%\nflowchart LR\n  A["C:\\dev"] --> B\n  classDef hot fill:#eee',
  ])('is not mistaken for an ordinary one: %s', (source) => {
    expect(loadsSomething(source)).toBe(false)
  })
})

const inks: Inks = {
  text: 'rgb(1, 1, 1)',
  text2: 'rgb(2, 2, 2)',
  text3: 'rgb(3, 3, 3)',
  line: 'rgb(4, 4, 4)',
  paper: 'rgb(5, 5, 5)',
  ground: 'rgb(6, 6, 6)',
  warn: 'rgb(7, 7, 7)',
  font: 'Inter',
  shades: ['rgb(8, 8, 8)'],
}

describe('configFor', () => {
  it('is strict, draws labels as SVG text, and a diagram cannot change that or the look', () => {
    const config = configFor('dark', inks, 600)
    expect(config.securityLevel).toBe('strict')
    expect(config.htmlLabels).toBe(false)
    expect(config.flowchart?.htmlLabels).toBe(false)
    expect(config.startOnLoad).toBe(false)
    for (const key of ['securityLevel', 'htmlLabels', 'themeCSS', 'themeVariables', 'theme'])
      expect(config.secure).toContain(key)
    expect(config.themeVariables).toMatchObject({
      primaryTextColor: 'rgb(1, 1, 1)',
      pie1: 'rgb(8, 8, 8)',
    })
  })

  it('keeps a gap of the ground between pie slices', () => {
    const vars = configFor('dark', inks, 600).themeVariables as Record<string, string>
    expect(vars['pieStrokeColor']).toBe(inks.ground)
    expect(vars['pieStrokeWidth']).toBe('2px')
  })
})

describe('shades', () => {
  const looks = {
    dark: ['rgb(230, 230, 231)', 'rgb(23, 23, 24)'],
    light: ['rgb(31, 31, 34)', 'rgb(250, 250, 251)'],
  } as const

  it('spaces pie slices evenly by how light they look, at least 6 L* apart, in both looks', () => {
    for (const [text, ground] of Object.values(looks)) {
      const steps = shadesOf(text, ground).map(lightness)
      expect(steps).toHaveLength(6)
      for (let i = 1; i < steps.length; i++)
        expect(Math.abs(steps[i - 1]! - steps[i]!)).toBeGreaterThan(6)
      // The strongest slice stays far enough from the text that its label reads on it.
      expect(Math.abs(lightness(text) - steps[0]!)).toBeGreaterThan(38)
    }
  })
})

describe('a mermaid block in a reply', () => {
  let page: HTMLDivElement
  let root: Root

  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.stubGlobal('IntersectionObserver', undefined)
  })

  beforeEach(() => {
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
    drawn.renders = 0
    drawn.svg = HOSTILE
  })

  afterEach(() => {
    act(() => root.unmount())
    page.remove()
  })

  const show = async (text: string, live = false) => {
    await act(async () => root.render(<Markdown text={text} live={live} />))
    // The engine loads and draws in later turns of the event loop.
    for (let i = 0; i < 5; i++) await act(async () => new Promise((done) => setTimeout(done, 0)))
  }

  it('is its source while the block still streams, and is not drawn yet', async () => {
    await show('Here:\n\n```mermaid\ngraph TD\n  A-->B', true)
    expect(page.querySelector('.yl-md__code pre')?.textContent).toContain('A-->B')
    expect(page.querySelector('.f-mermaid')).toBeNull()
    expect(drawn.renders).toBe(0)
  })

  it('is drawn once complete, cleaned, with Source and Copy in its corner', async () => {
    await show('```mermaid\ngraph TD\n  A-->Done\n```')
    const view = page.querySelector('.f-mermaid__view')!
    expect(view.querySelector('svg')).not.toBeNull()
    expect(view.innerHTML).not.toMatch(/script|onload|onclick|evil\.example|foreignObject/)
    expect((globalThis as { hit?: number }).hit).toBeUndefined()
    const pills = [...page.querySelectorAll('.f-code-pill')].map((b) => b.textContent)
    expect(pills).toEqual(['Source', 'Copy'])
    // Source shows the text as code, with a way back.
    await act(async () => (page.querySelector('.f-code-pill') as HTMLButtonElement).click())
    expect(page.querySelector('pre')?.textContent).toContain('A-->Done')
    expect([...page.querySelectorAll('.f-code-pill')].map((b) => b.textContent)).toContain(
      'Diagram',
    )
  })

  it('stays its source, quietly, when it does not parse', async () => {
    await show('```mermaid\nbroken diagram\n```')
    expect(page.querySelector('.f-mermaid')).toBeNull()
    expect(page.querySelector('pre')?.textContent).toContain('broken diagram')
    expect(page.textContent).not.toMatch(/error/i)
  })

  it('stays its source, never handed to Mermaid, when it names a picture to load', async () => {
    await show(`\`\`\`mermaid\n${LOADING[0]}\n\`\`\``)
    expect(page.querySelector('.f-mermaid')).toBeNull()
    expect(page.querySelector('pre')?.textContent).toContain('A@{ img:')
    expect(drawn.renders).toBe(0)
  })

  it('draws formulas and a diagram in the same reply', async () => {
    await loadMath()
    await show(
      "The step is $x_{n+1} = x_n - \\eta f'(x_n)$, and in full:\n\n$$\nE = mc^2\n$$\n\n```mermaid\ngraph LR\n  Step-->Next\n```\n\nDone.",
    )
    expect(page.querySelectorAll('.yl-math:not(.yl-math--source)').length).toBeGreaterThanOrEqual(2)
    expect(page.querySelector('.f-mermaid__view svg')).not.toBeNull()
    expect(page.textContent).toContain('Done.')
  })

  it('is drawn where a shape is in its place at once, under reduced motion too', async () => {
    const css = (file: string) =>
      readFileSync(
        path.join(path.dirname(fileURLToPath(import.meta.url)), '../styles', file),
        'utf8',
      )
    const sheet = document.createElement('style')
    sheet.textContent = css('tokens.css') + css('features/code.css')
    document.head.append(sheet)
    const device = (window as unknown as HappyWindow).happyDOM.settings.device
    const before = device.prefersReducedMotion
    device.prefersReducedMotion = 'reduce'
    let onDesk = ''
    let elsewhere = ''
    drawn.during = (desk) => {
      const styleIn = (parent: Element) => {
        const shape = document.createElementNS('http://www.w3.org/2000/svg', 'g')
        parent.append(shape)
        const { transitionProperty: property, transitionDuration: duration } =
          getComputedStyle(shape)
        shape.remove()
        return { property, duration }
      }
      onDesk = styleIn(desk).property
      elsewhere = styleIn(document.body).duration
    }
    try {
      await show('```mermaid\ngraph LR\n  Resize-->Rewrap\n```')
    } finally {
      drawn.during = null
      device.prefersReducedMotion = before
      sheet.remove()
    }
    // What reduced motion gives everything else: a shape measured then is not yet in its place.
    expect(elsewhere).toBe('0.01ms')
    expect(onDesk).toBe('none')
    expect(page.querySelector('.f-mermaid__view svg')).not.toBeNull()
    expect(document.querySelector('.f-mermaid-desk')).toBeNull()
  })

  /** The width the last gantt chart was drawn for. */
  const width = () =>
    (drawn.config.at(-1) as { gantt: { useWidth: number } } | undefined)?.gantt.useWidth

  it('is drawn again in the other look for the width it was first drawn for', async () => {
    const source = 'gantt\n  section Build\n  Themes : a1, 2026-12-01, 5d'
    await drawDiagram('light', source, inks, 686)
    expect(width()).toBe(686)
    // The window is narrower now.
    await drawDiagram('dark', source, inks, 374)
    expect(drawn.renders).toBe(2)
    expect(width()).toBe(686)
    // Another diagram takes the width there is.
    await drawDiagram('dark', `${source}\n  Test : after a1, 1d`, inks, 374)
    expect(width()).toBe(374)
  })

  it('is drawn for the full column while the chat has no width, then for the width there is', async () => {
    // The wide panel covers the chat: its column stays in the page, 0 px wide.
    let column = 0
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => column,
    })
    const reply = '```mermaid\ngantt\n  section Covered\n  Themes : a1, 2026-12-01, 5d\n```'
    try {
      await act(async () => setThemeChoice('light'))
      await show(reply)
      expect(drawn.renders).toBe(1)
      expect(width()).toBe(688)
      // Shown again beside the panel, and then the other look.
      column = 396
      await act(async () => setThemeChoice('dark'))
      await show(reply)
      expect(drawn.renders).toBe(2)
      expect(width()).toBe(364)
    } finally {
      if (own) Object.defineProperty(HTMLElement.prototype, 'clientWidth', own)
      else Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth')
      await act(async () => setThemeChoice('system'))
    }
  })

  it('does not keep the width of a column that is only sliding open', async () => {
    const source = 'gantt\n  section Sliding\n  Themes : a1, 2026-12-01, 5d'
    await drawDiagram('light', source, inks, 40)
    expect(width()).toBe(320)
    await drawDiagram('dark', source, inks, 686)
    expect(width()).toBe(686)
  })

  it('is drawn only once the letters it uses are loaded: its labels are measured in the app font', async () => {
    let loaded = () => {}
    const load = vi.fn(() => new Promise<void>((done) => (loaded = done)))
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } })
    try {
      await show('```mermaid\ngraph LR\n  A[\u0420\u0430\u0437\u043c\u0435\u0440]-->B\n```')
      expect(load).toHaveBeenCalledWith(
        expect.stringMatching(/^13px \S/),
        expect.stringContaining('\u0420\u0430\u0437\u043c\u0435\u0440'),
      )
      expect(drawn.renders).toBe(0)
      loaded()
      for (let i = 0; i < 5; i++) await act(async () => new Promise((done) => setTimeout(done, 0)))
      expect(drawn.renders).toBe(1)
      expect(page.querySelector('.f-mermaid__view svg')).not.toBeNull()
    } finally {
      Reflect.deleteProperty(document, 'fonts')
    }
  })

  it('leaves a plain code block with an ASCII drawing as it is', async () => {
    const ascii = '```\n+---+   +---+\n| A |-->| B |\n+---+   +---+\n```'
    await show(ascii)
    expect(page.querySelector('pre')?.textContent).toBe(
      '+---+   +---+\n| A |-->| B |\n+---+   +---+',
    )
    expect(page.querySelector('.f-mermaid')).toBeNull()
  })
})

describe('a label in a circle', () => {
  const node = (transform: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg"><g class="node mindmap-node section-root"><circle r="29"/><g class="label" transform="${transform}"><rect/><g><text y="-10"><tspan x="0">Syntax</tspan></text></g></g></g><g class="node"><path d="M0 0"/><g class="label" transform="translate(0, -8.5)"><text>Chats</text></g></g></svg>`

  it('is centred on the circle when Mermaid hands it back drawn from its first letter', () => {
    const svg = clean(node('translate(0, -8.5)'))!
    const [centre, box] = Array.from(svg.querySelectorAll('text'))
    expect(centre!.getAttribute('text-anchor')).toBe('middle')
    expect(centre!.textContent).toBe('Syntax')
    // Labels in other shapes are placed by Mermaid itself and stay as they are.
    expect(box!.hasAttribute('text-anchor')).toBe(false)
  })

  it('is left alone when Mermaid already placed it', () => {
    const svg = clean(node('translate(-20, -8.5)'))!
    expect(svg.querySelector('text')!.hasAttribute('text-anchor')).toBe(false)
  })

  it('is written in the text ink on the mindmap centre, which reads on its shade', () => {
    const text = 'rgb(230, 230, 231)'
    const config = configFor(
      'dark',
      {
        text,
        text2: 'rgb(2, 2, 2)',
        text3: 'rgb(3, 3, 3)',
        line: 'rgb(4, 4, 4)',
        paper: 'rgb(31, 31, 33)',
        ground: 'rgb(23, 23, 24)',
        warn: 'rgb(7, 7, 7)',
        font: 'Inter',
        shades: ['rgb(110, 110, 111)'],
      },
      600,
    )
    expect((config.themeVariables as Record<string, string>)['gitBranchLabel0']).toBe(text)
  })
})
