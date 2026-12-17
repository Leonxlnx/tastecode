/**
 * TasteCode's helpers for the shell's global keys (pages/NewDesign.tsx), kept out of the
 * designer's file so they can be tested on their own.
 */

/**
 * The section Settings opens on: the one asked for, else General when it is opened anew;
 * `undefined` keeps the section it is showing (asked again while open, with no section).
 */
export function settingsSectionFor<T extends string>(
  asked: T | undefined,
  open: boolean,
  start: T,
): T | undefined {
  if (asked) return asked
  return open ? undefined : start
}
