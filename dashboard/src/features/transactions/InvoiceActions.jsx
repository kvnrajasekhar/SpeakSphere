import React, { useState } from 'react';
import { Download, FileText, RefreshCw, Share2 } from 'lucide-react';
import { createInvoice, fetchInvoicePdfBlob } from '../../api/dashboardApi';
import { formatInr } from '../../i18n/translations';

const BUTTON =
  'min-h-[44px] px-3.5 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50';

/** A saved sale gets an invoice only when the owner asks: preview it, check the name, then generate. */
export default function InvoiceActions({ txn, onCreated, language = 'en', t }) {
  const [number, setNumber] = useState(txn.invoice_number || '');
  const [buyerName, setBuyerName] = useState(null); // null while the preview is closed
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const invoiceNumber = txn.invoice_number || number;

  const run = async (action, failure) => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      await action();
    } catch (err) {
      // Closing the native share sheet is not an error.
      if (err?.name !== 'AbortError') setNotice(failure);
    } finally {
      setBusy(false);
    }
  };

  const handleGenerate = (e) => {
    e.preventDefault();
    run(async () => {
      const invoice = await createInvoice(txn.txn_id, buyerName.trim());
      setNumber(invoice.invoice_number);
      setBuyerName(null);
      onCreated?.();
    }, t.invoice.failed);
  };

  const handleDownload = () => run(async () => {
    const { blob, filename } = await fetchInvoicePdfBlob(txn.txn_id);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, t.invoice.pdfFailed);

  const handleShare = () => run(async () => {
    const { blob, filename } = await fetchInvoicePdfBlob(txn.txn_id);
    const file = new File([blob], filename, { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ title: filename, text: invoiceNumber, files: [file] });
    } else {
      setNotice(t.review.shareUnsupported);
    }
  }, t.review.shareUnsupported);

  if (!invoiceNumber && txn.undone) return null;

  const message = notice && <p role="status" className="w-full text-sm text-[#92400E]">{notice}</p>;

  if (invoiceNumber) {
    return (
      <>
        <span className="text-sm font-medium text-ink tabular-nums">{t.invoice.title} {invoiceNumber}</span>
        <button type="button" disabled={busy} onClick={handleDownload} className={BUTTON}>
          {busy ? (
            <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <Download className="w-4 h-4 text-tealBrand" aria-hidden="true" />
          )}
          <span>{t.activity.invoiceBtn}</span>
        </button>
        <button type="button" disabled={busy} onClick={handleShare} className={BUTTON}>
          <Share2 className="w-4 h-4 text-tealBrand" aria-hidden="true" />
          <span>{t.activity.shareBtn}</span>
        </button>
        {message}
      </>
    );
  }

  if (buyerName === null) {
    return (
      <button type="button" onClick={() => setBuyerName(txn.party_name || '')} className={BUTTON}>
        <FileText className="w-4 h-4 text-tealBrand" aria-hidden="true" />
        <span>{t.invoice.create}</span>
      </button>
    );
  }

  const money = (minor) => formatInr((minor || 0) / 100, language);
  const paidBy = [...new Set((txn.payments || []).map((p) => t.invoice.methods[p.method] || p.method))].join(', ');
  const rows = [
    txn.discount_minor > 0 && [t.invoice.discount, `−${money(txn.discount_minor)}`],
    txn.tax_minor > 0 && [t.invoice.tax, money(txn.tax_minor)],
    [t.activity.totalLabel, money(txn.total_minor), true],
    txn.received_minor > 0 && [paidBy ? `${t.invoice.paid} (${paidBy})` : t.invoice.paid, money(txn.received_minor)],
    txn.credit_minor > 0 && [t.activity.creditLabel, money(txn.credit_minor)],
  ].filter(Boolean);

  return (
    <form onSubmit={handleGenerate} className="w-full bg-surfaceMuted border border-stoneBorder rounded-xl p-4 space-y-3 text-sm text-ink">
      <div className="flex flex-wrap justify-between gap-x-3">
        <h3 className="font-semibold text-base">{t.invoice.preview}</h3>
        <span className="text-inkSecondary tabular-nums">{txn.business_date}</span>
      </div>
      <label className="block font-medium">
        {t.invoice.name}
        <input
          type="text"
          required
          pattern=".*\S.*"
          maxLength={150}
          value={buyerName}
          onChange={(e) => setBuyerName(e.target.value)}
          className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
        />
        <span className="mt-1 block text-xs font-normal text-inkSecondary">{t.invoice.nameHint}</span>
      </label>
      <p className="tabular-nums">{t.invoice.phone}: {txn.party_phone}</p>
      <ul className="divide-y divide-stoneBorder border-y border-stoneBorder">
        {(txn.line_items || []).map((item, i) => (
          <li key={i} className="py-2 flex justify-between gap-3 tabular-nums">
            <span className="min-w-0 break-words">
              {item.item_name}
              <span className="block text-xs text-inkSecondary">
                {Number(item.quantity)} {item.unit} × {formatInr(item.unit_price, language)}
              </span>
            </span>
            <span className="shrink-0">{formatInr(item.subtotal, language)}</span>
          </li>
        ))}
      </ul>
      <dl className="space-y-1 tabular-nums">
        {rows.map(([label, value, strong]) => (
          <div key={label} className={`flex justify-between gap-3 ${strong ? 'font-semibold text-base' : ''}`}>
            <dt className="min-w-0 break-words">{label}</dt>
            <dd className="shrink-0">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-inkSecondary">{t.invoice.lockHint}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={busy}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white font-semibold inline-flex items-center gap-2 disabled:opacity-50"
        >
          {busy && <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />}
          <span>{busy ? t.invoice.generating : t.invoice.generate}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBuyerName(null);
            setNotice('');
          }}
          className={BUTTON}
        >
          {t.invoice.notNow}
        </button>
      </div>
      {message}
    </form>
  );
}
