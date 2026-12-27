/** One time window of a cancellation policy. Amounts in paise. */
export interface CancellationWindow {
  /** Applies when cancelled at least this many hours before pickup. */
  minHoursBefore: number;
  /** Share of the fare kept, 0-100. */
  chargePercent: number;
  /** Added to the percentage charge. */
  fixedChargePaise: number;
}

export interface CancellationTerms {
  windows: CancellationWindow[];
  noShowChargePercent: number;
}

export interface CancellationCharge {
  chargePaise: number;
  /** The percentage applied (window or no-show). */
  chargePercent: number;
  /** Hours from cancellation to pickup (negative after pickup time). */
  hoursBeforePickup: number;
  /** The window used, or null when the no-show charge applied. */
  window: CancellationWindow | null;
  noShow: boolean;
}

/**
 * What is kept from `totalPaise` when a booking is cancelled at `cancelledAt`
 * (SRS §20, BR-011). After pickup time, or for a no-show, the no-show
 * percentage applies; otherwise the first window, largest `minHoursBefore`
 * first, that the cancellation falls in. Never more than the total.
 */
export function cancellationCharge(
  terms: CancellationTerms,
  input: {
    totalPaise: number;
    pickupAt: Date;
    cancelledAt: Date;
    noShow?: boolean;
  },
): CancellationCharge {
  const hoursBeforePickup =
    (input.pickupAt.getTime() - input.cancelledAt.getTime()) / 3_600_000;
  const noShow = input.noShow === true || hoursBeforePickup < 0;

  let window: CancellationWindow | null = null;
  let percent = terms.noShowChargePercent;
  let fixed = 0;
  if (!noShow) {
    window =
      [...terms.windows]
        .sort((a, b) => b.minHoursBefore - a.minHoursBefore)
        .find((w) => hoursBeforePickup >= w.minHoursBefore) ?? null;
    // Policies always have a 0-hour window (validated), so this is a safeguard.
    percent = window?.chargePercent ?? terms.noShowChargePercent;
    fixed = window?.fixedChargePaise ?? 0;
  }

  const chargePaise = Math.min(
    input.totalPaise,
    Math.round((input.totalPaise * percent) / 100) + fixed,
  );
  return {
    chargePaise: Math.max(0, chargePaise),
    chargePercent: percent,
    hoursBeforePickup,
    window,
    noShow,
  };
}

/** Problems with a policy's windows, for a 400 (empty = valid). */
export function windowProblems(windows: CancellationWindow[]): string[] {
  const problems: string[] = [];
  if (windows.length === 0) problems.push('At least one window is required');
  const hours = windows.map((w) => w.minHoursBefore);
  if (new Set(hours).size !== hours.length) {
    problems.push('Each window needs a different minHoursBefore');
  }
  if (!hours.includes(0)) {
    problems.push(
      'A window with minHoursBefore 0 is required (up to pickup time)',
    );
  }
  return problems;
}
