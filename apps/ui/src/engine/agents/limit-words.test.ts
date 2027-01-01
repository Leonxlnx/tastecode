import { describe, expect, it } from 'vitest'
import { limitGroups, limitName, limitWords, shortLimit, windowLength } from './limit-words'

describe('the words of a limit', () => {
  it('finds the window and the family in every label an agent gives', () => {
    const said = Object.fromEntries(
      [
        '5 hours',
        '5-hour limit',
        'Session',
        'Current session',
        'Weekly',
        'Weekly limit',
        '7 days',
        '30 days',
        'Monthly',
        'Opus weekly',
        'Weekly Spark',
        'GPT-5.3-Codex-Spark 5 hours',
        'Gemini 5 hours',
        'Claude and GPT weekly',
        'Included',
        'Included credits',
        'API',
        'Primary limit',
      ].map((label) => [label, shortLimit(label)]),
    )
    expect(said).toEqual({
      '5 hours': '5h',
      '5-hour limit': '5h',
      Session: 'Session',
      'Current session': 'Session',
      Weekly: 'Weekly',
      'Weekly limit': 'Weekly',
      '7 days': 'Weekly',
      '30 days': '30d',
      Monthly: 'Monthly',
      'Opus weekly': 'Opus weekly',
      'Weekly Spark': 'Spark weekly',
      'GPT-5.3-Codex-Spark 5 hours': 'GPT-5.3-Codex-Spark 5h',
      'Gemini 5 hours': 'Gemini 5h',
      'Claude and GPT weekly': 'Claude and GPT weekly',
      Included: 'Included',
      'Included credits': 'Included credits',
      API: 'API',
      'Primary limit': 'Primary',
    })
    expect(limitWords('Claude and GPT 5 hours')).toEqual({
      family: 'Claude and GPT',
      window: '5h',
    })
    // No window in it: a word that only looks like one is part of the name.
    expect(limitWords('Birthday')).toEqual({ family: '', window: 'Birthday' })
  })

  it('knows how long a window runs, where its label says one', () => {
    const hours = (label: string) => (windowLength(label) ?? 0) / 3_600_000
    expect(
      [
        '5 hours',
        '5-hour limit',
        'Current session',
        'Opus weekly',
        'Daily',
        '3 days',
        'Monthly',
      ].map(hours),
    ).toEqual([5, 5, 5, 168, 24, 72, 720])
    expect(windowLength('Included')).toBeUndefined()
  })

  it('reads as a sentence', () => {
    expect(
      [
        '5 hours',
        '5-hour limit',
        'Session',
        'Weekly limit',
        'Opus weekly',
        'Gemini 5 hours',
        'Claude and GPT weekly',
        'Included',
        'API',
        '30 days',
        undefined,
      ].map(limitName),
    ).toEqual([
      '5-hour limit',
      '5-hour limit',
      'session limit',
      'weekly limit',
      'Opus weekly limit',
      'Gemini 5-hour limit',
      'Claude and GPT weekly limit',
      'included limit',
      'API limit',
      '30-day limit',
      'usage limit',
    ])
  })

  const groups = (...labels: string[]) =>
    limitGroups(labels.map((label) => ({ label }))).map(({ family, limits }) => [
      family,
      ...limits.map(({ word }) => word),
    ])

  it('says a family once over its windows, where every limit has one', () => {
    expect(
      groups('Gemini 5 hours', 'Gemini weekly', 'Claude and GPT 5 hours', 'Claude and GPT weekly'),
    ).toEqual([
      ['Gemini', '5h', 'Weekly'],
      ['Claude and GPT', '5h', 'Weekly'],
    ])
  })

  it('keeps the family in the name beside limits of the whole plan', () => {
    expect(groups('Session', 'Weekly', 'Opus weekly', 'Fable weekly')).toEqual([
      ['', 'Session', 'Weekly', 'Opus weekly', 'Fable weekly'],
    ])
    expect(groups('5 hours', 'Weekly', 'Spark 5 hours', 'Spark weekly')).toEqual([
      ['', '5h', 'Weekly', 'Spark 5h', 'Spark weekly'],
    ])
    expect(groups('Opus weekly', 'Fable weekly')).toEqual([['', 'Opus weekly', 'Fable weekly']])
    expect(groups('Included', 'Auto', 'API')).toEqual([['', 'Included', 'Auto', 'API']])
    expect(groups()).toEqual([])
  })
})
