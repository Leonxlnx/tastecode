/**
 * The app speaks English on every computer, so the words in its dates and numbers do too: "Mar"
 * and "1.2M" between English sentences, never "Mär" and "1,2 Mio.". The clock stays the person's
 * own, 24 hours or AM and PM, since that is a habit and not a word.
 */
export const WORDS = 'en-US'

const hourCycle = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions()
  .hourCycle

export const CLOCK: Intl.DateTimeFormatOptions = {
  hour: 'numeric',
  minute: '2-digit',
  ...(hourCycle && { hourCycle }),
}

/** "Tue, Dec 29 2026": American English puts a second comma before a year at the end, which only
    cuts a date in a line of its own into pieces. */
export const plainYear = (date: string) => date.replace(/, (\d{4})$/, ' $1')
