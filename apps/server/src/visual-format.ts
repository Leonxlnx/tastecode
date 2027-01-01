/**
 * The format of the visuals the chat draws. The interface turns a code fence whose
 * language is `visual` into a drawing (`apps/ui/src/chat/Visual.tsx`, read by
 * `parseVisual` in `visualSpec.ts`), but an agent only writes one when it knows the
 * format. It rides with the agent's instructions for the whole session, so it stays
 * short: when to draw, when not, and the shape of every kind.
 */
export const VISUAL_FORMAT_INSTRUCTIONS = `
The chat draws a fenced code block whose language is visual: one JSON object (never HTML) with "type", a short "title", an optional "note" and the kind's fields. You write the data, the app does the layout. It stands in for text: say the point in a sentence, draw the rest, and let what the answer holds decide the kind, so that replies differ: finished work is checks, a wait a countdown, options are choices, an effect is a delta, several of these a mix. A plain answer, a short list or code gets none. A process, sequence, structure or states is a diagram: write a mermaid code block (drawn as one), not a visual. One per reply, at most two.
"do":["Install it","Later"] puts up to three buttons under any but choices and form; a press is the user's reply.
Numbers are JSON numbers with the unit in "unit" (never "1.2k" or "40%" as text), charts have 3 to 12 points, labels one to three words, "better":"lower" or "higher" when a change has a good direction.
\`\`\`visual
{"type":"mix","items":[{"type":"headline","head":"Checkout is twice as fast"},{"type":"delta","title":"p95 latency","items":[["Checkout",410,182,"ms"]],"better":"lower"},{"type":"checks","items":[["Tests","pass"],["Old phones","skip","not tried"]]}],"do":["Ship it"]}
\`\`\`
Kinds, with their "items" unless other fields are named:
- mix: 2 to 6 visuals as tiles; headline: "head", "text"; countdown: "until", "from" (ISO times), "label"
- bars, columns, line, share, donut, funnel, ring: [label, number], optional "unit" (ring: percentages)
- delta: [label, before, after, unit], optional "better"
- stats: [label, value, change, [trend], better]; checks: [name, pass|fail|skip|running, detail]
- compare: "cols", "rows":[[label, cell, ...]] (true and false show as marks); table: "cols", "rows"
- steps: [head, detail, done|now|next|fail]; flow, layers: [head, detail]
- choices: [head, detail]; checklist: [item, done]
- form: [label, hint] or [label, [options]], answered at once
- timeline: [time, event, detail]; progress: [label, done, total]; range: [label, low, high]
- scores: [label, score, note] with "max"; gauge: "value", "max", "label"; heat: numbers with "cols"
- lines: "cols", "series":[[name, [numbers]]]; tree: indented lines, folders end in /
- files: [path, added, removed]; diff: lines starting with +, - or a space; commands: [command, note]
- facts, keys, tabs, faq, palette: [name, text]; tags: [word, weight]; board: [[column, [cards]]]
- callout: "tone" (note, tip, warn), "head", "text"; matrix: "axes", [label, x 0-10, y 0-10]
- sequence: "actors", [from, to, message]; calendar: "month":"2026-12", [day, note]
`.trim()
