import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeKalyoListPriceMrr,
  manualMonthlyUsd,
  monthlyUsdFromListPrice,
} from './kalyo-mrr-core';

const TEAM = ['team@kalyo.io'] as const;

describe('manualMonthlyUsd', () => {
  it('prorratea anual ~365d entre 12', () => {
    const starts = '2026-01-01T00:00:00.000Z';
    const ends = '2027-01-01T00:00:00.000Z';
    assert.equal(manualMonthlyUsd(828, starts, ends), 69);
  });

  it('cuenta pago mensual (~30d) a su monto completo', () => {
    const starts = '2026-01-01T00:00:00.000Z';
    const ends = '2026-01-31T00:00:00.000Z';
    assert.equal(manualMonthlyUsd(39, starts, ends), 39);
  });

  it('prorratea duraciones intermedias por días/30.4375', () => {
    const starts = '2026-01-01T00:00:00.000Z';
    const ends = '2026-04-01T00:00:00.000Z'; // 90 days
    const expected = Math.round((100 / (90 / 30.4375)) * 100) / 100;
    assert.equal(manualMonthlyUsd(100, starts, ends), expected);
  });

  it('prorratea trimestral (~90d) por días, no ÷12', () => {
    const starts = '2026-01-01T00:00:00.000Z';
    const ends = '2026-04-01T00:00:00.000Z';
    const quarterly = 117; // 3×$39
    const expected = Math.round((quarterly / (90 / 30.4375)) * 100) / 100;
    assert.equal(manualMonthlyUsd(quarterly, starts, ends), expected);
    assert.notEqual(manualMonthlyUsd(quarterly, starts, ends), Math.round((quarterly / 12) * 100) / 100);
  });
});

describe('monthlyUsdFromListPrice', () => {
  it('mensualiza Stripe anual / 12 a precio de lista', () => {
    assert.equal(monthlyUsdFromListPrice({ unit_amount: 46800, interval: 'year' }, 1), 39);
  });

  it('mantiene mensual a precio de lista (ignora cupones fuera de scope)', () => {
    assert.equal(monthlyUsdFromListPrice({ unit_amount: 6900, interval: 'month' }, 1), 69);
  });
});

