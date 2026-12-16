import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { manualPaymentMrrUsd } from './manual-payment-mrr';

describe('manualPaymentMrrUsd', () => {
  it('annual $234 → $19.50/mo (÷12)', () => {
    assert.equal(manualPaymentMrrUsd(234, 12), 19.5);
    assert.equal(manualPaymentMrrUsd(234, null), 19.5);
    assert.equal(manualPaymentMrrUsd(234), 19.5);
  });

  it('promo 3x2 $78 → $26/mo (÷3)', () => {
    assert.equal(manualPaymentMrrUsd(78, 3), 26);
  });

  it('promo Pro $58 → ≈$19.33/mo (÷3)', () => {
    assert.equal(manualPaymentMrrUsd(58, 3), 19.33);
  });

  it('invalid amounts → 0', () => {
    assert.equal(manualPaymentMrrUsd(0, 3), 0);
    assert.equal(manualPaymentMrrUsd(-10, 12), 0);
  });
});
