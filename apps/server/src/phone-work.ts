type Started = { terminalId: string; name: string; run?: string }

export function removalNote(tabs: Started[], schedules: number) {
  const shells = tabs.some((tab) => !tab.run)
  const scripts = tabs.some((tab) => tab.run)
  const work = shells && scripts ? 'terminals and scripts' : scripts ? 'scripts' : 'terminals'
  if (tabs.length) return `This stops its ${work}${schedules ? ' and pauses its schedules' : ''}.`
  if (schedules) return 'This pauses its schedules.'
}

export async function stopPhoneWork(
  tabs: Started[],
  stop: (id: string) => Promise<void>,
  pause: () => void,
) {
  const issues: string[] = []
  try {
    pause()
  } catch {
    issues.push('Could not save the schedule pause.')
  }
  const results = await Promise.allSettled(tabs.map(async (tab) => stop(tab.terminalId)))
  const failed = tabs.filter((_, i) => results[i]?.status === 'rejected')
  if (failed.length)
    issues.push('Could not confirm that ' + failed.map((tab) => tab.name).join(', ') + ' stopped.')
  if (issues.length) return 'Phone removed. ' + issues.join(' ')
}
