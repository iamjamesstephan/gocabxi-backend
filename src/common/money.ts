/**
 * Money crosses the API in rupees (e.g. 1300, 12.5) and is stored as integer
 * paise (₹1 = 100 paise), so arithmetic in the database and the fare
 * calculator stays exact. Formatting such as "₹1,26,500" is for display only.
 */
export const toPaise = (rupees: number): number => Math.round(rupees * 100);

export const toRupees = (paise: number): number => paise / 100;

/** Basis points ↔ percent: 500 bp = 5%. */
export const percentToBp = (percent: number): number =>
  Math.round(percent * 100);
export const bpToPercent = (bp: number): number => bp / 100;
