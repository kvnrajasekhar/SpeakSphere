import React, { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  MessageSquare,
  PackagePlus,
  RefreshCw,
} from 'lucide-react';
import Badge from '../../components/common/Badge';
import { formatInr, formatTemplate } from '../../i18n/translations';

export default function InventoryAdjustmentCard({
  candidateActions = new Map(),
  active,
  pending = [],
  selectedCandidateId,
  onSelectCandidate,
  savedReceipt,
  onClearSavedReceipt,
  onConfirm,
  onCancel,
  onClarify,
  language = 'en',
  t,
}) {
  const [clarifyAnswer, setClarifyAnswer] = useState('');
  const [clarifying, setClarifying] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  if (!active && savedReceipt) {
    return (
      <section
        aria-label="Inventory update"
        className="bg-surface border border-stoneBorder rounded-xl p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3 border-b border-stoneBorder pb-3">
          <div className="space-y-1">
            <Badge variant="emerald">
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Inventory updated</span>
            </Badge>
            <h2 className="text-lg font-semibold text-ink">
              {savedReceipt.itemSummary || t.activity?.statusStockAdded || 'Stock added'}
            </h2>
          </div>
        </div>


        <button
          type="button"
          onClick={onClearSavedReceipt}
          className="min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder text-sm font-medium text-inkSecondary hover:text-ink hover:bg-surfaceHover"
        >
          Done
        </button>
      </section>
    );
  }

  if (!active) return null;

  const isTerminal = active.postingStatus === 'POSTED' || active.postingStatus === 'CANCELLED';
  const needsReview = active.postingStatus === 'NEEDS_REVIEW' || active.validationStatus === 'NEEDS_REVIEW';
  const canConfirm = active.postingStatus === 'PENDING_CONFIRMATION' && !isTerminal;
  const items = Array.isArray(active.snapshot.items) ? active.snapshot.items : [];
  const isUpdate = active.snapshot.transaction_type === 'stock_adjustment';
  const isBill = Boolean(active.snapshot.supplier_bill);
  const actionLabel = isUpdate ? 'Update inventory' : 'Add to inventory';

  const handleClarifySubmit = async (e) => {
    e.preventDefault();
    if (!clarifyAnswer.trim() || clarifying || isTerminal) return;
    setClarifying(true);
    try {
      await onClarify(active.candidateId, clarifyAnswer.trim(), active.revision);
      setClarifyAnswer('');
    } finally {
      setClarifying(false);
    }
  };

  const handleConfirm = async () => {
    if (confirming || !canConfirm) return;
    setConfirming(true);
    try {
      await onConfirm(active);
    } finally {
      setConfirming(false);
    }
  };

  const handleCancel = async () => {
    if (cancelling || isTerminal) return;
    setCancelling(true);
    try {
      await onCancel(active);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <section
      aria-label="Inventory adjustment"
      className="bg-surface border border-stoneBorder rounded-xl p-4 sm:p-5 space-y-4"
    >
      {pending.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-2 border-b border-stoneBorder">
          {pending.map((item, idx) => {
            const snap = item.extracted_snapshot || item.candidate || {};
            const isSelected = item.candidate_id === active.candidateId;
            const firstItem = snap.items?.[0]?.item_name || 'Stock item';
            return (
              <button
                key={item.candidate_id}
                type="button"
                onClick={() => onSelectCandidate(item.candidate_id)}
                className={`min-h-[36px] px-3 py-1 rounded-lg text-sm font-medium whitespace-nowrap border ${
                  isSelected
                    ? 'bg-tealBrand text-white border-tealBrand'
                    : 'bg-surfaceMuted text-ink border-stoneBorder hover:bg-surfaceHover'
                }`}
              >
                #{idx + 1} {firstItem}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-start justify-between gap-3 border-b border-stoneBorder pb-3">
        <div className="min-w-0 space-y-1">
          <Badge variant={needsReview ? 'amber' : 'teal'}>
            <PackagePlus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isUpdate ? 'Inventory adjustment' : 'Inventory restock'}</span>
          </Badge>
          <h2 className="text-lg font-semibold text-ink break-words">
            {items.map((it) => it.item_name).filter(Boolean).join(', ') || 'Stock update'}
          </h2>
          {isBill ? (
            <p className="text-sm text-inkSecondary break-words">
              {t.inventory.supplier}: {active.snapshot.supplier_name || '—'}
              {' · '}
              {active.snapshot.invoice_number
                ? `${t.inventory.billNumber}: ${active.snapshot.invoice_number}`
                : t.inventory.noBillNumber}
              {active.snapshot.transaction_date && ` · ${active.snapshot.transaction_date}`}
            </p>
          ) : active.snapshot.supplier_name && (
            <p className="text-xs text-inkSecondary">Source: {active.snapshot.supplier_name}</p>
          )}
        </div>
      </div>

      {items.length > 0 && (
        <div className="border border-stoneBorder rounded-lg overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-surfaceMuted text-inkSecondary border-b border-stoneBorder">
              <tr>
                <th className="px-3 py-2 font-medium">{t.review.itemsHeading}</th>
                <th className="px-3 py-2 font-medium text-right">{t.review.qty}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stoneBorder">
              {items.map((it, idx) => (
                <tr key={idx}>
                  <td className="px-3 py-2 font-medium text-ink">
                    <div>{it.item_name}</div>
                    {it.variant_label && (
                      <div className="text-xs text-inkSecondary">{it.variant_label}</div>
                    )}
                    {isBill && Number(it.unit_cost) > 0 && (
                      <div className="text-xs text-inkSecondary">
                        {it.previous_unit_cost != null
                          ? formatTemplate(t.inventory.costChange, {
                            old: formatInr(it.previous_unit_cost, language), new: formatInr(it.unit_cost, language) })
                          : `${t.inventory.billCost}: ${formatInr(it.unit_cost, language)}`}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums font-semibold text-ink">
                    {Number(it.quantity) > 0 ? '+' : ''}{it.quantity} {it.unit || ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {active.stockWarnings?.map((warning) => <div key={warning.variant_id} role="status" className="rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)] p-3 text-sm">
        {warning.code === 'DUPLICATE_BILL' ? <p>{t.inventory.duplicateBill}</p> : <>
        <strong>{warning.item_name} ({warning.variant_label})</strong>
        <p>{t.inventory.projected}: {warning.projected} {warning.unit}; {t.inventory.reorderLevel}: {warning.reorder_level}</p></>}
      </div>)}

      {active.validationWarnings?.length > 0 && (
        <div className="bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] rounded-lg p-3.5 text-sm flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>{active.validationWarnings.join(', ')}</div>
        </div>
      )}

      {active.snapshot.clarification_question && (
        <div className="bg-tealBrand-tint border border-[#B9D8D4] text-ink rounded-lg p-3.5 text-sm flex items-start gap-2.5">
          <MessageSquare className="w-4 h-4 text-tealBrand shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <div className="font-semibold text-tealBrand">{t.review.clarificationLabel}</div>
            <div className="mt-0.5">{active.snapshot.clarification_question}</div>
          </div>
        </div>
      )}

      {active.postingStatus === 'NEEDS_REVIEW' && !isTerminal && (
        <form onSubmit={handleClarifySubmit} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={clarifyAnswer}
            onChange={(e) => setClarifyAnswer(e.target.value)}
            placeholder={t.review.clarifyPlaceholder}
            required
            maxLength={1000}
            className="flex-1 min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3.5 py-2 text-base text-ink"
          />
          <button
            type="submit"
            disabled={clarifying}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-tealBrand text-tealBrand hover:bg-tealBrand-tint text-sm font-semibold shrink-0 disabled:opacity-50"
          >
            {clarifying ? t.review.sendingClarify : t.review.sendClarify}
          </button>
        </form>
      )}


      <div className="pt-3 border-t border-stoneBorder flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
        <button
          type="button"
          disabled={candidateActions.has(active.candidateId) || cancelling || confirming || isTerminal}
          onClick={handleCancel}
          className="min-h-[48px] px-4 py-2.5 rounded-xl border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-base font-medium disabled:opacity-50"
        >
          {cancelling ? t.review.cancelling : t.review.cancelDraft}
        </button>

        <button
          type="button"
          disabled={candidateActions.has(active.candidateId) || !canConfirm || confirming || cancelling}
          onClick={handleConfirm}
          className="min-h-[48px] px-6 py-2.5 rounded-xl bg-tealBrand hover:bg-tealBrand-hover text-white text-base font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {confirming && <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />}
          <span>{confirming ? 'Updating inventory…' : actionLabel}</span>
        </button>
      </div>
    </section>
  );
}
