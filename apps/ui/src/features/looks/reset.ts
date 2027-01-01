/**
 * Settings › Appearance › Reset: everything on the page as the app came, and all of it back again
 * with Undo for as long as the page is open.
 */
import { BUILT_IN_THEME_ID } from '@harness/contracts'
import { setThemeChoice, themeChoice } from '../../theme'
import { setTint, tintNow } from '../agentset/tint'
import { backdropView, takeOut } from '../backdrop/store'
import { glassNow, setGlass } from '../glass/store'
import { DEFAULT_FACE, face, sameFace, setFace } from '../home/face'
import { codeFont, setCodeFont } from '../reading/codeFont'
import { readSize, setReadSize } from '../reading/size'
import { restoreSelection, themesView } from '../themes/store'

/**
 * What the app comes with; a drawing, words or a picture somebody brought stay theirs and are only not
 * shown.
 */
const FACE = { ...DEFAULT_FACE }

export function isFirst(): boolean {
  const { selection } = themesView()
  return (
    themeChoice() === 'system' &&
    selection.dark === BUILT_IN_THEME_ID &&
    selection.light === BUILT_IN_THEME_ID &&
    tintNow() === 'violet' &&
    readSize() === 'medium' &&
    codeFont() === '' &&
    sameFace({ ...face(), drawing: '', words: [] }, FACE) &&
    !backdropView().backdrop &&
    !glassNow().on
  )
}

/** Puts everything back and answers how to undo it. */
export async function resetAppearance(): Promise<() => void> {
  const before = {
    selection: themesView().selection,
    choice: themeChoice(),
    tint: tintNow(),
    read: readSize(),
    font: codeFont(),
    face: face(),
    glass: glassNow().on,
  }
  const picture = takeOut()
  const { drawing, words } = before.face
  if (before.glass) void setGlass(false)
  setTint('violet')
  setReadSize('medium')
  setCodeFont('')
  setFace({ ...FACE, drawing, words })
  await restoreSelection({ follow: 'system', dark: BUILT_IN_THEME_ID, light: BUILT_IN_THEME_ID })
  return () => {
    picture?.()
    if (before.glass) void setGlass(true)
    setTint(before.tint)
    setReadSize(before.read)
    setCodeFont(before.font)
    setFace(before.face)
    void restoreSelection(before.selection).catch(() => setThemeChoice(before.choice))
  }
}
