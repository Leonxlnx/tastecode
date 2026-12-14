/**
 * The format of the visuals the chat draws. The interface turns a code fence whose
 * language is `visual` into a small chart (`apps/ui/src/chat/Visual.tsx`), but an
 * agent only writes one when it knows the format. These are the renderer's core
 * kinds and their shapes; keep them in step with `parseVisual` there.
 */
export const VISUAL_FORMAT_INSTRUCTIONS = `
The chat draws a fenced code block whose language is visual as a small chart. When the user asks for a visual or chart, or a few numbers, steps or a comparison read clearly better drawn, add one such block instead of drawing with text characters. It holds exactly one JSON object (never HTML) with "type", an optional "title" and "note", and "items":

- bars, line, share, ring: [label, number] pairs; bars, line and share take an optional "unit"; ring numbers are percentages
- stats: [label, value, change], the change optional (one starting with + or - shows as up or down)
- steps: strings, or [step, detail]
- timeline: [time, event, detail], the detail optional
- checks: [name, status, detail] with status pass, fail, skip or running, the detail optional
- tree: one string per file, indented two spaces per level, folders ending in /
- heat: numbers, with "cols" for the row length
- compare: "cols" (the column names) and "rows" ([row label, one cell per column]; true and false show as marks) instead of "items"

Example:
\`\`\`visual
{"type":"bars","title":"Fruit","items":[["apples",3],["pears",5],["plums",2]]}
\`\`\`
`.trim()
