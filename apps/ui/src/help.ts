/**
 * Where the profile menu's Help rows go: TasteCode's public pages on GitHub (the classic
 * client's About links to the same repository). Each opens in the system's browser.
 */
const REPOSITORY = 'https://github.com/Leonxlnx/tastecode'

export const HELP_LINKS = [
  { label: 'Documentation', url: `${REPOSITORY}#readme` },
  { label: 'Send feedback', url: `${REPOSITORY}/issues/new` },
  { label: 'What’s new', url: `${REPOSITORY}/releases` },
] as const

/** The link behind a Help row's key (`help-<n>`), if it is one. */
export const helpLinkOf = (key: string | null): string | undefined =>
  key?.startsWith('help-') ? HELP_LINKS[Number(key.slice(5))]?.url : undefined
