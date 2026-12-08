/** The renderer argument that tells the preload to expose the interface's own bridge as well. */
export const LUNERI_ARGUMENT = '--tastecode-ui=luneri'

export function isLuneriArgument(argv: readonly string[]): boolean {
  return argv.includes(LUNERI_ARGUMENT)
}
