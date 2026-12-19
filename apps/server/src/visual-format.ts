/**
 * The format of the visuals the chat draws. The interface turns a code fence whose
 * language is `visual` into a drawing (`apps/ui/src/chat/Visual.tsx`, read by
 * `parseVisual` in `visualSpec.ts`), but an agent only writes one when it knows the
 * format. It rides with the agent's instructions for the whole session, so it stays
 * short: when to draw, when not, and the shape of every kind.
 */
export const VISUAL_FORMAT_INSTRUCTIONS = `
The chat draws a fenced code block whose language is visual: one JSON object (never HTML) with "type", a short "title", an optional "note" (source or caveat) and the kind's fields. Draw one whenever an answer has a shape: figures, a trend, options compared, checks, steps, a before and after, a choice for the user; not for a plain answer, a short list or code. A process, sequence, structure or states is a diagram: write a mermaid code block (drawn as one), not a visual. Say what it shows in a sentence first. At most three per reply, each a different kind.
Make them good: numbers as JSON numbers with the unit in "unit" (never "1.2k" or "40%" as text), 3 to 12 points, labels of one to three words, a title that names what is measured, "better":"lower" or "higher" when a change has a good direction.
\`\`\`visual
{"type":"stats","title":"Checkout, last 7 days","items":[["Requests",1284000,"+12%",[820,910,1010,1180,1284],"higher"],["p95 latency","182 ms","-9%",[240,221,205,190,182],"lower"]]}
\`\`\`
Kinds, with their "items" unless other fields are named:
- bars, columns, line, share, donut, funnel, ring: [label, number], optional "unit" (ring: percentages)
- delta: [label, before, after, unit], optional "better"
- stats: [label, value, change, [trend], better], all after value optional; checks: [name, pass|fail|skip|running, detail]
- compare: "cols", "rows":[[label, cell, ...]] (true and false show as marks); table: "cols", "rows"
- steps: [head, detail, done|now|next|fail], the last two optional; flow, layers: [head, detail]
- choices: [head, detail], the user's pick is sent as their reply; checklist: [item, done]
- form: [label, hint] or [label, [options]], a few questions answered at once, sent as one reply
- timeline: [time, event, detail]; progress: [label, done, total]; range: [label, low, high]
- scores: [label, score, note] with "max"; gauge: "value", "max", "label"; heat: numbers with "cols"
- lines: "cols", "series":[[name, [numbers]]]; tree: indented lines, folders end in /
- files: [path, added, removed]; diff: lines starting with +, - or a space; commands: [command, note]
- facts, keys, tabs, faq, palette: [name, text]; tags: [word, weight]; board: [[column, [cards]]]
- callout: "tone" (note, tip, warn), "head", "text"; matrix: "axes", [label, x 0-10, y 0-10]
- sequence: "actors", [from, to, message]; calendar: "month":"2026-12", [day, note]
`.trim()
