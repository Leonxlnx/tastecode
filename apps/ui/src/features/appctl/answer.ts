/**
 * The page's side of the agent tools `app_read`, `app_change` and `theme_use`
 * (engine/lib/app-control.ts): it reads four look and comfort settings, sets the two the contract
 * allows (theme, bullet lists) and turns to a theme of the themes folder, nothing else. A change
 * says what was before it, so its step in the chat can offer Undo (`undoAppSetting`).
 */
import {
  THEME_LOOKS,
  ThemeSelectionSchema,
  type AppCommand,
  type AppResult,
  type AppSettingChange,
  type AppSettingState,
  type ThemeLook,
  type ThemeSelection,
} from '@harness/contracts'
import { answerAppCommands } from '../../engine/lib/app-control'
import { notifyLevel, setBullets, whileWorking } from '../../chat/store'
import { setThemeChoice, shownLook, themeChoice } from '../../theme'
import { missingFonts } from '../themes/fonts'
import { chooseTheme, restoreSelection, themeById, themesView } from '../themes/store'
import { WAITING_WORDS } from '../waiting/items'

const FORMAT_KEY = 'yolren.chat.bullets'
const bulletsOn = () => localStorage.getItem(FORMAT_KEY) !== 'off'

function settings(): AppSettingState[] {
  return [
    { key: 'theme', changeable: true, value: themeChoice(), allowed: ['system', 'light', 'dark'] },
    {
      key: 'notifications',
      changeable: false,
      value: notifyLevel(),
      allowed: ['all', 'needs-you', 'off'],
    },
    { key: 'bulletLists', changeable: true, value: bulletsOn(), allowed: [true, false] },
    { key: 'whileWorking', changeable: false, value: whileWorking(), allowed: ['queue', 'now'] },
  ]
}

/** Sets one allowed setting and says what it was. */
export function applyAppSetting(change: AppSettingChange): { before: string | boolean } {
  switch (change.key) {
    case 'theme': {
      const before = themeChoice()
      setThemeChoice(change.value)
      return { before }
    }
    case 'bulletLists': {
      const before = bulletsOn()
      setBullets(change.value)
      return { before }
    }
  }
}

/**
 * Uses a theme, and says what only a window can find wrong with it: a font this computer does not
 * have, a wallpaper program its graphics card does not build.
 */
async function useTheme(id: string, look: ThemeLook | undefined, show: boolean) {
  const before = themesView().selection
  const after = await chooseTheme(id, { look, show })
  const theme = await themeById(id)
  if (!theme) return { before, after }
  const { tryWallpaper } = await import('../themes/wallpaper')
  const looks = THEME_LOOKS.filter((one) => after[one] === id && theme.sides[one])
  const problems = [...missingFonts(theme)]
  // One after the other: a program is never tried beside another.
  for (const one of looks)
    for (const problem of await tryWallpaper(theme, one))
      if (!problems.some((had) => JSON.stringify(had) === JSON.stringify(problem)))
        problems.push(problem)
  return { before, after, problems: problems.slice(0, 20) }
}

const selectionIn = (value: string | boolean): ThemeSelection | undefined => {
  try {
    return ThemeSelectionSchema.safeParse(JSON.parse(String(value))).data
  } catch {
    return undefined
  }
}

/** Undo on a change's step: puts the value before back, through the same closed list. */
export function undoAppSetting(key: string, value: string | boolean): boolean {
  if (key === 'themes') {
    const before = selectionIn(value)
    if (before) void restoreSelection(before)
    return before !== undefined
  }
  // Checked as a change of its own: a step whose words were altered cannot set anything else.
  const change = { key, value } as AppSettingChange
  const setting = settings().find((one) => one.key === key && one.changeable)
  const allowed = setting?.allowed ?? []
  if (!allowed.includes(value)) return false
  applyAppSetting(change)
  return true
}

/** What is in front, in a word; never a chat's title or content. */
function page(): string {
  const tab = document.querySelector('[role=tab][aria-selected=true]')
  const name = (tab?.textContent ?? '').trim()
  return name === 'Settings' ? 'settings' : name === WAITING_WORDS.title ? 'waiting' : 'chat'
}

export async function answer(
  command: AppCommand,
  context: { chatShown: boolean },
): Promise<AppResult> {
  if (command.action === 'read')
    return {
      commandId: command.commandId,
      ok: true,
      state: {
        settings: settings(),
        page: page(),
        chatShown: context.chatShown,
        themes: { ...themesView().selection, shown: shownLook() },
      },
    }
  if (command.action === 'theme')
    return {
      commandId: command.commandId,
      ok: true,
      used: await useTheme(command.theme, command.look, command.show),
    }
  const { before } = applyAppSetting(command.change)
  return {
    commandId: command.commandId,
    ok: true,
    changed: { key: command.change.key, before, after: command.change.value },
  }
}

/** The main window answers; a popped-out Side chat window leaves it to the main one. */
export function startAppAnswers(): () => void {
  return answerAppCommands(answer)
}
