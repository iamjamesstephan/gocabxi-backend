import { billedTo, escape, inr } from '../billing/invoice-html.js';
import type { CreditNotesService } from './credit-notes.service.js';

type CreditNoteView = Awaited<ReturnType<CreditNotesService['get']>>;

const date = (d: Date | string) =>
  new Date(d).toLocaleDateString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

/** A printable GST credit note ("Save as PDF" downloads it). Every value is escaped. */
export function creditNoteHtml(n: CreditNoteView): string {
  const s = n.supplier as Record<string, string>;
  const c = n.customer as Record<string, string | null>;
  const tax = n.interState
    ? `<tr><td>IGST @ ${n.gstRatePercent}%</td><td class="r">${inr(n.igst)}</td></tr>`
    : `<tr><td>CGST @ ${n.gstRatePercent / 2}%</td><td class="r">${inr(n.cgst)}</td></tr>
       <tr><td>SGST @ ${n.gstRatePercent / 2}%</td><td class="r">${inr(n.sgst)}</td></tr>`;
  const settled =
    n.settlement === 'refund'
      ? 'Refunded to the original payment.'
      : n.settlement === 'statement'
        ? 'Credited on the next account statement.'
        : 'Settled separately.';
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">
<title>Credit note ${escape(n.number)}</title>
<style>
 body{font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2433;max-width:760px;margin:24px auto;padding:0 16px}
 h1{font-size:20px;margin:0 0 4px} .muted{color:#5b6475;font-size:12px}
 .head{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #1d2433;padding-bottom:12px;margin-bottom:16px}
 table{width:100%;border-collapse:collapse;margin-top:12px} td,th{padding:6px 4px;border-bottom:1px solid #e3e7ee;text-align:left}
 .r{text-align:right} tfoot td{font-weight:600} .grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}
 @media print{body{margin:0}}
</style></head><body>
<div class="head">
 <div><h1>Credit Note</h1><div>${escape(s.legalName)}</div><div class="muted">${escape(s.address)}</div>
  <div class="muted">GSTIN: ${escape(s.gstin)} · State: ${escape(s.state)}</div></div>
 <div class="r"><div><strong>${escape(n.number)}</strong></div><div class="muted">Date: ${escape(date(n.issuedAt))}</div>
  <div class="muted">Against invoice ${escape(n.invoiceNumber)} of ${escape(date(n.invoiceDate))}</div>
  <div class="muted">Booking: ${escape(n.bookingReference)}</div></div>
</div>
<div class="grid">
 <div><div class="muted">Issued to</div>${billedTo(c)}</div>
 <div><div class="muted">Place of supply</div><div>${escape(n.placeOfSupply)}</div><div class="muted">SAC ${escape(n.sac)} · Passenger transport</div></div>
</div>
<p><span class="muted">Reason:</span> ${escape(n.reason)}</p>
<table><thead><tr><th>Description</th><th class="r">Amount</th></tr></thead>
<tbody>
 <tr><td>Fare reduced (taxable value)</td><td class="r">${inr(n.taxableValue)}</td></tr>
 ${n.nonTaxable ? `<tr><td>Tolls and parking (at cost, not taxable)</td><td class="r">${inr(n.nonTaxable)}</td></tr>` : ''}
 ${tax}
</tbody>
<tfoot><tr><td>Total credited</td><td class="r">${inr(n.total)}</td></tr></tfoot></table>
<p class="muted">${settled} This is a computer-generated credit note.</p>
</body></html>`;
}
