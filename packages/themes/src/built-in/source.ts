/** A theme that ships with the app: what its file would hold, and its wallpaper program. */
export type BuiltInSource = {
  source: Record<string, unknown>
  program: string
}

/** The colours of New chat's bands, from the one at the prompt bar outwards, and their light. */
export const bands = (colours: readonly [string, string, string, string, string, string]) => ({
  'band-1': colours[0],
  'band-2': colours[1],
  'band-3': colours[2],
  'band-4': colours[3],
  'band-5': colours[4],
  'band-light': colours[5],
})
