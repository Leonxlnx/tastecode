/**
 * What the page says belongs in the Mac's menu bar right now (apps/ui/src/features/menubar):
 * each menu's rows, with the key that works, what is on, and what can't be done at the moment.
 * The page knows all of that already, for its own menus; main only draws it (mac-menu.ts) and
 * says which row was picked, by its id. Rows are read here as data from a page: every length
 * and count is held, and anything that isn't a row makes the whole bar count for nothing.
 */
export const BAR_MENUS = [
  'app',
  'file',
  'edit',
  'view',
  'go',
  'chat',
  'agent',
  'window',
  'help',
] as const

export type BarMenu = (typeof BAR_MENUS)[number]

export type BarRow =
  /** A line between groups. */
  | { line: true }
  /** A small grey title over the rows that follow. */
  | { title: string }
  | {
      label: string
      /** What the page is told when it is picked; a row with rows of its own has none. */
      id?: string
      /** The key that does it, as Electron writes it ("Shift+Command+D"). */
      key?: string
      /** The name of Apple's symbol before it. */
      icon?: string
      /** Given for a row that is on or off: a check mark stands before it while it's on. */
      on?: boolean
      /** It can't be done now. */
      off?: true
      /** Its key also works while another window of the app is in front. */
      anywhere?: true
      rows?: BarRow[]
    }

export type MenuBar = Partial<Record<BarMenu, BarRow[]>>

const MOST_ROWS = 1_000
const DEEPEST = 3
const KEY =
  /^(?:(?:Command|Control|Alt|Shift)\+){1,4}(?:[A-Z0-9]|[-=[\]\\;',./`]|Plus|Tab|Space|PageUp|PageDown)$/
const ICON = /^[a-z0-9]+(?:\.[a-z0-9]+)*$/
const ROW_FIELDS = new Set(['label', 'id', 'key', 'icon', 'on', 'off', 'anywhere', 'rows'])

const isText = (value: unknown, most: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= most

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The page's menu bar, or undefined when what it sent isn't one. */
export function parseMenuBar(value: unknown): MenuBar | undefined {
  if (!isRecord(value)) return undefined
  let left = MOST_ROWS
  const rowsOf = (list: unknown, depth: number): BarRow[] | undefined => {
    if (!Array.isArray(list) || depth > DEEPEST) return undefined
    const rows: BarRow[] = []
    for (const one of list) {
      if (--left < 0) return undefined
      const row = rowOf(one, depth)
      if (!row) return undefined
      rows.push(row)
    }
    return rows
  }
  const rowOf = (one: unknown, depth: number): BarRow | undefined => {
    if (!isRecord(one)) return undefined
    const names = Object.keys(one)
    if (names.length === 1 && one['line'] === true) return { line: true }
    if (names.length === 1 && isText(one['title'], 160)) return { title: one['title'] }
    if (names.some((name) => !ROW_FIELDS.has(name))) return undefined
    const { label, id, key, icon, on, off, anywhere, rows } = one
    if (!isText(label, 160)) return undefined
    if (id !== undefined && !isText(id, 700)) return undefined
    if (key !== undefined && (typeof key !== 'string' || !KEY.test(key))) return undefined
    if (icon !== undefined && (!isText(icon, 60) || !ICON.test(icon))) return undefined
    if (on !== undefined && typeof on !== 'boolean') return undefined
    if (off !== undefined && off !== true) return undefined
    if (anywhere !== undefined && anywhere !== true) return undefined
    const inside = rows === undefined ? undefined : rowsOf(rows, depth + 1)
    if (rows !== undefined && !inside) return undefined
    // A row is picked, or it opens; one that does neither says nothing.
    if ((id === undefined) === (inside === undefined)) return undefined
    return {
      label,
      ...(id === undefined ? {} : { id }),
      ...(key === undefined ? {} : { key }),
      ...(icon === undefined ? {} : { icon }),
      ...(on === undefined ? {} : { on }),
      ...(off ? { off } : {}),
      ...(anywhere ? { anywhere } : {}),
      ...(inside ? { rows: inside } : {}),
    }
  }
  const bar: MenuBar = {}
  for (const [menu, list] of Object.entries(value)) {
    if (!(BAR_MENUS as readonly string[]).includes(menu)) return undefined
    const rows = rowsOf(list, 1)
    if (!rows) return undefined
    bar[menu as BarMenu] = rows
  }
  return bar
}

/** A question the page asks in the Mac's own sheet before it does something for good. */
export type SheetQuestion = { message: string; detail: string; verb: string }

export function parseSheetQuestion(value: unknown): SheetQuestion | undefined {
  if (!isRecord(value) || Object.keys(value).length !== 3) return undefined
  const { message, detail, verb } = value
  return isText(message, 300) && isText(detail, 600) && isText(verb, 40)
    ? { message, detail, verb }
    : undefined
}
