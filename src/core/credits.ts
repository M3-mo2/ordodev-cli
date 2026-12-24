/** Credit-unit helpers: 1 credit = $0.03 (3 cents). Display only rounds; state keeps decimals. */

export const CENTS_PER_CREDIT = 3;
export const USD_PER_CREDIT = CENTS_PER_CREDIT / 100;

export function creditsFromCents(cents: number): number {
  return cents / CENTS_PER_CREDIT;
}

/** Prefer explicit decimal credits, otherwise convert legacy cents (cents / 3). */
export function resolveCredits(credits: unknown, cents: unknown): number | undefined {
  if (typeof credits === 'number' && Number.isFinite(credits)) return credits;
  if (typeof cents === 'number' && Number.isFinite(cents)) return creditsFromCents(cents);
  return undefined;
}

/** Round persisted credit decimals to 6 places without ever turning them into integers. */
export function roundCredits(value: number): number {
  if (!Number.isFinite(value)) return value;
  return Number(value.toFixed(6));
}

export interface FormatCreditsOptions {
  /** Maximum decimal places (defaults to 4 for cost-style amounts). */
  decimals?: number;
  ascii?: boolean;
  /** Set false to omit the trailing " cr" unit (e.g. for the /whoami sentence). */
  suffix?: boolean;
}

/**
 * Format a decimal credit amount for display.
 * Keeps at least 2 decimals, trims trailing zeros up to the max, and never hides a
 * tiny non-zero amount as 0.00 (it switches to up to 6 decimals instead).
 */
export function formatCredits(
  value: number | null | undefined,
  options: FormatCreditsOptions = {},
): string {
  const maxDecimals = Math.max(0, options.decimals ?? 4);
  const unknown = options.ascii ? '-' : '—';
  if (value === null || value === undefined || !Number.isFinite(value)) return unknown;
  const minDecimals = Math.min(2, maxDecimals);
  let amount: string;
  if (value === 0) {
    amount = maxDecimals === 0 ? '0' : (0).toFixed(minDecimals);
  } else if (Number(value.toFixed(maxDecimals)) === 0) {
    const fixed = value.toFixed(6);
    const [intPart, rawFraction = ''] = fixed.split('.');
    let fraction = rawFraction;
    while (fraction.length > Math.max(4, minDecimals) && fraction.endsWith('0')) {
      fraction = fraction.slice(0, -1);
    }
    amount = `${intPart}.${fraction}`;
  } else {
    const [intPart, rawFraction = ''] = value.toFixed(maxDecimals).split('.');
    let fraction = rawFraction;
    while (fraction.length > minDecimals && fraction.endsWith('0')) {
      fraction = fraction.slice(0, -1);
    }
    amount = fraction.length > 0 ? `${intPart}.${fraction}` : intPart!;
  }
  return options.suffix === false ? amount : `${amount} cr`;
}

export function formatBalanceCredits(
  value: number | null | undefined,
  ascii = false,
): string {
  return formatCredits(value, { decimals: 2, ascii });
}

export function formatCostCredits(
  value: number | null | undefined,
  ascii = false,
): string {
  return formatCredits(value, { decimals: 4, ascii });
}

export function creditsToUsd(credits: number): number {
  return credits * USD_PER_CREDIT;
}

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

export function formatDualBalance(credits: number | null | undefined): string {
  if (credits === null || credits === undefined || !Number.isFinite(credits)) return '—';
  const usd = formatUsd(creditsToUsd(credits));
  const exact = formatCredits(credits, { decimals: 6, suffix: false });
  return `${usd} (${exact} كريدت)`;
}

export function formatApproxUsd(credits: number | null | undefined): string {
  if (credits === null || credits === undefined || !Number.isFinite(credits)) return '≈$—';
  return `≈${formatUsd(creditsToUsd(credits))}`;
}
