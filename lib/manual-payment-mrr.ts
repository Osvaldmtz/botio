/**
 * Monthly MRR contribution from a lump-sum manual payment.
 * Uses months_covered when set; otherwise 12 (legacy annual assumption).
 */
export function manualPaymentMrrUsd(
  amountUsd: number,
  monthsCovered?: number | null,
): number {
  const amount = Number(amountUsd);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const months =
    monthsCovered != null && Number.isFinite(Number(monthsCovered)) && Number(monthsCovered) >= 1
      ? Number(monthsCovered)
      : 12;
  return Math.round((amount / months) * 100) / 100;
}
