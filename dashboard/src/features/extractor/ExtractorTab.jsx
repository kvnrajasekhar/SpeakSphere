import React, { useState } from 'react';
import { ArrowRight, ChevronDown, ChevronUp, FileText, RefreshCw, Upload } from 'lucide-react';
import { extractTransaction } from '../../api/dashboardApi';
import Badge from '../../components/common/Badge';
import { formatInr } from '../../i18n/translations';

export default function ExtractorTab({
  session,
  merchantId,
  onExtractionSuccess,
  onOpenVoiceReview,
  language = 'en',
  t,
}) {
  const [demoText, setDemoText] = useState('');
  const [audioFile, setAudioFile] = useState(null);
  const [demoLoading, setDemoLoading] = useState(false);
  const [demoResult, setDemoResult] = useState(null);
  const [showRawJson, setShowRawJson] = useState(false);

  const handleExtract = async (e) => {
    e.preventDefault();
    if (!audioFile && !demoText.trim()) return;
    setDemoLoading(true);
    setDemoResult(null);

    try {
      const data = await extractTransaction({
        merchantId,
        businessName: session?.business_name,
        audioFile,
        demoText,
      });
      setDemoResult(data);
      if (onExtractionSuccess) onExtractionSuccess();
    } catch (err) {
      setDemoResult({ error: err.message });
    } finally {
      setDemoLoading(false);
    }
  };

  const extractedTransactions = demoResult?.extraction?.transactions || [];

  return (
    <section aria-labelledby="extract-heading" className="max-w-3xl mx-auto space-y-5">
      <div className="bg-surface border border-stoneBorder rounded-xl p-5 sm:p-6 space-y-5">
        <div>
          <h1 id="extract-heading" className="text-xl font-semibold text-ink flex items-center gap-2">
            <FileText className="w-5 h-5 text-tealBrand shrink-0" aria-hidden="true" />
            <span>{t.extract.title}</span>
          </h1>
          <p className="text-base text-inkSecondary mt-1">{t.extract.subtitle}</p>
        </div>

        <form onSubmit={handleExtract} className="space-y-4">
          <label className="block text-sm font-medium text-ink">
            <span className="inline-flex items-center gap-1.5 mb-1.5">
              <Upload className="w-4 h-4 text-tealBrand" aria-hidden="true" />
              <span>{t.extract.audioLabel}</span>
            </span>
            <input
              type="file"
              accept="audio/*"
              onChange={(e) => setAudioFile(e.target.files ? e.target.files[0] : null)}
              className="block w-full text-sm text-inkSecondary file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border file:border-stoneBorder file:text-sm file:font-medium file:bg-surfaceMuted file:text-ink hover:file:bg-surfaceHover cursor-pointer"
            />
          </label>

          <label className="block text-sm font-medium text-ink">
            {t.extract.textLabel}
            <textarea
              rows={4}
              value={demoText}
              onChange={(e) => setDemoText(e.target.value)}
              placeholder={t.extract.textPlaceholder}
              className="mt-1.5 w-full bg-surface border border-stoneBorder-strong rounded-xl p-3.5 text-base text-ink"
            />
          </label>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={demoLoading || (!audioFile && !demoText.trim())}
              className="min-h-[48px] px-5 py-2.5 rounded-xl bg-tealBrand hover:bg-tealBrand-hover text-white text-base font-semibold inline-flex items-center gap-2 disabled:opacity-40"
            >
              {demoLoading && <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />}
              <span>{demoLoading ? t.extract.submitting : t.extract.submit}</span>
            </button>
          </div>
        </form>

        {demoResult && (
          <div className="pt-4 border-t border-stoneBorder space-y-4">
            {demoResult.error && (
              <div role="alert" className="p-3.5 bg-[#FEF2F2] border border-[#FECACA] text-[#B91C1C] rounded-xl text-sm">
                {demoResult.error}
              </div>
            )}

            {demoResult.staged_candidates?.length > 0 && (
              <div className="space-y-3">
                <h2 className="text-base font-semibold text-ink">{t.extract.resultTitle}</h2>
                {demoResult.staged_candidates.map((cand, idx) => {
                  const txnData = extractedTransactions[cand.candidate_index ?? idx] || {};
                  return (
                    <div
                      key={cand.candidate_id || idx}
                      className="p-4 bg-surfaceMuted border border-stoneBorder rounded-xl space-y-2.5"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-semibold text-base text-ink">
                              {txnData.party_name || txnData.buyer_name || t.review.walkIn}
                            </span>
                            <Badge variant={cand.posting_status === 'NEEDS_REVIEW' ? 'amber' : 'teal'}>
                              {cand.posting_status}
                            </Badge>
                          </div>
                          <div className="text-xs font-mono text-inkSecondary mt-0.5">
                            {cand.candidate_id}
                          </div>
                        </div>

                        <div className="text-right tabular-nums">
                          <div className="text-lg font-semibold text-ink">
                            {formatInr(txnData.total_amount ?? 0, language)}
                          </div>
                        </div>
                      </div>

                      {onOpenVoiceReview && (
                        <div className="flex justify-end">
                          <button
                            type="button"
                            onClick={() => onOpenVoiceReview(cand.candidate_id)}
                            className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold inline-flex items-center gap-2"
                          >
                            <span>{t.extract.openInVoice}</span>
                            <ArrowRight className="w-4 h-4" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <div>
              <button
                type="button"
                onClick={() => setShowRawJson(!showRawJson)}
                className="min-h-[44px] text-sm text-inkSecondary hover:text-ink inline-flex items-center gap-1.5"
              >
                {showRawJson ? <ChevronUp className="w-4 h-4" aria-hidden="true" /> : <ChevronDown className="w-4 h-4" aria-hidden="true" />}
                <span>{t.extract.technicalToggle}</span>
              </button>
              {showRawJson && (
                <pre className="mt-2 p-3 bg-surfaceMuted rounded-lg border border-stoneBorder text-xs text-ink overflow-x-auto font-mono max-h-72">
                  {JSON.stringify(demoResult, null, 2)}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
