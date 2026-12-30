import type { BillingService } from './billing.service.js';

type InvoiceView = ReturnType<BillingService['invoiceView']> & {
  creditNotes?: { number: string; total: number }[];
  netTotal?: number;
};

export const escape = (v: unknown) =>
  (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const inr = (n: number) =>
  '₹' +
  n.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/**
 * A printable GST tax invoice (the browser's "Save as PDF" makes the download).
 * Every value is escaped.
 */
export function invoiceHtml(i: InvoiceView): string {
  const s = i.supplier as Record<string, string>;
  const c = i.customer as Record<string, string | null>;
  const issued = new Date(i.issuedAt).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
  const rows = i.lines
    .map(
      (l) =>
        `<tr><td>${escape(l.description)}${l.taxable ? '' : ' <small>(at cost, not taxable)</small>'}</td><td class="r">${inr(l.amount)}</td></tr>`,
    )
    .join('');
  const tax = i.interState
    ? `<tr><td>IGST @ ${i.gstRatePercent}%</td><td class="r">${inr(i.igst)}</td></tr>`
    : `<tr><td>CGST @ ${i.gstRatePercent / 2}%</td><td class="r">${inr(i.cgst)}</td></tr>
       <tr><td>SGST @ ${i.gstRatePercent / 2}%</td><td class="r">${inr(i.sgst)}</td></tr>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<title>Invoice ${escape(i.number)}</title>
<style>
 body{font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2433;max-width:760px;margin:24px auto;padding:0 16px}
 h1{font-size:20px;margin:0 0 4px} .muted{color:#5b6475;font-size:12px}
 .head{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #1d2433;padding-bottom:12px;margin-bottom:16px}
 table{width:100%;border-collapse:collapse;margin-top:12px} td,th{padding:6px 4px;border-bottom:1px solid #e3e7ee;text-align:left}
 .r{text-align:right} tfoot td{font-weight:600} .grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}
 @media print{body{margin:0}}
</style></head><body>
<div class="head">
 <div><h1>Tax Invoice</h1><div>${escape(s.legalName)}</div><div class="muted">${escape(s.address)}</div>
  <div class="muted">GSTIN: ${escape(s.gstin)} · State: ${escape(s.state)}</div></div>
 <div class="r"><div><strong>${escape(i.number)}</strong></div><div class="muted">Date: ${escape(issued)}</div>
  <div class="muted">Booking: ${escape(i.bookingReference)}</div></div>
</div>
<div class="grid">
 <div><div class="muted">Billed to</div>${billedTo(c)}</div>
 <div><div class="muted">Place of supply</div><div>${escape(i.placeOfSupply)}</div><div class="muted">SAC ${escape(i.sac)} · Passenger transport</div></div>
</div>
<table><thead><tr><th>Description</th><th class="r">Amount</th></tr></thead>
<tbody>${rows}</tbody>
<tfoot>
 <tr><td>Taxable value</td><td class="r">${inr(i.taxableValue)}</td></tr>
 ${tax}
 <tr><td>Total</td><td class="r">${inr(i.total)}</td></tr>
 <tr><td>Paid</td><td class="r">${inr(i.paid)}</td></tr>
</tfoot></table>
${
  i.creditNotes?.length
    ? `<p class="muted">Credit notes against this invoice: ${i.creditNotes
        .map((n) => `${escape(n.number)} (${inr(n.total)})`)
        .join(', ')}. Net: ${inr(i.netTotal ?? i.total)}.</p>`
    : ''
}
<p class="muted">This is a computer-generated invoice.</p>
</body></html>`;
}

/** The buyer: a company with its GSTIN (B2B), or the customer. */
export function billedTo(c: Record<string, string | null>): string {
  if (c.gstin || c.address) {
    return `<div>${escape(c.name)}</div><div class="muted">${escape(c.address)}</div>
  <div class="muted">GSTIN: ${escape(c.gstin) || '—'} · State: ${escape(c.state)}</div>
  ${c.employee ? `<div class="muted">Employee: ${escape(c.employee)}${c.costCenter ? ` · Cost center: ${escape(c.costCenter)}` : ''}</div>` : ''}`;
  }
  return `<div>${escape(c.name)}</div><div class="muted">${escape(c.mobile)} ${escape(c.email)}</div>`;
}
