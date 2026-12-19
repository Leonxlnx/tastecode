/**
 * When an open limit-reset dialog's account has its limits read again. Claude Code stays open
 * after its dialog until the person quits it, so a reset spent there is read while it runs; but
 * not forever: every 15 s for its first two minutes, then once a minute, and not at all once it
 * has printed nothing for ten minutes (a session left open asks the usage service nothing).
 */
export type ResetReread = {
  /** Between reads while the dialog is new. */
  firstMs: number
  /** How long the dialog counts as new. */
  firstForMs: number
  /** Between reads after that. */
  laterMs: number
  /** No reads once it has printed nothing for this long. */
  quietMs: number
}

export const RESET_REREAD: ResetReread = {
  firstMs: 15_000,
  firstForMs: 120_000,
  laterMs: 60_000,
  quietMs: 600_000,
}

export type ResetWatch = {
  /** When the dialog opened. */
  openedAt: number
  /** When its account's limits were last read (its opening counts as one). */
  readAt: number
  /** When it last printed something new. */
  outputAt: number
}

/** Whether the account's limits are due to be read again now. */
export function resetRereadDue(
  watch: ResetWatch,
  now: number,
  rules: ResetReread = RESET_REREAD,
): boolean {
  if (now - watch.outputAt >= rules.quietMs) return false
  const every = now - watch.openedAt < rules.firstForMs ? rules.firstMs : rules.laterMs
  return now - watch.readAt >= every
}
