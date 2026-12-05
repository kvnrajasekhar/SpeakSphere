import React, { useMemo, useState } from 'react';
import {
  Download,
  RotateCcw,
  Search,
  Share2,
} from 'lucide-react';
import Badge from '../../components/common/Badge';
import CounterpartyUdhaar from '../overview/CounterpartyUdhaar';
import { fetchInvoicePdfBlob } from '../../api/dashboardApi';
import { formatInr, formatTemplate } from '../../i18n/translations';

export default function TransactionsTab({
  transactions = [],
  candidates = [],
  parties = [],
  onOpenVoiceReview,
  onStageReversal,
  onConfirmReversal,
  onCancelReversal,
  language = 'en',
  t,
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [busyTxnId, setBusyTxnId] = useState('');
  const [stagedUndo, setStagedUndo] = useState(null); // { txnId, candidateId, revision, requestId, candidate }
  const [undoError, setUndoError] = useState('');
  const [pdfMessage, setPdfMessage] = useState('');

  const pendingDrafts = candidates.filter(
    (c) => c.posting_status !== 'POSTED' && c.posting_status !== 'CANCELLED'
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return transactions;
    return transactions.filter((txn) =>
      [txn.txn_id, txn.party_id, txn.party_name, txn.intent, txn.business_date]
        .filter(Boolean)
        .some((field) => String(field).toLowerCase().includes(q))
    );
  }, [transactions, searchQuery]);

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

        {/* Distinct Drafts vs Saved Sales Banner */}
        {pendingDrafts.length > 0 && (
          <div className="bg-tealBrand-tint border border-[#B9D8D4] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-sm font-medium text-ink">
              {t.activity.pendingSection}:{' '}
              <span className="font-semibold tabular-nums">{pendingDrafts.length}</span>
            </div>
            <button
              type="button"
              onClick={onOpenVoiceReview}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold shrink-0"
            >
              {t.voice.openReview}
            </button>
          </div>
        )}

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
          </div>
        )}
      </div>

      <aside className="lg:col-span-1">
        <CounterpartyUdhaar parties={parties} language={language} t={t} />
      </aside>
    </div>
  );
}
