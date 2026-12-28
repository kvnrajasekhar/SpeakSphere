import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  RotateCcw,
  Search,
  Share2,
  ShieldAlert,
} from 'lucide-react';
import Badge from '../../components/common/Badge';
import CounterpartyUdhaar from '../overview/CounterpartyUdhaar';
import RiskAlerts from '../overview/RiskAlerts';
import { fetchInvoicePdfBlob } from '../../api/dashboardApi';
import { formatInr, formatTemplate } from '../../i18n/translations';

export default function TransactionsTab({
  dataVersion,
  transactions = [],
  candidates = [],
  parties = [],
  onPartySaved,
  validationByCandidate = {},
  onApproveException,
  onCancelDraft,
  onOpenVoiceReview,
  onStageReversal,
  onConfirmReversal,
  onCancelReversal,
  hasMoreTransactions = false,
  loadingMoreTransactions = false,
  onLoadMoreTransactions,
  onSearchTransactions,
  language = 'en',
  t,
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const searchMountedRef = useRef(false);
  useEffect(() => {
    if (!searchMountedRef.current) {
      searchMountedRef.current = true;
      return;
    }
    if (!onSearchTransactions) return;
    const timer = setTimeout(() => {
      onSearchTransactions(searchQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, onSearchTransactions]);
  const [showInventoryEntries, setShowInventoryEntries] = useState(false);
  const [approvingId, setApprovingId] = useState('');
  const [cancellingId, setCancellingId] = useState('');

  const handleCancelStaged = async (candidateId, revision) => {
    if (!onCancelDraft || !candidateId || cancellingId === candidateId) return;
    setCancellingId(candidateId);
    try {
      await onCancelDraft({ candidateId, revision });
    } finally {
      setCancellingId('');
    }
  };
  const [busyTxnId, setBusyTxnId] = useState('');
  const [stagedUndo, setStagedUndo] = useState(null); // { txnId, candidateId, revision, requestId, candidate }
  const [undoError, setUndoError] = useState('');
  const [pdfMessage, setPdfMessage] = useState('');

  const pendingDrafts = candidates.filter(
    (c) => ['PENDING_CONFIRMATION', 'NEEDS_REVIEW'].includes(c.posting_status)
  );

  const approvalRequiredDrafts = pendingDrafts.filter((c) => {
    const val = validationByCandidate[c.candidate_id];
    const snap = c.extracted_snapshot || c.candidate || {};
    const status = val?.status || c.validation_status || snap.validation_status;
    return status === 'REQUIRES_OWNER_APPROVAL' || c.posting_status === 'NEEDS_REVIEW';
  });
  const otherPendingDrafts = pendingDrafts.filter(
    (c) => !approvalRequiredDrafts.some((a) => a.candidate_id === c.candidate_id)
  );

  const filtered = useMemo(() => {
    const base = showInventoryEntries
      ? transactions
      : transactions.filter((txn) => txn.intent !== 'PRODUCTION_LOG' && txn.intent !== 'OPENING_BALANCE');
    const q = searchQuery.trim().toLowerCase();
    if (!q) return base;
    return base.filter((txn) =>
      [txn.txn_id, txn.party_id, txn.party_name, txn.intent, txn.business_date]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q))
    );
  }, [transactions, searchQuery, showInventoryEntries]);

  const handleDownloadPdf = async (txnId) => {
    setBusyTxnId(txnId);
    setPdfMessage('');
    try {
      const { blob, filename } = await fetchInvoicePdfBlob(txnId);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setPdfMessage(t.review.invoiceFailed);
    } finally {
      setBusyTxnId('');
    }
  };

  const handleSharePdf = async (txnId) => {
    setBusyTxnId(txnId);
    setPdfMessage('');
    try {
      const { blob, filename } = await fetchInvoicePdfBlob(txnId);
      const file = new File([blob], filename, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: filename,
          text: t.activity.statusCommitted,
          files: [file],
        });
      } else {
        setPdfMessage(t.review.shareUnsupported);
      }
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setPdfMessage(t.review.shareUnsupported);
      }
    } finally {
      setBusyTxnId('');
    }
  };

  const handleStartUndo = async (txnId) => {
    setUndoError('');
    setBusyTxnId(txnId);
    const requestId = `undo-${txnId}-${crypto.randomUUID()}`;
    try {
      const staged = await onStageReversal(txnId, requestId);
      setStagedUndo({
        txnId,
        candidateId: staged.candidate_id,
        revision: staged.revision,
        requestId,
        candidate: staged.candidate,
      });
    } catch (err) {
      setUndoError(err.message);
    } finally {
      setBusyTxnId('');
    }
  };

  const handleConfirmUndo = async () => {
    if (!stagedUndo) return;
    setBusyTxnId(stagedUndo.txnId);
    setUndoError('');
    try {
      await onConfirmReversal(stagedUndo.candidateId, stagedUndo.revision, stagedUndo.requestId);
      setStagedUndo(null);
    } catch (err) {
      setUndoError(err.message);
    } finally {
      setBusyTxnId('');
    }
  };

  const handleKeepSale = async () => {
    if (!stagedUndo) return;
    setBusyTxnId(stagedUndo.txnId);
    try {
      await onCancelReversal(stagedUndo.candidateId, stagedUndo.revision, stagedUndo.requestId);
      setStagedUndo(null);
    } catch (err) {
      setUndoError(err.message);
    } finally {
      setBusyTxnId('');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
      <div className="lg:col-span-2 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold text-ink">{t.activity.title}</h1>
            <p className="text-sm text-inkSecondary tabular-nums">
              {formatTemplate(t.activity.totalCount, { count: filtered.length })}
            </p>
          </div>

          <div className="relative w-full sm:w-72">
            <Search
              className="w-4 h-4 text-inkSecondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.activity.searchPlaceholder}
              aria-label={t.activity.searchPlaceholder}
              className="w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg pl-9 pr-3 py-2 text-base text-ink"
            />
          </div>
        </div>

        {/* Pinned Approval-Required & Needs-Review Cards */}
        {approvalRequiredDrafts.length > 0 && (
          <div className="space-y-2.5">
            {approvalRequiredDrafts.map((cand) => {
              const snap = cand.extracted_snapshot || cand.candidate || {};
              const val = validationByCandidate[cand.candidate_id];
              const rev = cand.revision || cand.snapshot_sha256;
              const isOwnerApproval =
                (val?.status || cand.validation_status || snap.validation_status) ===
                'REQUIRES_OWNER_APPROVAL';
              const actionText = isOwnerApproval
                ? val?.reasons?.join('; ') || 'Approve policy exception to allow posting'
                : snap.clarification_question || 'Review or clarify missing details';
              const canApproveDirect = Boolean(
                isOwnerApproval && val?.policy_digest && onApproveException && rev
              );

              return (
                <div
                  key={cand.candidate_id}
                  className="bg-[#FFFBEB] border-2 border-[#F59E0B] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="amber">
                        <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {isOwnerApproval ? 'Owner approval required' : t.review.statusNeedsReview}
                        </span>
                      </Badge>
                      <span className="text-sm font-semibold text-ink truncate">
                        {snap.buyer_name ||
                          snap.party_name ||
                          snap.items?.[0]?.item_name ||
                          t.review.walkIn}
                      </span>
                    </div>
                    <p className="text-sm text-[#92400E]">{actionText}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {canApproveDirect && (
                      <button
                        type="button"
                        disabled={approvingId === cand.candidate_id}
                        onClick={async () => {
                          setApprovingId(cand.candidate_id);
                          try {
                            await onApproveException(cand.candidate_id, rev, val.policy_digest);
                          } finally {
                            setApprovingId('');
                          }
                        }}
                        className="min-h-[44px] px-4 py-2 rounded-lg bg-[#92400E] hover:bg-[#78350F] text-white text-sm font-semibold disabled:opacity-50"
                      >
                        {approvingId === cand.candidate_id ? t.review.approving : t.review.approveException}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenVoiceReview(cand.candidate_id)}
                      className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold"
                    >
                      {t.voice.openReview}
                    </button>
                    {onCancelDraft && (
                      <button
                        type="button"
                        disabled={cancellingId === cand.candidate_id}
                        onClick={() => handleCancelStaged(cand.candidate_id, cand.revision || cand.snapshot_sha256)}
                        className="min-h-[40px] px-3.5 py-2 rounded-lg border border-borderLight bg-surface hover:bg-canvas text-ink text-sm font-medium disabled:opacity-50"
                      >
                        {t.voice?.cancelBtn || 'Cancel'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {hasMoreTransactions && onLoadMoreTransactions && (
              <div className="pt-2 flex justify-center">
                <button
                  type="button"
                  disabled={loadingMoreTransactions}
                  onClick={() => onLoadMoreTransactions(searchQuery)}
                  className="min-h-[44px] px-5 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium disabled:opacity-50"
                >
                  {loadingMoreTransactions ? 'Loading…' : 'Load older transactions'}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Staged Drafts List with direct Open Review + Cancel */}
        {otherPendingDrafts.length > 0 && (
          <div className="space-y-2.5">
            <div className="text-xs font-semibold uppercase tracking-wide text-inkSecondary">
              {t.activity.pendingSection}:{' '}
              <span className="text-ink tabular-nums">{otherPendingDrafts.length}</span>
            </div>
            {otherPendingDrafts.map((cand) => {
              const isCancelling = cancellingId === cand.candidate_id;
              const snap = cand.extracted_snapshot || {};
              const label =
                snap.customer_name ||
                snap.party_name ||
                cand.customer_name ||
                snap.items?.[0]?.item_name ||
                t.activity.pendingSection;
              const amount = Number(snap.total_amount ?? cand.total_amount ?? 0);
              return (
                <div
                  key={cand.candidate_id}
                  className="bg-tealBrand-tint border border-[#B9D8D4] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-ink truncate">
                      {label}
                    </div>
                    <div className="text-xs text-inkSecondary mt-0.5 tabular-nums">
                      {amount > 0 ? `₹${amount.toLocaleString('en-IN')}` : cand.status}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenVoiceReview(cand.candidate_id)}
                      className="min-h-[40px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold"
                    >
                      {t.voice.openReview}
                    </button>
                    {onCancelDraft && (
                      <button
                        type="button"
                        disabled={isCancelling}
                        onClick={() => handleCancelStaged(cand.candidate_id, cand.revision || cand.snapshot_sha256)}
                        className="min-h-[40px] px-3.5 py-2 rounded-lg border border-borderLight bg-surface hover:bg-canvas text-ink text-sm font-medium disabled:opacity-50"
                      >
                        {t.voice?.cancelBtn || 'Cancel'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {hasMoreTransactions && onLoadMoreTransactions && (
              <div className="pt-2 flex justify-center">
                <button
                  type="button"
                  disabled={loadingMoreTransactions}
                  onClick={() => onLoadMoreTransactions(searchQuery)}
                  className="min-h-[44px] px-5 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium disabled:opacity-50"
                >
                  {loadingMoreTransactions ? 'Loading…' : 'Load older transactions'}
                </button>
              </div>
            )}
          </div>
        )}

        <div className="flex items-center justify-end">
          <label className="inline-flex items-center gap-2 text-xs text-inkSecondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showInventoryEntries}
              onChange={(e) => setShowInventoryEntries(e.target.checked)}
              className="rounded border-stoneBorder-strong text-tealBrand"
            />
            <span>Include inventory updates</span>
          </label>
        </div>

        {pdfMessage && (
          <p role="status" className="text-sm text-[#92400E] bg-[#FEF3C7] border border-[#FCD34D] rounded-lg px-4 py-2.5">
            {pdfMessage}
          </p>
        )}

        {undoError && (
          <p role="alert" className="text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-4 py-2.5">
            {undoError}
          </p>
        )}

        {filtered.length === 0 ? (
          <div className="bg-surface border border-stoneBorder rounded-xl p-8 text-center text-base text-inkSecondary">
            {t.activity.empty}
          </div>
        ) : (
          <div className="space-y-3">
            {filtered.map((txn, idx) => {
              const totalInr = (txn.total_minor || 0) / 100;
              const creditInr = (txn.credit_minor || 0) / 100;
              const isLatestSale = idx === 0 && txn.intent !== 'REVERSAL' && txn.status !== 'REVERSED';
              const isUndoingThis = stagedUndo?.txnId === txn.txn_id;
              const intentLabel = t.activity.intents?.[txn.intent] || txn.intent;
              const statusBadge =
                txn.intent === 'REVERSAL'
                  ? { variant: 'amber', label: t.activity.statusReversed }
                  : txn.intent === 'PRODUCTION_LOG'
                  ? { variant: 'teal', label: t.activity.statusStockAdded }
                  : txn.intent === 'UDHAAR_COLLECTION'
                  ? { variant: 'emerald', label: t.activity.statusPaymentCollected }
                  : txn.intent === 'OPENING_BALANCE'
                  ? { variant: 'neutral', label: t.activity.statusOpeningStock }
                  : { variant: 'emerald', label: t.activity.statusCommitted };

              return (
                <article
                  key={txn.txn_id}
                  className="bg-surface border border-stoneBorder rounded-xl p-4 space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={statusBadge.variant}>
                          {statusBadge.label}
                        </Badge>
                        <span className="text-sm font-semibold text-ink">{intentLabel}</span>
                      </div>
                      <div className="text-sm text-inkSecondary break-words">
                        {t.activity.partyLabel}:{' '}
                        <span className="text-ink font-medium">
                          {txn.party_name || t.review.walkIn}
                          {txn.party_phone ? ` (${txn.party_phone.slice(-4)})` : ''}
                        </span>
                        {' · '}
                        <span>{txn.business_date || '—'}</span>
                      </div>
                    </div>

                    <div className="sm:text-right shrink-0 tabular-nums">
                      <div className="text-xl font-semibold text-ink">
                        {formatInr(totalInr, language)}
                      </div>
                      <div className="text-sm text-[#92400E]">
                        {t.activity.creditLabel}: {formatInr(creditInr, language)}
                      </div>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-stoneBorder flex flex-wrap items-center gap-2">
                    {txn.intent === 'SALE_INVOICE' && (
                      <>
                        <button
                          type="button"
                          disabled={busyTxnId === txn.txn_id}
                          onClick={() => handleDownloadPdf(txn.txn_id)}
                          className="min-h-[44px] px-3.5 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
                        >
                          <Download className="w-4 h-4 text-tealBrand" aria-hidden="true" />
                          <span>{t.activity.invoiceBtn}</span>
                        </button>

                        <button
                          type="button"
                          disabled={busyTxnId === txn.txn_id}
                          onClick={() => handleSharePdf(txn.txn_id)}
                          className="min-h-[44px] px-3.5 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
                        >
                          <Share2 className="w-4 h-4 text-tealBrand" aria-hidden="true" />
                          <span>{t.activity.shareBtn}</span>
                        </button>
                      </>
                    )}

                    {isLatestSale && !isUndoingThis && (
                      <button
                        type="button"
                        disabled={busyTxnId === txn.txn_id}
                        onClick={() => handleStartUndo(txn.txn_id)}
                        className="min-h-[44px] px-3.5 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] text-inkSecondary text-sm font-medium inline-flex items-center gap-2 ml-auto disabled:opacity-50"
                      >
                        <RotateCcw className="w-4 h-4" aria-hidden="true" />
                        <span>
                          {busyTxnId === txn.txn_id
                            ? t.activity.undoStaging
                            : txn.intent === 'SALE_INVOICE'
                            ? t.activity.undoBtn
                            : t.activity.undoEntryBtn}
                        </span>
                      </button>
                    )}
                  </div>

                  {/* Inline Undo Confirmation Panel (NO Modal Overlay) */}
                  {isUndoingThis && (
                    <div className="bg-[#FEF3C7] border border-[#FCD34D] rounded-xl p-4 space-y-3 text-sm text-[#92400E]">
                      <div className="font-semibold text-base">{t.activity.undoReviewTitle}</div>
                      <p>{t.activity.undoReviewBody}</p>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={busyTxnId === txn.txn_id}
                          onClick={handleConfirmUndo}
                          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#B91C1C] hover:bg-[#991B1B] text-white font-semibold disabled:opacity-50"
                        >
                          {t.activity.confirmUndo}
                        </button>
                        <button
                          type="button"
                          disabled={busyTxnId === txn.txn_id}
                          onClick={handleKeepSale}
                          className="min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder bg-surface text-ink font-medium disabled:opacity-50"
                        >
                          {t.activity.keepSale}
                        </button>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
            {hasMoreTransactions && onLoadMoreTransactions && (
              <div className="pt-2 flex justify-center">
                <button
                  type="button"
                  disabled={loadingMoreTransactions}
                  onClick={() => onLoadMoreTransactions(searchQuery)}
                  className="min-h-[44px] px-5 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium disabled:opacity-50"
                >
                  {loadingMoreTransactions ? 'Loading…' : 'Load older transactions'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <aside className="lg:col-span-1 space-y-6">
        <RiskAlerts refreshKey={dataVersion} language={language} t={t} />
        <CounterpartyUdhaar parties={parties} onSaved={onPartySaved} language={language} t={t} />
      </aside>
    </div>
  );
}
