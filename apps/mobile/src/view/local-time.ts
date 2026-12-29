/** Short local clock for rows on the phone. Compare calendar days across DST. */
export function localTime(ms: number, now = new Date()): string {
  const date = new Date(ms)
  const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate())
  const days = (day(date) - day(now)) / 86400000
  const time =
    String(date.getHours()).padStart(2, '0') + ':' + String(date.getMinutes()).padStart(2, '0')
  if (days === 0) return time
  if (days === 1) return 'tomorrow ' + time
  if (days === -1) return 'yesterday ' + time
  if (Math.abs(days) < 7) return date.toLocaleDateString('en-US', { weekday: 'long' })
  return (
    date.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      ...(date.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
    }) +
    ' ' +
    time
  )
}
