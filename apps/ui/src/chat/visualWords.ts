/** The words and numbers in a visual's data. No React: the phone reads visuals with these too.
    Numbers as the app's own words say them: on a German computer 1284 was "1.284". */
const compact = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1, notation: 'compact' })
const plain = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })

export const number = (n: number, unit = '') => {
  const big = Math.abs(n) >= 10_000
  const shown = big ? compact.format(n) : plain.format(n)
  if (!unit) return shown
  return !big && /^[%a-zµ]/i.test(unit) && unit.length <= 3 ? `${shown}${unit}` : `${shown} ${unit}`
}

export const words = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(words).filter(Boolean).join(', ')
  if (typeof value === 'object') return Object.values(value).map(words).filter(Boolean).join(', ')
  return String(value)
}

export const toNumber = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || !value.trim()) return null
  const n = Number(value.trim().replace(/[\s_]/g, ''))
  return Number.isFinite(n) ? n : null
}

export const lookup = (map: Record<string, string>, key: unknown) => {
  const at = words(key).trim().toLowerCase()
  return Object.hasOwn(map, at) ? map[at] : undefined
}

export const pairs = (items: unknown) =>
  (Array.isArray(items) ? items : []).flatMap((item): [string, number][] => {
    if (!Array.isArray(item)) return []
    const n = toNumber(item[1])
    return n === null ? [] : [[words(item[0]), n]]
  })
