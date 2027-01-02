import { describe, expect, it } from 'vitest'
import { planFromAgySessionMeta, planFromAgyTier, planFromSubscriptionType } from './plan'

describe('planFromSubscriptionType', () => {
  it('converts Claude/Codex subscription ids to display names', () => {
    expect(planFromSubscriptionType('pro')).toEqual({ name: 'Pro' })
    expect(planFromSubscriptionType('max')).toEqual({ name: 'Max' })
    expect(planFromSubscriptionType('free')).toEqual({ name: 'Free' })
    expect(planFromSubscriptionType('plus')).toEqual({ name: 'Plus' })
    expect(planFromSubscriptionType('edu_pro')).toEqual({ name: 'Edu Pro' })
    expect(planFromSubscriptionType('self_serve_business_prolite')).toEqual({ name: 'Self Serve Business Prolite' })
    expect(planFromSubscriptionType('some_future_plan')).toEqual({ name: 'Some Future Plan' })
  })

  it('returns null for null, empty, or unknown values', () => {
    expect(planFromSubscriptionType(null)).toBeNull()
    expect(planFromSubscriptionType('')).toBeNull()
    expect(planFromSubscriptionType('   ')).toBeNull()
    expect(planFromSubscriptionType('unknown')).toBeNull()
    expect(planFromSubscriptionType('UNKNOWN')).toBeNull()
  })

  it('returns undefined for missing or non-string/non-null values', () => {
    expect(planFromSubscriptionType(undefined)).toBeUndefined()
    expect(planFromSubscriptionType(123)).toBeUndefined()
    expect(planFromSubscriptionType({})).toBeUndefined()
  })
})

describe('planFromAgyTier', () => {
  it('strips "Google AI " prefix and keeps original name as detail', () => {
    expect(planFromAgyTier({ name: 'Google AI Pro', id: 'g1-pro-tier' })).toEqual({ name: 'Pro', detail: 'Google AI Pro' })
    expect(planFromAgyTier({ name: 'Google AI Ultra', id: 'g1-ultra-tier' })).toEqual({ name: 'Ultra', detail: 'Google AI Ultra' })
  })

  it('maps free-tier to Free with original detail', () => {
    expect(planFromAgyTier({ name: 'Antigravity Starter Quota', id: 'free-tier' })).toEqual({ name: 'Free', detail: 'Antigravity Starter Quota' })
  })

  it('handles missing or malformed tier safely', () => {
    expect(planFromAgyTier(undefined)).toBeUndefined()
    expect(planFromAgyTier(null)).toBeUndefined()
    expect(planFromAgyTier({})).toBeUndefined()
    expect(planFromAgySessionMeta({})).toBeUndefined()
    expect(planFromAgySessionMeta({ _meta: { antigravity: { tier: { name: 'Google AI Pro', id: 'g1-pro-tier' } } } })).toEqual({
      name: 'Pro',
      detail: 'Google AI Pro'
    })
  })
})
