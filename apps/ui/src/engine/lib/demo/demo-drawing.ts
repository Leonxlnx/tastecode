/**
 * The sandbox's answers to what New chat asks an agent for: drawings (features/home/drawing.ts) made
 * by the rules in that prompt, one for each of the ideas the page offers, and phrases
 * (features/home/suggest.ts).
 */
const CAT = `<svg viewBox="0 0 88 46" shape-rendering="crispEdges">
<style>.b{animation:b 4s ease-in-out infinite;transform-origin:44px 44px}@keyframes b{50%{transform:scaleY(1.05)}}.z{opacity:0;animation:z 4.5s linear infinite;font:700 9px "Mona Sans"}@keyframes z{10%{opacity:1}60%{opacity:.6}85%,100%{opacity:0;transform:translate(7px,-10px)}}.t{animation:t 4s ease-in-out infinite;transform-origin:20px 40px}@keyframes t{50%{transform:rotate(-4deg)}}</style>
<g class="b" fill="var(--ink)"><path d="M26 24h4v-2h20v2h4v2h4v4h2v10h-2v4H22V34h2v-6h2z"/><path d="M54 20h4v2h4v2h6v-2h4v-2h4v8h2v12h-2v4H56v-4h-2V28h0z"/></g>
<g class="t" fill="var(--ink)"><path d="M14 38h4v4h10v4H16v-2h-4v-6h2z"/></g>
<path d="M58 32h2v2h4v-2h2v4h-8zM68 32h2v2h4v-2h2v4h-8z" fill="var(--paper)"/><path d="M65 37h4v2h-4z" fill="var(--rose)"/>
<text class="z" x="76" y="18" fill="var(--violet)">z</text><text class="z" x="80" y="12" fill="var(--violet)" style="animation-delay:1.5s">z</text></svg>`

const PLANETS = `<svg viewBox="0 0 200 90">
<style>g g{transform-box:view-box}.a{animation:o 6s linear infinite}.c{animation:o 11s linear infinite}.d{animation:o 19s linear infinite}@keyframes o{to{offset-distance:100%}}</style>
<g fill="none" stroke="var(--ink)" stroke-opacity=".22"><ellipse cx="100" cy="45" rx="34" ry="14"/><ellipse cx="100" cy="45" rx="62" ry="27"/><ellipse cx="100" cy="45" rx="94" ry="41"/></g>
<circle cx="100" cy="45" r="11" fill="var(--violet)"/>
<circle class="a" r="3.5" fill="var(--ink)" style="offset-path:ellipse(34px 14px at 100px 45px)"/>
<circle class="c" r="5" fill="var(--blue)" style="offset-path:ellipse(62px 27px at 100px 45px);offset-distance:30%"/>
<circle class="d" r="4" fill="var(--rose)" style="offset-path:ellipse(94px 41px at 100px 45px)"/></svg>`

const NEON = `<svg viewBox="0 0 260 92"><defs><filter id="g" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="5"/></filter></defs>
<g font-family="Mona Sans" font-weight="300" font-size="76" text-anchor="middle" fill="none" stroke-linejoin="round" style="font-stretch:112%"><text x="130" y="72" stroke="var(--violet)" stroke-width="4" filter="url(#g)" opacity=".8">{{time}}</text><text x="130" y="72" stroke="var(--violet)" stroke-width="2.2">{{time}}</text></g></svg>`

const YEAR = `<svg viewBox="0 0 240 104"><g font-family="Mona Sans" text-anchor="middle" fill="var(--ink)"><text x="120" y="74" font-size="92" font-weight="800" style="font-stretch:118%">{{days-to:2027-01-01}}</text><text x="120" y="100" font-size="15" font-weight="500">days until New Year</text></g></svg>`

const FIRE = `<svg viewBox="0 0 90 84"><style>path{transform-box:fill-box;transform-origin:50% 100%}.f{animation:f 1.6s ease-in-out infinite alternate}.g{animation:f 1.1s ease-in-out infinite alternate-reverse}@keyframes f{from{transform:scale(1,.94) skewX(-2deg)}to{transform:scale(.95,1.05) skewX(3deg)}}</style>
<path class="f" d="M45 4c4 14 20 22 20 40a20 20 0 0 1-40 0c0-8 5-12 8-18 2 4 4 6 7 7 1-10 0-18 5-29z" fill="var(--rose)"/><path class="g" d="M46 32c2 8 10 11 10 20a10 10 0 0 1-21 0c0-7 8-10 11-20z" fill="var(--violet)"/>
<path d="M14 66l60 12M76 66L16 78" stroke="var(--ink)" stroke-width="6" stroke-linecap="round"/></svg>`

const DRAWINGS: readonly (readonly [RegExp, string])[] = [
  [/planet|solar|space|galaxy/i, PLANETS],
  [/neon|time/i, NEON],
  [/days|year/i, YEAR],
  [/fire/i, FIRE],
]

/** "broken" in the wish: one that can't be shown, once. */
export function demoDrawing(prompt: string) {
  const wish = /I want (.*)/.exec(prompt)?.[1] ?? ''
  if (/broken/i.test(wish)) return 'Here it is.\n\n```svg\n<svg viewBox="0 0 10 10"><g></svg>\n```'
  const drawing = DRAWINGS.find(([about]) => about.test(wish))?.[1] ?? CAT
  const larger = /hat/i.test(wish)
    ? drawing.replace(
        '</svg>',
        '<path d="M58 20h16v-2H70v-6h-8v6h-4z" fill="var(--violet)"/></svg>',
      )
    : drawing
  return `Here it is.\n\n\`\`\`svg\n${larger}\n\`\`\``
}

const PHRASES = [
  'one thing at a time',
  'make it click',
  'leave it lighter',
  'mind the gaps',
  'go on',
]
const SPACE = ['small steps', 'dock gently', 'quiet orbit', 'fix the airlock', 'light the engines']

/** "broken" in what they are to be about: an answer with nothing in it that can stand there. */
export function demoPhrases(prompt: string) {
  const about = /page, about (.*?)\. They stand/.exec(prompt)?.[1] ?? ''
  if (/broken/i.test(about)) return 'I would need to know a little more about it first.'
  return `\`\`\`text\n${(/space|star|moon/i.test(about) ? SPACE : PHRASES).join('\n')}\n\`\`\``
}
