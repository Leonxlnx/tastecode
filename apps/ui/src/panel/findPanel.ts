/**
 * The code view's find bar (Files), drawn the app's way instead of CodeMirror's default panel:
 * one quiet row with the field, how many matches, previous and next, three small toggles (case,
 * whole word, pattern) and close; Replace unfolds a second row on demand. CodeMirror's search
 * state stays the source of truth (`setSearchQuery`), so its keys (Enter, Shift+Enter, Mod-g,
 * Escape) and match highlighting work as before.
 */
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  replaceAll,
  replaceNext,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search'
import type { EditorView, Panel, ViewUpdate } from '@codemirror/view'

const SVG = 'http://www.w3.org/2000/svg'

/** A one-colour 16px icon from path data (the app's icons are filled shapes of this size). */
function icon(d: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 16 16')
  svg.setAttribute('aria-hidden', 'true')
  svg.classList.add('nd-icon')
  const path = document.createElementNS(SVG, 'path')
  path.setAttribute('d', d)
  path.setAttribute('fill', 'none')
  path.setAttribute('stroke', 'currentColor')
  path.setAttribute('stroke-width', '1.6')
  path.setAttribute('stroke-linecap', 'round')
  path.setAttribute('stroke-linejoin', 'round')
  svg.append(path)
  return svg
}

const UP = 'M4 10l4-4 4 4'
const DOWN = 'M4 6l4 4 4-4'
const CLOSE = 'M4.5 4.5l7 7m0-7l-7 7'

function button(label: string, content: Node | string, className = 'yl-edfind__btn') {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = className
  b.title = label
  b.setAttribute('aria-label', label)
  b.append(content)
  return b
}

function field(placeholder: string, main = false) {
  const input = document.createElement('input')
  input.className = 'yl-edfind__field'
  input.placeholder = placeholder
  input.setAttribute('aria-label', placeholder)
  input.spellcheck = false
  // CodeMirror focuses the element marked main-field when the panel opens (Mod-f).
  if (main) input.setAttribute('main-field', 'true')
  return input
}

/** How many matches the query has (capped, so a huge file never stalls the bar). */
function countMatches(view: EditorView, query: SearchQuery): string {
  if (!query.valid || !query.search) return ''
  const cursor = query.getCursor(view.state)
  let n = 0
  for (let step = cursor.next(); !step.done && n < 1000; step = cursor.next()) n++
  return n === 0 ? 'No results' : n >= 1000 ? '999+' : String(n)
}

export function findPanel(view: EditorView): Panel {
  const dom = document.createElement('div')
  dom.className = 'yl-edfind'
  const top = document.createElement('div')
  top.className = 'yl-edfind__row'
  const find = field('Find', true)
  const count = document.createElement('span')
  count.className = 'yl-edfind__count'
  const previous = button('Previous match (Shift Enter)', icon(UP))
  const next = button('Next match (Enter)', icon(DOWN))
  const toggle = (label: string, text: string) => {
    const b = button(label, text, 'yl-edfind__toggle')
    b.setAttribute('aria-pressed', 'false')
    return b
  }
  const caseToggle = toggle('Match case', 'Aa')
  const wordToggle = toggle('Whole word', 'ab')
  const patternToggle = toggle('Regular expression', '.*')
  const replaceToggle = toggle('Replace', 'Replace')
  replaceToggle.classList.add('yl-edfind__more')
  const close = button('Close (Esc)', icon(CLOSE))
  // Nothing to replace in a text that can only be read (one too long to edit).
  const reads = view.state.readOnly
  top.append(
    find,
    count,
    previous,
    next,
    caseToggle,
    wordToggle,
    patternToggle,
    ...(reads ? [] : [replaceToggle]),
    close,
  )

  const bottom = document.createElement('div')
  bottom.className = 'yl-edfind__row'
  bottom.hidden = true
  const replace = field('Replace with')
  const one = button('Replace this match', 'Replace', 'yl-edfind__action')
  const all = button('Replace every match', 'All', 'yl-edfind__action')
  bottom.append(replace, one, all)
  dom.append(top, ...(reads ? [] : [bottom]))

  const pressed = (b: HTMLButtonElement) => b.getAttribute('aria-pressed') === 'true'
  const show = (query: SearchQuery) => {
    if (find.value !== query.search) find.value = query.search
    if (replace.value !== query.replace) replace.value = query.replace
    caseToggle.setAttribute('aria-pressed', String(query.caseSensitive))
    wordToggle.setAttribute('aria-pressed', String(query.wholeWord))
    patternToggle.setAttribute('aria-pressed', String(query.regexp))
    count.textContent = countMatches(view, query)
    if (count.textContent === 'No results') dom.dataset['none'] = ''
    else delete dom.dataset['none']
  }
  const commit = () =>
    view.dispatch({
      effects: setSearchQuery.of(
        new SearchQuery({
          search: find.value,
          replace: replace.value,
          caseSensitive: pressed(caseToggle),
          wholeWord: pressed(wordToggle),
          regexp: pressed(patternToggle),
        }),
      ),
    })
  const flip = (b: HTMLButtonElement) => () => {
    b.setAttribute('aria-pressed', String(!pressed(b)))
    commit()
  }

  find.addEventListener('input', commit)
  replace.addEventListener('input', commit)
  caseToggle.addEventListener('click', flip(caseToggle))
  wordToggle.addEventListener('click', flip(wordToggle))
  patternToggle.addEventListener('click', flip(patternToggle))
  replaceToggle.addEventListener('click', () => {
    const open = !pressed(replaceToggle)
    replaceToggle.setAttribute('aria-pressed', String(open))
    bottom.hidden = !open
    if (open) replace.focus()
  })
  previous.addEventListener('click', () => findPrevious(view))
  next.addEventListener('click', () => findNext(view))
  one.addEventListener('click', () => replaceNext(view))
  all.addEventListener('click', () => replaceAll(view))
  close.addEventListener('click', () => {
    closeSearchPanel(view)
    view.focus()
  })
  const keys = (target: HTMLInputElement, onEnter: (shift: boolean) => void) =>
    target.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        onEnter(e.shiftKey)
      } else if (e.key === 'Escape') {
        e.preventDefault()
        closeSearchPanel(view)
        view.focus()
      }
    })
  keys(find, (shift) => (shift ? findPrevious(view) : findNext(view)))
  keys(replace, () => replaceNext(view))

  show(getSearchQuery(view.state))
  return {
    dom,
    top: true,
    mount() {
      find.focus()
      find.select()
    },
    update(update: ViewUpdate) {
      const now = getSearchQuery(update.state)
      if (!now.eq(getSearchQuery(update.startState)) || update.docChanged) show(now)
    },
  }
}
