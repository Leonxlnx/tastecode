/**
 * What is true of a model at a glance, for the model picker's card: bars that fill, and a word at
 * the end of a row. The designer's first card had this look with ratings nobody reports (they were
 * typed in by hand), so it stood empty once real agents came; then it said what agents write about
 * their models, a paragraph the user liked less. The look is back, on what is known: how far the
 * model can think, what its maker asks for it, and how much it keeps in mind. What isn't known
 * isn't shown.
 */
import type { AgentModel } from '@yolren/contracts'
import { levelsOf } from '../../models'

/** Bars a row can fill. */
export const BARS = 5

export type Fact = { id: string; label: string } & ({ value: string } | { bars: number })

/** Every agent's names for its levels, on one scale, so one model can be held against another. */
const LEVELS: Record<string, number> = { minimal: 1, low: 1, medium: 2, high: 3, xhigh: 4 }

/** Output prices, USD per million tokens, up to which a model fills one bar, two, and so on. */
const PRICE_STEPS = [1, 6, 12, 30]

/** "Opus 5.5 with 1M context": the one thing agents write that the card has a row for. */
export const contextOf = (description = '') => {
  const said = /\b(\d+(?:\.\d+)?)\s?([mk])\b(?:[\s-]+tokens?)?[\s-]+context\b/i.exec(description)
  return said ? `${said[1]}${said[2]!.toUpperCase()}` : undefined
}

const sizeOf = (tokens: number) =>
  tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M` : `${Math.round(tokens / 1000)}K`

const releaseMonth = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' })

const dayOf = (released: string) => {
  const [year, month] = released.split('-').map(Number)
  if (!year || !month) return released
  const date = new Date(year, month - 1)
  return Number.isNaN(date.getTime()) ? 'Invalid Date' : releaseMonth.format(date)
}

export function factsOf(model: AgentModel): Fact[] {
  const levels = levelsOf(model.efforts)
  const most = levels[levels.length - 1]
  // Its ordinary way of being served is no extra.
  const extras = (model.tiers ?? []).filter((tier) => tier.id !== model.tier)
  const context = model.context === undefined ? contextOf(model.description) : sizeOf(model.context)
  const facts: (Fact | false)[] = [
    // How far it can think. A level no other agent names is above the ones they all have.
    most !== undefined && { id: 'effort', label: 'Effort', bars: LEVELS[most] ?? BARS },
    model.price !== undefined && {
      id: 'cost',
      label: 'Cost',
      bars: 1 + PRICE_STEPS.filter((step) => model.price!.output > step).length,
    },
    context !== undefined && { id: 'context', label: 'Context', value: context },
    extras.length > 0 && {
      id: 'extras',
      label: 'Also',
      value: extras.map((tier) => tier.name).join(', '),
    },
    model.released !== undefined && {
      id: 'released',
      label: 'Released',
      value: dayOf(model.released),
    },
  ]
  return facts.filter((fact): fact is Fact => !!fact)
}
