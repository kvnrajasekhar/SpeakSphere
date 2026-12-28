import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  CheckCircle2,
  Download,
  Edit3,
  FileText,
  MessageSquare,
  RefreshCw,
  Share2,
  ShieldAlert,
  X,
} from 'lucide-react';
import Badge from '../../components/common/Badge';
import InventoryAdjustmentCard from './InventoryAdjustmentCard';
import { fetchInvoicePdfBlob } from '../../api/dashboardApi';
import { formatInr, formatTemplate } from '../../i18n/translations';

const nameKey = (name) => String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();

const INVENTORY_TYPES = new Set(['stock_added', 'stock_adjustment']);

function normalizeCandidate(cand) {
  if (!cand) return null;
  const snapshot = cand.extracted_snapshot || cand.candidate || {};
  const revision = cand.revision || cand.snapshot_sha256 || '';
  return {
    candidateId: cand.candidate_id || '',
    revision,
    postingStatus: cand.posting_status || cand.status || 'PENDING_CONFIRMATION',
    validationStatus: cand.validation_status || snapshot.validation_status || '',
    validationWarnings: cand.validation_warnings || snapshot.validation_warnings || [],
    stockWarnings: cand.stock_warnings || [],
    snapshot,
  };
}

export default function SaleReviewCard({
  candidateActions = new Map(),
  candidates = [],
  parties = [],
  selectedCandidateId,
  onSelectCandidate,
  validationByCandidate = {},
  savedReceipt,
  onClearSavedReceipt,
  conversationId,
  requestId,
  onApproveException,
  onConfirmSale,
  onCancelDraft,
  onClarifyCandidate,
  onReviewCandidate,
  guidedFocusActive = false,
  onDismissGuidedFocus,
  language = 'en',
  t,
}) {
  const pending = candidates.filter(
    (c) => ['PENDING_CONFIRMATION', 'NEEDS_REVIEW'].includes(c.posting_status)
  );
  const activeRaw =
    pending.find((c) => c.candidate_id === selectedCandidateId) || pending[0] || null;
  const active = normalizeCandidate(activeRaw);

  const [clarifyAnswer, setClarifyAnswer] = useState('');
  const [clarifying, setClarifying] = useState(false);

  const [isEditing, setIsEditing] = useState(false);
  const [buyerName, setBuyerName] = useState('');
  const [totalAmount, setTotalAmount] = useState('');
  const [amountPaid, setAmountPaid] = useState('');
  const [creditAmount, setCreditAmount] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [customerChoice, setCustomerChoice] = useState('');
  const [buyerPhone, setBuyerPhone] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [approving, setApproving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const [pdfState, setPdfState] = useState('idle'); // idle | preparing | ready | failed
  const [pdfNotice, setPdfNotice] = useState('');
  const [cachedPdf, setCachedPdf] = useState(null);
  const actionBarRef = useRef(null);

  useEffect(() => {
    if (!guidedFocusActive || !active?.candidateId) return;
    const timer = setTimeout(() => {
      actionBarRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => clearTimeout(timer);
  }, [guidedFocusActive, active?.candidateId, active?.revision]);

  useEffect(() => {
    if (!active) return;
    setBuyerName(active.snapshot.buyer_name || active.snapshot.party_name || '');
    setTotalAmount(active.snapshot.total_amount ?? '');
    setAmountPaid(active.snapshot.amount_paid ?? '');
    setCreditAmount(active.snapshot.credit_amount ?? '');
    setReviewNote('');
    setCustomerChoice(active.snapshot.customer_id || (active.snapshot.new_customer ? 'new' : ''));
    setBuyerPhone(active.snapshot.buyer_phone || '');
    setIsEditing(false);
    setClarifyAnswer('');
  }, [active?.candidateId, active?.revision]);

  useEffect(() => {
    setPdfState('idle');
    setPdfNotice('');
    setCachedPdf(null);
  }, [savedReceipt?.transactionId]);

  const handleDownloadPdf = async () => {
    if (!savedReceipt?.transactionId) return;
    setPdfState('preparing');
    setPdfNotice('');
    try {
      const result = cachedPdf || (await fetchInvoicePdfBlob(savedReceipt.transactionId));
      setCachedPdf(result);
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = result.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setPdfState('ready');
    } catch {
      setPdfState('failed');
    }
  };

  const handleSharePdf = async () => {
    if (!savedReceipt?.transactionId) return;
    setPdfNotice('');
    try {
      const result = cachedPdf || (await fetchInvoicePdfBlob(savedReceipt.transactionId));
      setCachedPdf(result);
      const file = new File([result.blob], result.filename, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: result.filename,
          text: t.review.statusSaved,
          files: [file],
        });
        setPdfState('ready');
      } else {
        setPdfNotice(t.review.shareUnsupported);
      }
    } catch (err) {
      // User cancelling native share sheet is not an error
      if (err?.name === 'AbortError') return;
      setPdfNotice(t.review.shareUnsupported);
    }
  };

  const isInventoryActive = active && INVENTORY_TYPES.has(active.snapshot?.transaction_type);
  const isInventorySaved = !active && savedReceipt?.isInventory;

  if (isInventoryActive || isInventorySaved) {
    return (
      <InventoryAdjustmentCard
        candidateActions={candidateActions}
        active={isInventoryActive ? active : null}
        pending={pending}
        selectedCandidateId={selectedCandidateId}
        onSelectCandidate={onSelectCandidate}
        savedReceipt={isInventorySaved ? savedReceipt : null}
        onClearSavedReceipt={onClearSavedReceipt}
        conversationId={conversationId}
        requestId={requestId}
        onConfirm={onConfirmSale}
        onCancel={onCancelDraft}
        onClarify={onClarifyCandidate}
        language={language}
        t={t}
      />
    );
  }

  if (!active && savedReceipt) {
    return (
      <section
        aria-label={t.review.title}
        className="bg-surface border border-stoneBorder rounded-xl p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3 border-b border-stoneBorder pb-3">
          <div className="space-y-1">
            <Badge variant="emerald">
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{t.review.statusSaved}</span>
            </Badge>
            <h2 className="text-lg font-semibold text-ink">
              {savedReceipt.partyName || t.review.walkIn}
            </h2>
          </div>
          {savedReceipt.totalAmount != null && (
            <div className="text-right">
              <span className="text-2xl font-semibold text-ink tabular-nums">
                {formatInr(savedReceipt.totalAmount, language)}
              </span>
            </div>
          )}
        </div>

        {savedReceipt.negativeStock?.length > 0 && (
          <div role="status" className="bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] rounded-lg p-3.5 text-sm">
            <div className="font-semibold">{t.review.stockWarningTitle}</div>
            <div>{savedReceipt.negativeStock.join(', ')} — {t.review.stockWarningBody}</div>
          </div>
        )}

        <div className="bg-surfaceMuted border border-stoneBorder rounded-xl p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-medium text-ink">
            <FileText className="w-4 h-4 text-tealBrand" aria-hidden="true" />
            <span>
              {pdfState === 'preparing'
                ? t.review.invoicePreparing
                : pdfState === 'failed'
                ? t.review.invoiceFailed
                : t.review.invoiceReady}
            </span>
          </div>

          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              disabled={pdfState === 'preparing'}
              onClick={handleDownloadPdf}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold inline-flex items-center gap-2 disabled:opacity-50"
            >
              {pdfState === 'preparing' ? (
                <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Download className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{pdfState === 'failed' ? t.review.retryPdf : t.review.downloadPdf}</span>
            </button>

            <button
              type="button"
              disabled={pdfState === 'preparing'}
              onClick={handleSharePdf}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
            >
              <Share2 className="w-4 h-4 text-tealBrand" aria-hidden="true" />
              <span>{t.review.shareInvoice}</span>
            </button>
          </div>

          {savedReceipt.invoiceNumber && <p className="text-sm text-inkSecondary">{savedReceipt.invoiceNumber}</p>}
          {pdfNotice && <p className="text-sm text-inkSecondary">{pdfNotice}</p>}
        </div>


        <button
          type="button"
          onClick={onClearSavedReceipt}
          className="min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder text-sm font-medium text-inkSecondary hover:text-ink hover:bg-surfaceHover"
        >
          {t.review.emptyTitle}
        </button>
      </section>
    );
  }

  if (!active) {
    return (
      <section
        aria-label={t.review.title}
        className="bg-surface border border-stoneBorder rounded-xl p-6 text-center space-y-2"
      >
        <FileText className="w-8 h-8 text-tealBrand mx-auto opacity-75" aria-hidden="true" />
        <h2 className="text-lg font-semibold text-ink">{t.review.emptyTitle}</h2>
        <p className="text-base text-inkSecondary max-w-sm mx-auto">{t.review.emptyBody}</p>
      </section>
    );
  }

  const isTerminal = active.postingStatus === 'POSTED' || active.postingStatus === 'CANCELLED';
  const validationInfo = validationByCandidate[active.candidateId];
  const isApprovedForRevision =
    validationInfo?.status === 'OWNER_APPROVED' &&
    (!validationInfo?.revision || validationInfo.revision === active.revision);
  const requiresOwnerApproval =
    !isApprovedForRevision &&
    (validationInfo?.status === 'REQUIRES_OWNER_APPROVAL' ||
      active.validationStatus === 'REQUIRES_OWNER_APPROVAL');
  const needsReview =
    active.postingStatus === 'NEEDS_REVIEW' || active.validationStatus === 'NEEDS_REVIEW';
  const stockWarnings = active.stockWarnings;
  const canConfirm =
    !isTerminal && active.postingStatus === 'PENDING_CONFIRMATION' && !requiresOwnerApproval && !stockWarnings.some((w) => w.blocked);

  const statusBadge = requiresOwnerApproval
    ? { variant: 'amber', label: t.review.statusApprovalRequired }
    : needsReview
    ? { variant: 'amber', label: t.review.statusNeedsReview }
    : canConfirm
    ? { variant: 'teal', label: t.review.statusReady }
    : { variant: 'neutral', label: t.review.statusDraft };

  const items = Array.isArray(active.snapshot.items) ? active.snapshot.items : [];
  const hasNewItem = items.some((it) => !it.sku_id && !it.variant_id);
  const hasNegativeStockWarning = (active.validationWarnings || []).some((w) =>
    String(w).toLowerCase().includes('stock') || String(w).toLowerCase().includes('negative')
  );

  // Two customers can share a name, so credit and repayments show and ask exactly who it is.
  const isRepayment = active.snapshot.transaction_type === 'payment_received';
  const changesBalance = isRepayment || Number(active.snapshot.credit_amount || 0) > 0;
  const customer = parties.find((p) => p.party_id === active.snapshot.customer_id);
  const describeCustomer = (p) => [
    p.phone,
    formatTemplate(t.review.customerOwes, { amount: formatInr(p.current_udhaar_balance, language) }),
  ].filter(Boolean).join(' · ');
  const customerNote = !changesBalance || !(active.snapshot.buyer_name || active.snapshot.party_name) ? ''
    : customer
    ? [
        describeCustomer(customer),
        formatTemplate(t.review.customerWillOwe, {
          amount: formatInr(
            Number(customer.current_udhaar_balance || 0) + (isRepayment
              ? -Number(active.snapshot.amount_paid || 0)
              : Number(active.snapshot.credit_amount || 0)),
            language
          ),
        }),
        !customer.phone && active.snapshot.buyer_phone,
      ].filter(Boolean).join(' · ')
    : active.snapshot.customer_id
    ? ''
    : [t.review.newCustomer, active.snapshot.buyer_phone].filter(Boolean).join(' · ');
  const editChangesBalance = isRepayment || Number(creditAmount || 0) > 0;
  const sameName = editChangesBalance
    ? parties.filter((p) => nameKey(p.display_name) === nameKey(buyerName))
    : [];
  const pickedCustomer = sameName.find((p) => p.party_id === customerChoice);
  const choiceValue = pickedCustomer || customerChoice === 'new' ? customerChoice : '';
  const asksPhone = editChangesBalance && !pickedCustomer?.phone && (sameName.length === 0 || Boolean(choiceValue));

  const handleClarifySubmit = async (e) => {
    e.preventDefault();
    if (!clarifyAnswer.trim() || clarifying) return;
    setClarifying(true);
    try {
      await onClarifyCandidate(active.candidateId, clarifyAnswer.trim(), active.revision);
      setClarifyAnswer('');
    } finally {
      setClarifying(false);
    }
  };

  const handleEditSubmit = async (e) => {
    e.preventDefault();
    if (savingEdit) return;
    setSavingEdit(true);
    try {
      const updated = {
        ...active.snapshot,
        buyer_name: buyerName.trim(),
        party_name: buyerName.trim(),
        customer_id: pickedCustomer?.party_id || null,
        new_customer: sameName.length > 0 && choiceValue === 'new',
        buyer_phone: (asksPhone && buyerPhone.trim()) || null,
        total_amount: totalAmount !== '' ? Number(totalAmount) : active.snapshot.total_amount,
        amount_paid: amountPaid !== '' ? Number(amountPaid) : active.snapshot.amount_paid,
        credit_amount: creditAmount !== '' ? Number(creditAmount) : active.snapshot.credit_amount,
      };
      await onReviewCandidate(
        active.candidateId,
        updated,
        reviewNote.trim() || 'Reviewed in SpeakSphere workspace',
        active.revision
      );
      setIsEditing(false);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleApprove = async () => {
    if (approving || !validationInfo?.policy_digest) return;
    setApproving(true);
    try {
      await onApproveException(active.candidateId, active.revision, validationInfo.policy_digest);
    } finally {
      setApproving(false);
    }
  };

  const handleConfirm = async () => {
    if (confirming || !canConfirm) return;
    setConfirming(true);
    try {
      await onConfirmSale(active);
    } finally {
      setConfirming(false);
    }
  };

  const handleCancel = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await onCancelDraft(active);
    } finally {
      setCancelling(false);
    }
  };

  return (
    <section
      aria-label={t.review.title}
      className="bg-surface border border-stoneBorder rounded-xl p-4 sm:p-5 space-y-4"
    >
      {/* Queue switcher when multiple drafts are pending */}
      {pending.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-2 border-b border-stoneBorder">
          <span className="text-xs font-medium text-inkSecondary shrink-0">
            {formatTemplate(t.review.queueCount, { count: pending.length })}
          </span>
          {pending.map((item, idx) => {
            const snap = item.extracted_snapshot || item.candidate || {};
            const isSelected = item.candidate_id === active.candidateId;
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
                #{idx + 1} {snap.buyer_name || snap.party_name || t.review.walkIn}
              </button>
            );
          })}
        </div>
      )}

      {/* Receipt Header */}
      <div className="flex items-start justify-between gap-3 border-b border-stoneBorder pb-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={statusBadge.variant}>{statusBadge.label}</Badge>
          </div>
          <p className="text-sm text-inkSecondary">{t.review.customerLabel}</p>
          <h2 className="text-lg font-semibold text-ink break-words">
            {active.snapshot.buyer_name || active.snapshot.party_name || t.review.walkIn}
          </h2>
          {customerNote && <p className="text-sm text-inkSecondary break-words tabular-nums">{customerNote}</p>}
        </div>

        <div className="text-right shrink-0">
          <p className="text-sm text-inkSecondary">{t.review.totalAmount}</p>
          <p className="text-2xl sm:text-[28px] font-semibold text-ink tabular-nums leading-tight">
            {active.snapshot.total_amount == null
              ? '—'
              : formatInr(active.snapshot.total_amount, language)}
          </p>
        </div>
      </div>

      {/* Line Items Table */}
      {items.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-inkSecondary">{t.review.itemsHeading}</h3>
          <div className="border border-stoneBorder rounded-lg overflow-hidden">
            <table className="w-full text-left text-sm">
              <thead className="bg-surfaceMuted text-inkSecondary border-b border-stoneBorder">
                <tr>
                  <th className="px-3 py-2 font-medium">{t.review.itemsHeading}</th>
                  <th className="px-2 py-2 font-medium text-right">{t.review.qty}</th>
                  <th className="px-2 py-2 font-medium text-right">{t.review.price}</th>
                  <th className="px-3 py-2 font-medium text-right">{t.review.lineTotal}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stoneBorder">
                {items.map((it, idx) => {
                  const lineTotal =
                    it.line_total ?? Number(it.quantity || 0) * Number(it.unit_price || 0);
                  return (
                    <tr key={idx}>
                      <td className="px-3 py-2 font-medium text-ink">
                        <div>{it.item_name}</div>
                        {it.variant_label && (
                          <div className="text-xs text-inkSecondary">{it.variant_label}</div>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums text-ink">
                        {it.quantity} {it.unit || ''}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums text-inkSecondary">
                        {it.unit_price != null ? formatInr(it.unit_price, language) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums font-semibold text-ink">
                        {formatInr(lineTotal, language)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Payment Split */}
      <div className="grid grid-cols-2 gap-3 bg-surfaceMuted border border-stoneBorder rounded-lg p-3.5 text-sm">
        <div>
          <div className="text-inkSecondary">{t.review.paidAmount}</div>
          <div className="text-base font-semibold text-ink tabular-nums mt-0.5">
            {formatInr(active.snapshot.amount_paid ?? active.snapshot.cash_amount ?? 0, language)}
          </div>
        </div>
        <div>
          <div className="text-inkSecondary">{t.review.creditAmount}</div>
          <div className="text-base font-semibold text-[#92400E] tabular-nums mt-0.5">
            {formatInr(active.snapshot.credit_amount ?? 0, language)}
          </div>
        </div>
      </div>

      {/* Notices & Warnings */}
      {hasNewItem && (
        <p className="text-sm text-inkSecondary bg-surfaceMuted border border-stoneBorder rounded-lg px-3.5 py-2.5">
          {t.review.newItemNotice}
        </p>
      )}

      {stockWarnings.length > 0 && <div role="status" aria-live="polite" className="space-y-2">
        {stockWarnings.map((warning) => <div key={warning.variant_id} className="rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)] p-3 text-sm">
          <p className="font-semibold">{warning.item_name} ({warning.variant_label})</p>
          <p>{t.inventory.available}: {warning.available} {warning.unit}; {t.inventory.requested}: {warning.requested}</p>
          {Number(warning.shortfall) > 0 ? <p>{t.inventory.shortage}: {warning.shortfall} {warning.unit}</p>
            : <p>{t.inventory.projected}: {warning.projected} {warning.unit}; {t.inventory.reorderLevel}: {warning.reorder_level}</p>}
          {warning.blocked && <p>{t.review.statusNeedsReview}</p>}
        </div>)}
      </div>}

      {hasNegativeStockWarning && stockWarnings.length === 0 && (
        <div className="bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] rounded-lg p-3.5 text-sm flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <div className="font-semibold">{t.review.stockWarningTitle}</div>
            <div>{t.review.stockWarningBody}</div>
          </div>
        </div>
      )}

      {active.validationWarnings?.length > 0 && !hasNegativeStockWarning && (
        <div className="bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] rounded-lg p-3.5 text-sm flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div>{active.validationWarnings.join(', ')}</div>
        </div>
      )}

      {/* Policy Exception Approval */}
      {requiresOwnerApproval && (
        <div className="bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] rounded-xl p-4 space-y-3 text-sm">
          <div className="flex items-start gap-2.5">
            <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <div className="font-semibold">{t.review.policyTitle}</div>
              {validationInfo?.reasons?.length > 0 && (
                <p className="mt-1">{validationInfo.reasons.join(', ')}</p>
              )}
            </div>
          </div>
          {validationInfo?.policy_digest && !isTerminal && !isApprovedForRevision && (
            <button
              type="button"
              disabled={approving || isTerminal}
              onClick={handleApprove}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#92400E] hover:bg-[#78350F] text-white font-semibold disabled:opacity-50"
            >
              {approving ? t.review.approving : t.review.approveException}
            </button>
          )}
        </div>
      )}

      {isApprovedForRevision && (
        <div className="bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46] rounded-lg px-3.5 py-2.5 text-xs font-medium flex items-center justify-between gap-2">
          <span>Owner exception approved</span>
          {active.revision && (
            <span className="font-mono">rev {String(active.revision).slice(0, 8)}</span>
          )}
        </div>
      )}

      {/* Clarification Question & Reply */}
      {active.snapshot.clarification_question && (
        <div className="bg-tealBrand-tint border border-[#B9D8D4] text-ink rounded-lg p-3.5 text-sm flex items-start gap-2.5">
          <MessageSquare className="w-4 h-4 text-tealBrand shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <div className="font-semibold text-tealBrand">{t.review.clarificationLabel}</div>
            <div className="mt-0.5">{active.snapshot.clarification_question}</div>
          </div>
        </div>
      )}

      {active.postingStatus === 'NEEDS_REVIEW' && (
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

      {/* Inline Edit Details (NO Modal Overlay) */}
      {needsReview && (
        <div className="pt-2 border-t border-stoneBorder">
          {!isEditing ? (
            <button
              type="button"
              onClick={() => setIsEditing(true)}
              className="min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center gap-2"
            >
              <Edit3 className="w-4 h-4 text-tealBrand" aria-hidden="true" />
              <span>{t.review.editDetails}</span>
            </button>
          ) : (
            <form onSubmit={handleEditSubmit} className="bg-surfaceMuted border border-stoneBorder rounded-xl p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block text-sm font-medium text-ink">
                  {t.review.buyerField}
                  <input
                    type="text"
                    required
                    value={buyerName}
                    onChange={(e) => setBuyerName(e.target.value)}
                    className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
                  />
                </label>
                {sameName.length > 0 && (
                  <label className="block text-sm font-medium text-ink">
                    {t.review.whichCustomer}
                    <select
                      required
                      value={choiceValue}
                      onChange={(e) => setCustomerChoice(e.target.value)}
                      className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
                    >
                      <option value="">{t.review.chooseCustomer}</option>
                      {sameName.map((p) => (
                        <option key={p.party_id} value={p.party_id}>{p.display_name} · {describeCustomer(p)}</option>
                      ))}
                      <option value="new">{t.review.newCustomer}</option>
                    </select>
                  </label>
                )}
                {asksPhone && (
                  <label className="block text-sm font-medium text-ink">
                    {t.review.phoneField}
                    <input
                      type="tel"
                      inputMode="tel"
                      maxLength={20}
                      required={choiceValue === 'new'}
                      value={buyerPhone}
                      onChange={(e) => setBuyerPhone(e.target.value)}
                      className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink tabular-nums"
                    />
                  </label>
                )}
                <label className="block text-sm font-medium text-ink">
                  {t.review.totalField}
                  <input
                    type="number"
                    step="0.01"
                    required
                    value={totalAmount}
                    onChange={(e) => setTotalAmount(e.target.value)}
                    className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink tabular-nums"
                  />
                </label>
                <label className="block text-sm font-medium text-ink">
                  {t.review.paidField}
                  <input
                    type="number"
                    step="0.01"
                    value={amountPaid}
                    onChange={(e) => setAmountPaid(e.target.value)}
                    className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink tabular-nums"
                  />
                </label>
                <label className="block text-sm font-medium text-ink">
                  {t.review.creditField}
                  <input
                    type="number"
                    step="0.01"
                    value={creditAmount}
                    onChange={(e) => setCreditAmount(e.target.value)}
                    className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink tabular-nums"
                  />
                </label>
              </div>
              <label className="block text-sm font-medium text-ink">
                {t.review.noteField}
                <input
                  type="text"
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
                />
              </label>
              <div className="flex flex-wrap gap-2 justify-end pt-1">
                <button
                  type="button"
                  onClick={() => setIsEditing(false)}
                  className="min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder bg-surface text-inkSecondary hover:text-ink text-sm font-medium"
                >
                  {t.review.cancelEdit}
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold disabled:opacity-50"
                >
                  {savingEdit ? t.review.savingDetails : t.review.saveDetails}
                </button>
              </div>
            </form>
          )}
        </div>
      )}


      {/* Final Confirmation Gate */}
      <div ref={actionBarRef} className="pt-3 border-t border-stoneBorder space-y-2.5">
        {guidedFocusActive && (
          <div className="flex items-center justify-between gap-2 bg-[#FFF7ED] border border-[#FF6845] rounded-xl px-3 py-2 text-xs font-semibold text-[#202C2B]">
            <span className="inline-flex items-center gap-1.5">
              <ArrowDown className="w-4 h-4 text-[#FF6845] motion-safe:animate-bounce shrink-0" aria-hidden="true" />
              <span>{t.voice.reviewAndApproveCue}</span>
            </span>
            {onDismissGuidedFocus && (
              <button
                type="button"
                onClick={onDismissGuidedFocus}
                aria-label={t.voice.dismissCue}
                className="p-1 rounded-md hover:bg-black/5 text-inkSecondary"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2.5">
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
          <span>{confirming ? t.review.confirming : t.review.confirmSale}</span>
        </button>
        </div>
      </div>
    </section>
  );
}
