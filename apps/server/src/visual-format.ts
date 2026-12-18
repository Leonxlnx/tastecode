/**
 * The format of the visuals the chat draws. The interface turns a code fence whose
 * language is `visual` into a drawing (`apps/ui/src/chat/Visual.tsx`, read by
 * `parseVisual` in `visualSpec.ts`), but an agent only writes one when it knows the
 * format. It rides with the agent's instructions for the whole session, so it stays
 * short: when to draw, when not, and the shape of every kind.
 */
export const VISUAL_FORMAT_INSTRUCTIONS = `
The chat draws a fenced code block whose language is visual: one JSON object (never HTML) with "type", an optional "title" and "note", and the kind's fields. Use one when a result has a shape (several checks, options compared, figures, a before and after, steps, a choice for the user); not for a plain answer, a short list or code. At most two per reply.
\`\`\`visual
{"type":"checks","items":[["lint","pass"],["tests","fail","3 failed"]]}
\`\`\`
Kinds, with their "items" unless other fields are named:
- bars, columns, line, share, donut, funnel, ring: [label, number], optional "unit" (ring: percentages)
- delta: [label, before, after], optional "unit" and "better": "lower" or "higher"
- stats: [label, value, change, [trend]], the last two optional; checks: [name, pass|fail|skip|running, detail]
- compare: "cols", "rows":[[label, cell, ...]] (true and false show as marks); table: "cols", "rows"
- steps: [head, detail, done|now|next|fail], the last two optional; flow, layers: [head, detail]
- choices: [head, detail], the user's pick is sent as their reply; checklist: [item, done]
- timeline: [time, event, detail]; progress: [label, done, total]; range: [label, low, high]
- scores: [label, score, note] with "max"; gauge: "value", "max", "label"; heat: numbers with "cols"
- lines: "cols", "series":[[name, [numbers]]]; tree: indented lines, folders end in /
- files: [path, added, removed]; diff: lines starting with +, - or a space; commands: [command, note]
- facts, keys, tabs, faq, palette: [name, text]; tags: [word, weight]; board: [[column, [cards]]]
- callout: "tone" (note, tip, warn), "head", "text"; matrix: "axes", [label, x 0-10, y 0-10]
- sequence: "actors", [from, to, message]; calendar: "month":"2026-12", [day, note]
`.trim()
