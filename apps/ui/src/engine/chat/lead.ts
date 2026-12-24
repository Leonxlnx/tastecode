/**
 * What an agent says it does next, as the name of the steps that follow: "Now let me run the
 * tests." reads "Run the tests" on the line of the turn under way, instead of the command. Only
 * words that announce give one. A text that says what is so ("The tests pass.") leaves the steps
 * their own names: over a step that runs, it would read as if it were what the step does.
 *
 * Read once, when a text is whole. English and German, which agents here write.
 */

/** Longer than this it is an explanation, no name. */
const TITLE_MAX = 64

/** Before the announcement itself: "Okay, now let me …". */
const OPENERS =
  /^(?:(?:ok|okay|alright|all right|great|good|perfect|nice|sure|right|now|next|first|then|so|and|finally|gut|super|perfekt)[,!.:]?\s+)+/i
/** The agent says that it will: what it will do stands after it. */
const WILL =
  /^(?:let me|let's|let us|i'll|i will|i'm (?:now )?(?:going|about) to|i am (?:now )?(?:going|about) to|i need to|i want to|time to|lass mich|lass uns)\s+(?:(?:now|first|also|quickly|just|then|next|start by|begin by|go ahead and|jetzt|kurz|zuerst|noch)\s+)*/i
/** Nothing it does: "Let me know if …", "I'll leave the rest as it is". */
const NO_WORK = /^(?:know|not|never|be|leave|assume|say|tell|explain|have|keep in mind)\b/i
/** The agent says what it is doing: "Running the tests now", "I'm checking the routes". */
const DOING = /^(?:(?:i'm|i am)\s+(?:now\s+)?)?(?=[a-z]+ing\s)/i
const NO_VERB =
  /^(?:nothing|everything|something|anything|during|according|missing|remaining|being|having|string|existing|interesting|following)\b/i
/** The same in German, where the verb stands beside "ich" and the sentence is kept whole. */
const ICH_VERB =
  '(?:schaue|sehe|prüfe|lese|suche|starte|baue|teste|führe|lasse|mache|ändere|passe|schreibe|räume|öffne|hole|werde|ergänze|entferne|repariere|behebe)'
const ICH = new RegExp(
  `^(?:(?:jetzt|nun|dann|zuerst|zunächst|als nächstes)\\s+)?(?:ich\\s+${ICH_VERB}|${ICH_VERB}\\s+ich)\\s`,
  'i',
)
/** On to the next thing, without a verb: "Now the tests", "Next: the footer". */
const MOVE =
  /^(?:now|next|then|finally|lastly|first|on to|back to|jetzt|nun|dann|zuletzt)[,:]?\s+(?:(?:for|on to|to)\s+)?((?:the|a|an|its|my|all|each|these|those|der|die|das|den)\s.+)$/i
/** What says that something is so. */
const STATES =
  /\b(?:is|are|was|were|isn't|aren't|has|have|had|does|do|did|doesn't|don't|can|can't|cannot|could|would|should|must|pass(?:es|ed)?|fail(?:s|ed)?|works?|worked|throws?|showed|shows|found|gave|broke|needs?|requires?|i see|we|ist|sind|war|waren|hat|haben|kann|läuft|fehlt|schlägt|geht)\b/i
/** A name that points at something said before says nothing by itself ("Fix that"). */
const POINTS_BACK = /\b(?:that|this|it|them|those|so|das|es|dies)$/i
/** Where a long name may end early: what follows says why, or what comes after. */
const AND_WHY = /(?:,| because| so that| to see| to check| to make sure| before| and then)\s.*$/i

const plain = (text: string) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .replace(/[‘’]/g, "'")
    .trim()

/** The name an agent's text gives what it does next, or '' when it announces nothing. */
export function leadOf(text: string): string {
  // What comes next stands in the last thing it says.
  const said = text.trimEnd()
  const last = plain(said.slice(said.lastIndexOf('\n') + 1))
  for (const sentence of last.split(/(?<=[.!?;])\s+/))
    // "Found it: now let me run the tests" announces after its colon.
    for (const part of [sentence, ...sentence.split(/:\s+/).slice(1)]) {
      const name = nameOf(part.replace(/[\s.:;!…]+$/u, ''))
      if (name) return name
    }
  return ''
}

function nameOf(sentence: string): string {
  if (!sentence || sentence.endsWith('?')) return ''
  const words = sentence.replace(OPENERS, '')
  const will = WILL.test(words)
  let name = ''
  if (will) name = words.replace(WILL, '')
  else if (DOING.test(words)) name = words.replace(DOING, '').replace(/\s+(?:now|next|first)$/i, '')
  else if (ICH.test(words)) name = words
  else name = MOVE.exec(sentence)?.[1] ?? ''
  if (will ? NO_WORK.test(name) : NO_VERB.test(name) || STATES.test(name)) return ''
  if (name.length > TITLE_MAX) name = name.replace(AND_WHY, '')
  if (name.length > TITLE_MAX || !/\s/.test(name) || POINTS_BACK.test(name)) return ''
  return name.charAt(0).toUpperCase() + name.slice(1)
}
