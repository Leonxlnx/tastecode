import { answerFirst } from '@harness/proc/priority'

// Imported before everything else by the entry point, for a server nobody raised when it was
// started (headless, development): setting up the rest of it is most of its start.
answerFirst()