describe('computeKalyoListPriceMrr', () => {
  it('incluye Ultra Stripe a precio de lista', () => {
    const result = computeKalyoListPriceMrr({
      teamEmails: TEAM,
      psychologists: [
        {
          email: 'ultra@example.com',
          plan: 'ultra',
          subscription_status: 'active',
          stripe_subscription_id: 'sub_u',
          is_team_member: false,
          complimentary: false,
          trial_ends_at: null,
        },
      ],
      stripeSubs: [
        {
          email: 'ultra@example.com',
          items: [{ unit_amount: 6900, interval: 'month', quantity: 1 }],
        },
      ],
      manuals: [],
    });
    assert.equal(result.mrr_usd, 69);
    assert.equal(result.plan_ultra, 1);
    assert.equal(result.stripe_mrr_usd, 69);
  });

  it('mensualiza anual Stripe a precio de lista', () => {
    const result = computeKalyoListPriceMrr({
      teamEmails: TEAM,
      psychologists: [
        {
          email: 'annual@example.com',
          plan: 'professional',
          subscription_status: 'active',
          stripe_subscription_id: 'sub_a',
          is_team_member: false,
          complimentary: false,
          trial_ends_at: null,
        },
      ],
      stripeSubs: [
        {
          email: 'annual@example.com',
          items: [{ unit_amount: 46800, interval: 'year', quantity: 1 }],
        },
      ],
      manuals: [],
    });
    assert.equal(result.mrr_usd, 39);
    assert.equal(result.plan_max, 1);
  });

  it('cuenta cupón 100% a precio de lista (sin descontar)', () => {
    const result = computeKalyoListPriceMrr({
      teamEmails: TEAM,
      psychologists: [
        {
          email: 'coupon@example.com',
          plan: 'professional',
          subscription_status: 'active',
          stripe_subscription_id: 'sub_c',
          is_team_member: false,
          complimentary: false,
          trial_ends_at: null,
        },
      ],
      stripeSubs: [
        {
          email: 'coupon@example.com',
          items: [{ unit_amount: 3900, interval: 'month', quantity: 1 }],
          // coupon intentionally omitted from inputs — list price only
        },
      ],
      manuals: [],
    });
    assert.equal(result.mrr_usd, 39);
  });

  it('incluye manual anual y mensual prorrateados', () => {
    const result = computeKalyoListPriceMrr({
      teamEmails: TEAM,
      psychologists: [
        {
          email: 'anual@example.com',
          plan: 'ultra',
          subscription_status: 'active',
          stripe_subscription_id: null,
          is_team_member: false,
          complimentary: false,
          trial_ends_at: null,
        },
        {
          email: 'mensual@example.com',
          plan: 'professional',
          subscription_status: 'active',
          stripe_subscription_id: null,
          is_team_member: false,
          complimentary: false,
          trial_ends_at: null,
        },
      ],
      stripeSubs: [],
      manuals: [
        {
          email: 'anual@example.com',
          amount_usd: 828,
          plan: 'ultra',
          starts_at: '2026-01-01T00:00:00.000Z',
          ends_at: '2027-01-01T00:00:00.000Z',
        },
        {
          email: 'mensual@example.com',
          amount_usd: 39,
          plan: 'professional',
          starts_at: '2026-06-01T00:00:00.000Z',
          ends_at: '2026-07-01T00:00:00.000Z',
        },
      ],
      now: new Date('2026-06-15T00:00:00.000Z'),
    });
    assert.equal(result.manual_mrr_usd, 108);
    assert.equal(result.mrr_usd, 108);
    assert.equal(result.plan_ultra, 1);
    assert.equal(result.plan_max, 1);
    assert.equal(result.manual_active_only, 2);
  });

  it('excluye trials', () => {
    const result = computeKalyoListPriceMrr({
      teamEmails: TEAM,
      psychologists: [
        {
          email: 'trial@example.com',
          plan: 'starter',
          subscription_status: 'trialing',
          stripe_subscription_id: 'sub_t',
          is_team_member: false,
          complimentary: false,
          trial_ends_at: '2099-01-01T00:00:00.000Z',
        },
      ],
      stripeSubs: [], // Stripe active list excludes trialing
      manuals: [],
    });
    assert.equal(result.mrr_usd, 0);
    assert.equal(result.trialing, 1);
    assert.equal(result.active_subscriptions, 0);
  });

  it('excluye equipo y complimentary; no doble-cuenta Stripe+manual', () => {
    const result = computeKalyoListPriceMrr({
      teamEmails: TEAM,
      psychologists: [
        {
          email: 'team@kalyo.io',
          plan: 'clinic',
          subscription_status: 'active',
          stripe_subscription_id: 'sub_team',
          is_team_member: true,
          complimentary: false,
          trial_ends_at: null,
        },
        {
          email: 'freebie@example.com',
          plan: 'professional',
          subscription_status: 'active',
          stripe_subscription_id: 'sub_comp',
          is_team_member: false,
          complimentary: true,
          trial_ends_at: null,
        },
        {
          email: 'paid@example.com',
          plan: 'starter',
          subscription_status: 'active',
          stripe_subscription_id: 'sub_paid',
          is_team_member: false,
          complimentary: false,
          trial_ends_at: null,
        },
      ],
      stripeSubs: [
        {
          email: 'team@kalyo.io',
          items: [{ unit_amount: 3900, interval: 'month', quantity: 1 }],
        },
        {
          email: 'freebie@example.com',
          items: [{ unit_amount: 3900, interval: 'month', quantity: 1 }],
        },
        {
          email: 'paid@example.com',
          items: [{ unit_amount: 2900, interval: 'month', quantity: 1 }],
        },
      ],
      manuals: [
        {
          email: 'paid@example.com',
          amount_usd: 348,
          plan: 'starter',
          starts_at: '2026-01-01T00:00:00.000Z',
          ends_at: '2027-01-01T00:00:00.000Z',
        },
      ],
      now: new Date('2026-06-15T00:00:00.000Z'),
    });
    assert.equal(result.stripe_mrr_usd, 29);
    assert.equal(result.manual_mrr_usd, 0);
    assert.equal(result.mrr_usd, 29);
    assert.equal(result.active_subscriptions, 1);
    assert.equal(result.excluded_team_or_complimentary, 2);
  });

  it('no cuenta clínica como Max sin pago real', () => {
    const result = computeKalyoListPriceMrr({
      teamEmails: TEAM,
      psychologists: [
        {
          email: 'clinic-seat@example.com',
          plan: 'clinic',
          subscription_status: 'active',
          stripe_subscription_id: null,
          is_team_member: false,
          complimentary: false,
          trial_ends_at: null,
        },
      ],
      stripeSubs: [],
      manuals: [],
    });
    assert.equal(result.mrr_usd, 0);
    assert.equal(result.plan_max, 0);
    assert.equal(result.plan_clinic, 0);
    assert.equal(result.active_subscriptions, 0);
  });

  it('cuenta clínica solo con Stripe real (precio de lista del seat)', () => {
    const result = computeKalyoListPriceMrr({
      teamEmails: TEAM,
      psychologists: [
        {
          email: 'clinic-paid@example.com',
          plan: 'clinic',
          subscription_status: 'active',
          stripe_subscription_id: 'sub_clinic',
          is_team_member: false,
          complimentary: false,
          trial_ends_at: null,
        },
      ],
      stripeSubs: [
        {
          email: 'clinic-paid@example.com',
          items: [{ unit_amount: 9900, interval: 'month', quantity: 1 }],
        },
      ],
      manuals: [],
    });
    assert.equal(result.mrr_usd, 99);
    assert.equal(result.plan_clinic, 1);
    assert.equal(result.plan_max, 0);
  });
});
