/** Help and Settings › About share two public pages and the in-app feedback sheet. */
const REPOSITORY = 'https://github.com/Leonxlnx/tastecode'

const HELP = [
  { label: 'Documentation', url: `${REPOSITORY}#readme` },
  { label: 'Send feedback', url: undefined },
  { label: 'What’s new', url: `${REPOSITORY}/releases` },
] as const

// Assign keys before hiding feedback so What’s new is always help-2.
const rows = HELP.map((link, index) => ({ ...link, key: `help-${index}` }))
export const HELP_LINKS = rows.filter((row) => row.url !== undefined)
export const FEEDBACK_ROW = rows.find((row) => row.label === 'Send feedback')!.key
export const helpRows = (feedback: boolean) => (feedback ? rows : HELP_LINKS)

export const helpLinkOf = (key: string | null): string | undefined =>
  HELP_LINKS.find((row) => row.key === key)?.url
