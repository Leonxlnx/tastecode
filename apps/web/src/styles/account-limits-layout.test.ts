import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('./account-limits.css', import.meta.url), 'utf8')
const cardCss = readFileSync(new URL('./account-card.css', import.meta.url), 'utf8')

function rule(selector: string, sheet = css): string | undefined {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return sheet.match(new RegExp(`(?:^|\\n)${escaped} \\{(?<body>[\\s\\S]*?)\\n\\}`))?.groups?.[
    'body'
  ]
}

describe('account limits layout', () => {
  it('sets the limits in one soft scrolling well instead of ruled sections', () => {
    const usage = rule('.account-menu__usage', cardCss)
    expect(usage).toContain('gap: 14px')
    expect(usage).toContain('font-size: var(--t-xs)')
    expect(usage).toContain('border-radius: var(--r-lg)')
    expect(usage).toContain('background: color-mix(in srgb, var(--text) 4%, var(--menu-bg))')
    // However many accounts, the well never takes more than half the window;
    // a longer list scrolls inside and fades at its bottom while rows wait.
    expect(usage).toContain('max-height: 50vh')
    expect(usage).toContain('animation-timeline: scroll(self)')
    expect(usage).toContain('flex: 0 1 auto')
    expect(usage).toContain('overflow-y: auto')
    expect(usage).toContain('overscroll-behavior: contain')
    expect(usage).toContain('min-height: 0')
    expect(rule('.account-menu__usage:focus-visible', cardCss)).toContain(
      'outline: var(--focus-ring)',
    )
    // No hard rules between providers or under the list.
    expect(css).not.toMatch(/border-(?:top|bottom): 1px solid/)
    expect(css).not.toContain('.account-menu__source + .account-menu__source')
    expect(css).not.toContain('.account-menu__usage-head')
    expect(css).not.toContain('.account-menu__usage-reveal')
  })

  it('keeps a failed source calm: a muted status and a text Retry, no alert colour', () => {
    expect(css).not.toContain('.account-menu__usage-error')
    const status = rule('.account-menu__source-status')
    expect(status).toContain('color: var(--text-3)')
    expect(status).toContain('text-overflow: ellipsis')
    // It takes the room the name leaves, so it shortens before the name does.
    expect(status).toContain('flex: 1 1 0')
    const retry = rule('.account-menu__retry')
    expect(retry).toContain('background: none')
    expect(retry).toContain('border: 0')
    expect(retry).toContain('color: var(--text-2)')
    expect(retry).not.toContain('--error')
    expect(status).not.toContain('--error')
    expect(css).toMatch(
      /\.account-menu__retry:focus-visible,\s*\.account-menu__limit-btn:focus-visible \{\s*outline: var\(--focus-ring\);\s*outline-offset: var\(--focus-ring-offset\);/s,
    )
  })

  it('draws each bar as one quiet fill, red only when nearly spent, with the number in text ink', () => {
    expect(rule('.account-menu__source')).toContain('gap: 8px')
    expect(rule('.account-menu__limit')).toContain('gap: 5px')
    const bar = rule('.account-menu__limit-bar')
    expect(bar).toContain('height: 4px')
    // A closed account line's bars are the thin 3px kind, so a row stays one line.
    expect(rule('.account-menu__account-gauge')).toContain('height: 3px')
    expect(bar).toContain('border-radius: var(--r-pill)')
    const fill = rule('.account-menu__limit-bar > span')
    // A red-to-green gradient read as noise; the fill matches the card's meter.
    // The only gradient is the scroll fade's mask, never a fill.
    expect(css.replace(/mask-image: linear-gradient\([^;]*\);/g, '')).not.toContain('gradient')
    expect(fill).toContain('background: color-mix(in srgb, var(--text) 52%, transparent)')
    expect(rule('.account-menu__account-gauge > span')).toContain(
      'background: color-mix(in srgb, var(--text) 52%, transparent)',
    )
    expect(css).toMatch(
      /\.account-menu__limit\[data-low\] \.account-menu__limit-bar > span:not\(\.account-menu__limit-pace\),\s*\.account-menu__account-gauge\[data-low\] > span \{\s*background: var\(--error\);/,
    )
    expect(fill).toContain('clip-path: inset(0 calc((1 - var(--limit-fill)) * 100%) 0 0')
    expect(rule('.account-menu__limit[data-gauge]')).toContain('--limit-fill: var(--left)')
    expect(rule('.account-menu__limit-value')).toContain('color: var(--text)')
    expect(css).not.toContain('[data-gauge] .account-menu__limit-value')
    expect(css).toMatch(/@property --limit-fill \{[^}]*syntax: '<number>';/s)
    // Neither the colour nor the fill motion is a hard-coded value.
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  })

  it('closes a source to its heading and one line, the bar between label and value', () => {
    // Closer than an open source's rows, so the closed popup stays short.
    expect(rule('.account-menu__source.is-closed')).toContain('gap: 4px')
    expect(rule('.account-menu__source-body')).toContain('gap: 8px')
    const toggle = rule('.account-menu__source-toggle')
    expect(toggle).toContain('background: none')
    expect(toggle).toContain('cursor: pointer')
    expect(rule('.account-menu__source-toggle:hover')).toContain('background: var(--menu-hover)')
    expect(rule('.account-menu__source-toggle:focus-visible')).toContain(
      'outline: var(--focus-ring)',
    )
    expect(
      rule(".account-menu__source-toggle[aria-expanded='true'] > .account-menu__source-chevron"),
    ).toContain('rotate: 90deg')
    // The inline bar is the same 4px bar, short, and gives way before the label.
    const bar = rule('.account-menu__limit.is-inline .account-menu__limit-bar')
    expect(bar).toContain('flex: 0 100 48px')
    expect(bar).toContain('min-width: 24px')
    expect(rule('.account-menu__limit.is-inline .account-menu__limit-label')).toContain(
      'text-overflow: ellipsis',
    )
    expect(css).toMatch(
      /\.account-menu__account-line > \.account-menu__chevron,\s*\.account-menu__source \.account-menu__source-chevron \{\s*transition: none;/,
    )
  })

  it('lines compact rows up on one edge and one set of columns, with no wash or chevron at rest', () => {
    // The pool is the accounts' total on their edge, not a second raised wash in the well.
    const pool = rule('.account-menu__pool')
    expect(pool).toContain('padding-left: 19px')
    expect(pool).not.toContain('background')
    // A chevron (12px) and its gap reach the provider name's edge (13px mark, 6px gap).
    expect(rule('.account-menu__account-line')).toContain('gap: 7px')
    expect(rule('.account-menu__account-body')).toContain('padding-left: 19px')
    // Chevrons show on hover, on focus and on an open line only.
    expect(rule('.account-menu__account-line > .account-menu__chevron')).toContain('opacity: 0')
    expect(
      rule(
        ".account-menu__account-line:is(:hover, :focus-visible, [aria-expanded='true'])\n  > .account-menu__chevron",
      ),
    ).toContain('opacity: 1')
    // "100%" fits the value column, so every bar starts on the same column.
    expect(rule('.account-menu__account-value')).toContain('min-width: 2.9em')
    expect(rule('.account-menu__account-value.is-text')).toContain('min-width: calc(2.9em + 38px)')
    expect(rule('.account-menu__glance')).toContain('gap: 10px')
  })

  it('fills every gauge at once when the popup opens, and not at all with reduced motion', () => {
    const gauge = rule('.account-menu__limit[data-gauge]')
    expect(gauge).toContain('animation: account-limit-fill 520ms var(--ease-out) both')
    expect(rule('.account-menu__account-gauge')).toContain(
      'animation: account-limit-fill 520ms var(--ease-out) both',
    )
    // Bars filling one row after another read as a cascade; no delay, no overshoot.
    expect(css).not.toContain('animation-delay')
    expect(css).not.toContain('--order')
    expect(css).not.toContain('--ease-overshoot')
    expect(css).toMatch(/@keyframes account-limit-fill \{\s*from \{\s*--limit-fill: 0;/)
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.account-menu__limit\[data-gauge\] \{\s*animation: none;\s*transition: none;/,
    )
    // The even-pace mark is a neutral hairline, never a second bar or an alert.
    const pace = rule('.account-menu__limit-bar > .account-menu__limit-pace')
    expect(pace).toContain('width: 1px')
    expect(pace).toContain('pointer-events: none')
    expect(pace).not.toContain('--error')
    expect(pace).toContain('clip-path: none')
  })
})
