import { AppCommandSchema, type AppCommand, type AppResult } from '@harness/contracts'

/**
 * The agent tools `app_read`, `app_change`, `theme_use` and `ping_user` end in a window: the server
 * sends `app.command`, the window answers it. The page registers what answers
 * (features/appctl); the engine hands each command over and sends the answer back. Until a page
 * answers, the window does not say it can (`clientCapabilities`), so the server never waits on a
 * window that cannot.
 */
export type AppAnswerer = (
  command: AppCommand,
  context: { chatShown: boolean },
) => AppResult | Promise<AppResult>

let answerer: AppAnswerer | undefined
const listeners = new Set<() => void>()

export function answerAppCommands(next: AppAnswerer): () => void {
  answerer = next
  for (const listener of listeners) listener()
  return () => {
    if (answerer !== next) return
    answerer = undefined
    for (const listener of listeners) listener()
  }
}

export const appCommandsAnswered = (): boolean => answerer !== undefined

/** Told when a page starts or stops answering. */
export function onAppAnswerer(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** One command, checked again against the closed list of the contract, answered or refused. */
export async function runAppCommand(
  raw: unknown,
  context: { chatShown: boolean },
): Promise<AppResult | undefined> {
  const parsed = AppCommandSchema.safeParse(raw)
  const commandId =
    typeof raw === 'object' &&
    raw !== null &&
    typeof (raw as { commandId?: unknown }).commandId === 'string'
      ? (raw as { commandId: string }).commandId
      : undefined
  if (!parsed.success)
    return commandId
      ? { commandId, ok: false, error: 'This window refuses that setting.' }
      : undefined
  if (!answerer)
    return { commandId: parsed.data.commandId, ok: false, error: 'This window cannot answer yet.' }
  try {
    return await answerer(parsed.data, context)
  } catch {
    return { commandId: parsed.data.commandId, ok: false, error: 'The window could not do it.' }
  }
}
