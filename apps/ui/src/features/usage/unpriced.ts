/**
 * Use without a known price (Settings › Usage, shown as cost). A model that came out this week has no
 * list price here yet, but it was used: such use is said and drawn in tokens, never as "$0.00", which
 * would read as nothing. A model that is really free has a price, and that is $0.00.
 */
import type { UsageAgent, UsageFigures, UsageHistory, UsageModel } from '@yolren/contracts'
import { formatTokens, sayFigure } from './format'

/** The agent itself may say what a model cost, though its list price isn't known. */
export const hasNoPrice = (model: UsageModel) =>
  model.pricing === 'unpriced' && model.value <= 0 && model.tokens > 0

/** The tokens of an agent that no price is known for. */
export const unpricedTokens = (agent: UsageAgent) =>
  agent.models.reduce((sum, model) => sum + (hasNoPrice(model) ? model.tokens : 0), 0)

/** Nothing in the period has a price, so tokens are all there is to show. */
export const nothingPriced = (history: UsageHistory) =>
  history.value <= 0 && history.agents.some((agent) => unpricedTokens(agent) > 0)

/** Tokens with no value beside them, of someone whose models have no price. */
export const onlyTokens = (use: UsageFigures, unpriced: boolean) =>
  unpriced && use.value <= 0 && use.tokens > 0

/** "$12.40", "1.2B tokens" where the cost isn't known, or "1.2B" where tokens are what is shown. */
export const sayUse = (figure: 'value' | 'tokens', use: UsageFigures, unpriced: boolean) =>
  figure === 'value' && onlyTokens(use, unpriced)
    ? `${formatTokens(use.tokens)} tokens`
    : sayFigure(figure, use[figure])
