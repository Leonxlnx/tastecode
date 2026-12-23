/**
 * Every custom property the interface's stylesheets give an element, worked out from the files as
 * the browser does it: which rules match, by specificity, then by order. For the tests that hold
 * the built-in look to its values and a theme to covering all of them.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export type Look = 'light' | 'dark'
/** Where a token is read: the page's root, the app's shell, a menu over it, the prompt bar. */
export const SCOPES = ['root', 'shell', 'menu', 'prompt'] as const
export type Scope = (typeof SCOPES)[number]

// Not `new URL(...)`: in a test's page that is the page's own URL class.
const STYLES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'styles')
/** In the order main.tsx and the pages load them; the rest follow by name. */
const FIRST = [
  'tokens.css',
  'desktop.css',
  'effort.css',
  'new-design.css',
  'panel.css',
  'chat.css',
  'swap-text.css',
]

export type Rule = { selector: string; order: number; tokens: Map<string, string>; file: string }

export function styleFiles(): { name: string; css: string }[] {
  const features = readdirSync(path.join(STYLES, 'features'))
    .filter((name) => name.endsWith('.css') && name !== 'onboard.css')
    .toSorted()
    .map((name) => path.join('features', name))
  return [...FIRST, ...features].map((name) => ({
    name: name.replaceAll('\\', '/'),
    css: readFileSync(path.join(STYLES, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ''),
  }))
}

/** The rules that set a custom property; what sits in a media query is left out. */
export function tokenRules(sheets: readonly { name: string; css: string }[]): Rule[] {
  const rules: Rule[] = []
  for (const { name, css } of sheets) {
    const stack: string[] = []
    let text = ''
    let rule: Rule | undefined
    let quote = ''
    let depth = 0
    const declaration = () => {
      const match = /^\s*(--[\w-]+)\s*:\s*([\s\S]*)$/.exec(text)
      text = ''
      if (!match || !rule) return
      if (stack.some((at) => /^@(media|container|keyframes)/.test(at))) return
      rule.tokens.set(match[1]!, match[2]!.replace(/\s+/g, ' ').trim())
    }
    for (const ch of css) {
      if (quote) {
        text += ch
        if (ch === quote) quote = ''
      } else if (ch === '"' || ch === "'") {
        quote = ch
        text += ch
      } else if (ch === '(' || ch === ')') {
        depth += ch === '(' ? 1 : -1
        text += ch
      } else if (depth > 0) text += ch
      else if (ch === '{') {
        const selector = text.replace(/\s+/g, ' ').trim()
        stack.push(selector)
        text = ''
        rule = { selector, order: rules.length, tokens: new Map(), file: name }
        if (!selector.startsWith('@')) rules.push(rule)
      } else if (ch === '}') {
        declaration()
        stack.pop()
        rule = undefined
      } else if (ch === ';') declaration()
      else text += ch
    }
  }
  return rules.filter((one) => one.tokens.size > 0)
}

/** A value as it is with no theme on the page: `var(--th-line, #ccc)` is `#ccc`. */
export function withoutTheme(value: string): string {
  const at = value.indexOf('var(--th-')
  if (at < 0) return value
  let depth = 1
  let end = at + 4
  for (; depth > 0 && end < value.length; end += 1)
    depth += value[end] === '(' ? 1 : value[end] === ')' ? -1 : 0
  const own = value.slice(value.indexOf(',', at) + 1, end - 1).trim()
  return withoutTheme(value.slice(0, at) + own + value.slice(end))
}

const splitList = (list: string): string[] => {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === '(' || list[i] === '[') depth += 1
    else if (list[i] === ')' || list[i] === ']') depth -= 1
    else if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(from, i).trim())
      from = i + 1
    }
  }
  return [...parts, list.slice(from).trim()]
}

/** Specificity of one selector as a number (classes and attributes, then elements). */
export function specificity(selector: string): number {
  let rest = selector
  let total = 0
  for (;;) {
    const at = /:(is|where|not|has)\(/.exec(rest)
    if (!at) break
    let depth = 1
    let end = at.index + at[0].length
    while (end < rest.length && depth > 0) {
      if (rest[end] === '(') depth += 1
      else if (rest[end] === ')') depth -= 1
      end += 1
    }
    const inner = rest.slice(at.index + at[0].length, end - 1)
    if (at[1] !== 'where') total += Math.max(...splitList(inner).map(specificity))
    rest = `${rest.slice(0, at.index)} ${rest.slice(end)}`
  }
  total += (rest.match(/::[\w-]+/g)?.length ?? 0) + (/(^|[\s>+~])[a-z][\w-]*/i.test(rest) ? 1 : 0)
  rest = rest.replace(/::[\w-]+/g, '')
  return total + 1000 * (rest.match(/\.[\w-]+|\[[^\]]*\]|:[\w-]+/g)?.length ?? 0)
}

/** The page's elements a token is read on. */
export function scopeElements(document: Document, look: Look): Record<Scope, Element> {
  const root = document.documentElement
  root.dataset['theme'] = look
  root.dataset['material'] = 'none'
  root.dataset['platform'] = 'win32'
  document.body.innerHTML =
    '<div class="nd"><div class="yl-dd"></div><div class="yl-chat"></div></div>'
  const one = (selector: string) => document.querySelector(selector)!
  return { root, shell: one('.nd'), menu: one('.yl-dd'), prompt: one('.yl-chat') }
}

/** The tokens each scope sets itself (what it inherits is under the scope that set it). */
export function tokensNow(
  document: Document,
  look: Look,
  rules: readonly Rule[],
): Record<Scope, Record<string, string>> {
  const elements = scopeElements(document, look)
  const out = {} as Record<Scope, Record<string, string>>
  for (const scope of SCOPES) {
    const won = new Map<string, { weight: number; order: number; value: string }>()
    for (const rule of rules) {
      if (/::(before|after)/.test(rule.selector)) continue
      const weights = splitList(rule.selector)
        .filter((selector) => {
          try {
            return elements[scope].matches(selector)
          } catch {
            return false
          }
        })
        .map(specificity)
      if (weights.length === 0) continue
      const weight = Math.max(...weights)
      for (const [token, value] of rule.tokens) {
        const before = won.get(token)
        if (
          before &&
          (before.weight > weight || (before.weight === weight && before.order > rule.order))
        )
          continue
        won.set(token, { weight, order: rule.order, value })
      }
    }
    out[scope] = Object.fromEntries(
      [...won].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([token, { value }]) => [token, value]),
    )
  }
  return out
}
