/**
 * Which interface the desktop shell opens. The designer's interface (apps/ui, "luneri") is
 * the default; `TASTECODE_CLASSIC_UI=1` brings back the classic renderer (apps/web) with
 * today's window, as a rollback that nothing in the interface mentions.
 */
export type InterfaceMode = 'luneri' | 'classic'

export function interfaceMode(env: NodeJS.ProcessEnv): InterfaceMode {
  return env['TASTECODE_CLASSIC_UI'] === '1' ? 'classic' : 'luneri'
}

/** The renderer argument that tells the preload to expose the luneri bridge as well. */
export const LUNERI_ARGUMENT = '--tastecode-ui=luneri'

export function isLuneriArgument(argv: readonly string[]): boolean {
  return argv.includes(LUNERI_ARGUMENT)
}

/** The workspace folder (apps/<name>) and resources folder each interface is built into. */
export function rendererFolder(mode: InterfaceMode): 'ui' | 'web' {
  return mode === 'luneri' ? 'ui' : 'web'
}
