/**
 * Whether a text has a word in it that has no place over New chat's box: slurs, swearing and what
 * is for adults. It is asked before a phrase is shown, before a wish goes to an agent and before
 * what the agent drew is shown. Whole words only, so Essex, a cockpit and Scunthorpe stay as they
 * are; what a wish means in clean words is up to the agent (drawing.ts, RULES).
 *
 * Coding chats are not asked: a log, a test or a moderation list may have to have such a word.
 */

/**
 * Turned by 13 letters, so nobody has to read them here or finds them in a search. After a slash:
 * the endings a word also comes with. Left out on purpose is what mostly means something else (a
 * rooster, a small bird, a cat's breed, the German for thick, a first name).
 */
const LIST = `
shpx/f,rq,re,ref,vat,va,l zbgureshpxre/f fuvg/f,gl ohyyfuvg ovgpu/rf,l,vat nffubyr/f nefrubyr/f phag/f
onfgneq/f jnax/f,re,ref,vat gjng/f qvpxurnq/f pbpxfhpxre/f fyhg/f,gl juber/f chffl chffvrf gvgf gvggvrf
cbea/b,bf cbeabtencul uragnv afsj kkk ahqr/f ahqvgl anxrq frk/l,hny,gvat rebgvp/n betnfz/f cravf/rf
intvan/f oybjwbo/f unaqwbo/f qvyqb/f znfgheongr/f,q znfgheongvat znfgheongvba phzfubg/f wvmm nany obbo/f
obbovrf gbcyrff zvys/f ubeal srgvfu oqfz vaprfg encr/f,q encvat encvfg/f crqb/f crqbcuvyr/f cnrqbcuvyr/f ybyvpba
avttre/f avttn/f,u,m snttbg/f snt/f genaal genaavrf ergneq/f,rq xvxr/f fcvp/f puvax/f tbbx/f jrgonpx/f
cnxv/f entuenq/f gbjryurnq/f ornare/f xnssve/f wnc/f furznyr/f artre/f,a
anmv/f uvgyre fvrturvy fjnfgvxn/f unxraxerhm/r xxx
uherafbua uherafbuar uher/a sbgmr/a jvpufre/f jvpufra nefpu nefpuybpu nefpuybpure fpurvff fpurvffr
svpx/g,ra,re trsvpxg fpuynzcr/a gvggra ahggr/a zvfftrohegra zvfftrohegf zvfftrohegr zvfftroheg
fpujhpugry/a xnanxr/a fcnfg/v,ra anpxg/r,re,rf cvzzry ohzfra iretrjnygvtra iretrjnygvthat
`
const turned = (text: string) =>
  text.replace(/[a-z]/g, (one) => String.fromCharCode(((one.charCodeAt(0) - 84) % 26) + 97))
/** "sooo" as "so": both sides are held against each other like that where one is stretched. */
const once = (text: string) => text.replace(/(.)\1+/g, '$1')

let words: Set<string> | undefined
let stretched: Set<string> | undefined
function known() {
  words ??= new Set(
    LIST.trim()
      .split(/\s+/)
      .flatMap((entry) => {
        const [word = '', ends] = turned(entry).split('/')
        return [word, ...(ends?.split(',').map((end) => word + end) ?? [])]
      }),
  )
  stretched ??= new Set([...words].filter((one) => one.length > 3).map(once))
  return { words, stretched }
}

/** Letters of other alphabets that look like ours, and signs written for one. */
const LOOKS: Record<string, string> = {
  а: 'a', с: 'c', е: 'e', о: 'o', р: 'p', х: 'x', у: 'y', к: 'k', і: 'i', т: 't', н: 'h', м: 'm',
  α: 'a', ο: 'o', ι: 'i', ε: 'e', κ: 'k', ν: 'v', ρ: 'p', τ: 't', υ: 'u',
  ß: 'ss', ı: 'i', ø: 'o',
} // prettier-ignore
const SIGNS: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', $: 's', '!': 'i',
} // prettier-ignore

function plain(text: string) {
  return text
    .normalize('NFKD')
    .replace(/[\p{M}\u00ad\u200b-\u200f\u2060\ufeff]/gu, '')
    .toLowerCase()
    .replace(/[^\0-\x7f]/g, (one) => LOOKS[one] ?? one)
}

export function hasBlockedWord(text: string): boolean {
  const { words, stretched } = known()
  // A sign stands for a letter only beside one, so a price, a date and "wow!" are what they are.
  const read = plain(text).replace(/[0134578@$!]+(?=[a-z])|(?<=[a-z])[0134578@$]+/g, (all) =>
    [...all].map((one) => SIGNS[one]).join(''),
  )
  const tokens = read.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  // "a b c", "a.b.c": letters set apart are one word.
  let run = ''
  const joined: string[] = []
  for (const token of [...tokens, '..']) {
    if (token.length === 1) run += token
    else {
      if (run.length > 2) joined.push(run)
      run = ''
    }
  }
  return [...tokens, ...joined].some(
    (one) => words.has(one) || (/(.)\1\1/.test(one) && stretched.has(once(one))),
  )
}
