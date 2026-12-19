/**
 * The page's side of the agent tools `app_read` and `app_change` (engine/lib/app-control.ts): it
 * reads and sets the four look and comfort settings the contract allows, nothing else. A change
 * says its value before, so its step in the chat can offer Undo (`undoAppSetting`).
 */
import type { AppCommand, AppResult, AppSettingChange, AppSettingState } from '@harness/contracts'
import { answerAppCommands } from '../../engine/lib/app-control'
import {
  notifyLevel,
  setBullets,
  setNotifyLevel,
  setWhileWorking,
  whileWorking,
} from '../../chat/store'
import { setThemeChoice, themeChoice } from '../../theme'

const FORMAT_KEY = 'yolren.chat.bullets'
const bulletsOn = () => localStorage.getItem(FORMAT_KEY) !== 'off'

function settings(): AppSettingState[] {
  return [
    { key: 'theme', value: themeChoice(), allowed: ['system', 'light', 'dark'] },
    { key: 'notifications', value: notifyLevel(), allowed: ['all', 'needs-you', 'off'] },
    { key: 'bulletLists', value: bulletsOn(), allowed: [true, false] },
    { key: 'whileWorking', value: whileWorking(), allowed: ['queue', 'now'] },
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
    case 'notifications': {
      const before = notifyLevel()
      setNotifyLevel(change.value)
      return { before }
    }
    case 'bulletLists': {
      const before = bulletsOn()
      setBullets(change.value)
      return { before }
    }
    case 'whileWorking': {
      const before = whileWorking()
      setWhileWorking(change.value)
      return { before }
    }
  }
}

/** Undo on a change's step: puts the value before back, through the same closed list. */
export function undoAppSetting(key: string, value: string | boolean): boolean {
  // Checked as a change of its own: a step whose words were altered cannot set anything else.
  const change = { key, value } as AppSettingChange
  const allowed = settings().find((one) => one.key === key)?.allowed ?? []
  if (!allowed.includes(value)) return false
  applyAppSetting(change)
  return true
}

/** What is in front, in a word; never a chat's title or content. */
function page(): string {
  const tab = document.querySelector('[role=tab][aria-selected=true]')
  const name = (tab?.textContent ?? '').trim()
  return name === 'Settings' ? 'settings' : name === 'Waiting' ? 'waiting' : 'chat'
}

export function answer(command: AppCommand, context: { chatShown: boolean }): AppResult {
  if (command.action === 'read')
    return {
      commandId: command.commandId,
      ok: true,
      state: { settings: settings(), page: page(), chatShown: context.chatShown },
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
