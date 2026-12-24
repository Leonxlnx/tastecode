/**
 * TasteCode's: how far Settings was scrolled, kept while the app runs. Settings is hidden while
 * another tab is up and drawn afresh once its tab was closed (pages/NewDesign.tsx), so a page
 * left and come back to would start at its top. Only the last place is kept: the section it was in and the ask (`run`, see
 * pages/NewDesign.tsx) it was shown for. A place that names a section on purpose is a new ask
 * and starts at the top; a new start of the app keeps nothing.
 */
type Place = { section: string; run: number; top: number }

let kept: Place | null = null

/** Where Settings is scrolled now. */
export function keepSettingsScroll(section: string, run: number, top: number): void {
  kept = { section, run, top: Math.max(0, Math.round(top)) }
}

/** Where to put Settings back as it comes up on `section` for the ask `run`: 0 is its top. */
export function settingsScrollFor(section: string, run: number): number {
  return kept && kept.section === section && kept.run === run ? kept.top : 0
}

/** For tests: a new start. */
export function forgetSettingsScroll(): void {
  kept = null
}
