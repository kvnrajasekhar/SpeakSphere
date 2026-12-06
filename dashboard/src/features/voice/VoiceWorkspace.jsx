import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  AudioLines,
  CheckCircle2,
  ChevronDown,
  Mic,
  MicOff,
  PhoneOff,
  Pointer,
  RefreshCw,
  Send,
  Volume2,
  VolumeX,
} from 'lucide-react';
import Badge from '../../components/common/Badge';
import BrandMark from '../../components/common/BrandMark';
import AgentAvatar from './AgentAvatar';
import SaleReviewCard from './SaleReviewCard';
import StockReflectionCard from './StockReflectionCard';
import { formatAudioSeconds, formatBytes, formatInr } from '../../i18n/translations';

export default function VoiceWorkspace({
  candidateActions = new Map(),
  live,
  inventory = [],
  candidates = [],
  selectedCandidateId,
  onSelectCandidate,
  validationByCandidate,
  savedReceipt,
  onClearSavedReceipt,
  getRequestId,
  onApproveException,
  onConfirmSale,
  onCancelDraft,
  onClarifyCandidate,
  onReviewCandidate,
  onFallbackTextSubmit,
  mobilePreviewOpen = false,
  onToggleMobilePreview,
  language = 'en',
  t,
}) {
  const [textInput, setTextInput] = useState('');
  const [sendingText, setSendingText] = useState(false);
  const [textNotice, setTextNotice] = useState('');
  const [dismissedFocusKey, setDismissedFocusKey] = useState('');
  const [mobileBannerBusy, setMobileBannerBusy] = useState(false);
  const chatBottomRef = useRef(null);
  const mobileBottomRef = useRef(null);

  const pending = candidates.filter(
    (c) => ['PENDING_CONFIRMATION', 'NEEDS_REVIEW'].includes(c.posting_status)
  );
  const activeCandidate =
    pending.find((c) => c.candidate_id === selectedCandidateId) || pending[0] || null;
  const activeRev = activeCandidate?.revision || activeCandidate?.snapshot_sha256 || '';
  const guidedFocusKey = activeCandidate ? `${activeCandidate.candidate_id}:${activeRev}` : '';
  const guidedFocusActive = Boolean(guidedFocusKey && guidedFocusKey !== dismissedFocusKey);
  const activeVal = activeCandidate ? validationByCandidate?.[activeCandidate.candidate_id] : null;
  const activeSnap = activeCandidate?.extracted_snapshot || activeCandidate?.candidate || {};
  const isOwnerApproval =
    (activeVal?.status || activeCandidate?.validation_status || activeSnap.validation_status) ===
    'REQUIRES_OWNER_APPROVAL';

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    mobileBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [live.transcripts.length, live.toolTraces.length, pending.length]);

  const handleSendText = async (e) => {
    e.preventDefault();
    const trimmed = textInput.trim();
    if (!trimmed || sendingText) return;
    setSendingText(true);
    setTextNotice('');
    try {
      const sentOverSocket = await live.sendTextCommand(trimmed);
      if (!sentOverSocket) {
        await onFallbackTextSubmit(trimmed);
        setTextNotice(t.voice.sendTextFallbackNotice);
      }
      setTextInput('');
    } finally {
      setSendingText(false);
    }
  };

  const latencyText =
    live.latency.status === 'interrupted'
      ? t.voice.interruptedNoLatency
      : live.latency.status === 'measured' && live.latency.latencyMs != null
      ? `${live.latency.latencyMs} ms`
      : t.voice.notMeasured;

  const isConnectedOrActive = ['listening', 'processing', 'speaking', 'idle'].includes(
    live.connectionState
  );
  const isLiveDocked =
    live.micActive || ['listening', 'processing', 'speaking', 'connecting', 'reconnecting'].includes(live.connectionState);

  const statusPillText = `${t.status[live.connectionState] || t.status.idle} · ${latencyText}`;

  return (
    <div className="h-full min-h-0 flex flex-col">
      {/* =====================================================================
          MOBILE VIEW (< lg): Unified Stream + Docked Presence + Bottom Pill
          Matches speaksphere_mobile_voice_workspace.html without overlays
         ===================================================================== */}
      <div className="lg:hidden flex-1 min-h-0 flex flex-col">
        {mobilePreviewOpen ? (
          /* Inline Draft & Stock View (Zero Overlay) */
          <div className="flex-1 min-h-0 overflow-y-auto space-y-3 pb-4 ss-page-transition">
            <div className="flex items-center justify-between gap-2 bg-surface border border-stoneBorder rounded-xl px-3.5 py-2.5">
              <button
                type="button"
                onClick={() => onToggleMobilePreview?.(false)}
                className="min-h-[44px] px-2.5 rounded-lg text-sm font-semibold text-tealBrand hover:bg-surfaceHover inline-flex items-center gap-1.5"
              >
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
                <span>{t.voice.backToChat}</span>
              </button>
              <span className="text-sm font-semibold text-ink">{t.voice.draftAndStock}</span>
            </div>

            <div className="bg-surface border border-stoneBorder rounded-2xl p-3.5 space-y-3">
              <SaleReviewCard
                candidateActions={candidateActions}
                candidates={candidates}
                selectedCandidateId={selectedCandidateId}
                onSelectCandidate={onSelectCandidate}
                validationByCandidate={validationByCandidate}
                savedReceipt={savedReceipt}
                onClearSavedReceipt={onClearSavedReceipt}
                getRequestId={getRequestId}
                onApproveException={onApproveException}
                onConfirmSale={onConfirmSale}
                onCancelDraft={onCancelDraft}
                onClarifyCandidate={onClarifyCandidate}
                onReviewCandidate={onReviewCandidate}
                language={language}
                t={t}
              />
            </div>

            <StockReflectionCard
              activeCandidate={activeCandidate}
              savedReceipt={savedReceipt}
              inventory={inventory}
              t={t}
            />
          </div>
        ) : (
          <>
            {/* Docked Compact Live Agent Presence Bar (inline, appears when live/listening) */}
            {isLiveDocked && (
              <div className="shrink-0 mb-2.5 bg-tealBrand text-white rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-2 shadow-sm ss-msg-enter">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-9 h-9 rounded-full bg-canvas border-2 border-[#FF6845] flex items-center justify-center shrink-0">
                    <BrandMark size={22} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold truncate">
                        {t.status[live.connectionState] || t.status.listening}
                      </span>
                      {live.latency.status === 'measured' && live.latency.latencyMs != null && (
                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-white/15 font-mono tabular-nums">
                          {live.latency.latencyMs} ms
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-white/80 truncate">
                      {live.speakerMuted ? t.voice.micMutedHint : t.voice.agentLabel}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={live.toggleSpeakerMute}
                    aria-label={live.speakerMuted ? t.voice.unmuteAudio : t.voice.muteAudio}
                    className="min-h-[40px] min-w-[40px] rounded-xl bg-white/15 hover:bg-white/25 flex items-center justify-center"
                  >
                    {live.speakerMuted ? (
                      <VolumeX className="w-4 h-4" aria-hidden="true" />
                    ) : (
                      <Volume2 className="w-4 h-4" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => (live.micActive ? live.stopMicrophone() : live.endSession())}
                    className="min-h-[40px] px-3 rounded-xl bg-[#FF6845] hover:bg-[#F25734] text-[#202C2B] text-xs font-semibold"
                  >
                    {live.micActive ? t.voice.stopMic : t.voice.endSession}
                  </button>
                </div>
              </div>
            )}

            {/* Unified Mobile Conversation Stream */}
            <div
              aria-live="polite"
              className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-0.5 pb-2"
            >
              {/* Compact Helper Card */}
              {live.transcripts.length === 0 && live.toolTraces.length === 0 && (
                <div className="bg-surface border border-stoneBorder rounded-2xl p-3.5 ss-msg-enter">
                  <div className="flex items-start gap-3">
                    <BrandMark size={34} />
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-xs font-semibold text-tealBrand">
                          {t.voice.agentLabel}
                        </span>
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-surfaceMuted border border-stoneBorder text-inkSecondary">
                          EN • తెలుగు • हिन्दी
                        </span>
                      </div>
                      <p className="text-sm text-ink leading-snug">{t.voice.welcomeHint}</p>
                      <p className="text-xs text-inkSecondary leading-snug">{t.voice.examplePrompt}</p>
                    </div>
                  </div>
                </div>
              )}

              {live.errorCode && t.voice.errors[live.errorCode] && (
                <p
                  role="alert"
                  className="text-xs text-[#92400E] bg-[#FEF3C7] border border-[#FCD34D] rounded-xl px-3.5 py-2.5"
                >
                  {t.voice.errors[live.errorCode]}
                </p>
              )}

              {/* Messages */}
              {live.transcripts.map((entry) =>
                entry.role === 'user' ? (
                  <div key={entry.id} className="flex flex-col items-end ss-msg-enter">
                    <div className="max-w-[85%] bg-tealBrand text-white rounded-2xl rounded-tr-sm px-3.5 py-2.5 text-sm shadow-sm">
                      <p className="leading-relaxed break-words ss-text-apply">{entry.text}</p>
                    </div>
                  </div>
                ) : (
                  <div key={entry.id} className="flex flex-col items-start space-y-1 ss-msg-enter">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-tealBrand">
                      <BrandMark size={20} />
                      <span>{t.voice.agentLabel}</span>
                      {!entry.finished && <Badge variant="teal">{t.voice.partialTag}</Badge>}
                    </div>
                    <div className="max-w-[92%] bg-surface border border-stoneBorder rounded-2xl rounded-tl-sm px-3.5 py-2.5 text-sm text-ink">
                      <p className="leading-relaxed break-words ss-text-apply">{entry.text}</p>
                    </div>
                  </div>
                )
              )}

              {/* Tool Actions Card */}
              {live.toolTraces.length > 0 && (
                <div className="bg-surface border border-stoneBorder rounded-2xl p-3 space-y-2 ss-msg-enter">
                  {live.toolTraces.slice(-4).map((tr, idx) => {
                    const toolLabel = t.voice.tools[tr.tool] || tr.tool;
                    const phaseLabel = t.voice.phases[tr.phase] || tr.phase;
                    const done = tr.phase === 'completed' || tr.phase === 'finished';
                    return (
                      <div key={tr.id} className="flex items-center justify-between gap-2 text-xs border-l-2 border-tealBrand pl-2.5">
                        <span className="font-medium text-ink">
                          {idx + 1}. {toolLabel}
                        </span>
                        <span className="inline-flex items-center gap-1 text-tealBrand shrink-0">
                          {done && <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />}
                          <span>{phaseLabel}</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Inline Sale Draft Summary Card inside Mobile Chat Stream */}
              {activeCandidate && (
                <div className="bg-surface border border-tealBrand/35 rounded-2xl p-3.5 space-y-2.5 ss-msg-enter">
                  <div className="flex items-center justify-between gap-2 border-b border-stoneBorder pb-2">
                    <span className="text-xs font-semibold text-ink">
                      {activeSnap.buyer_name || activeSnap.party_name || t.review.walkIn}
                    </span>
                    <Badge variant={activeCandidate.posting_status === 'NEEDS_REVIEW' ? 'amber' : 'teal'}>
                      {activeCandidate.posting_status === 'NEEDS_REVIEW'
                        ? t.review.statusNeedsReview
                        : t.review.statusReady}
                    </Badge>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-inkSecondary">{t.review.totalAmount}</span>
                    <span className="font-semibold text-ink tabular-nums">
                      {activeSnap.total_amount != null ? formatInr(activeSnap.total_amount, language) : '—'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onToggleMobilePreview?.(true)}
                      className="flex-1 min-h-[44px] px-3 py-2 rounded-xl bg-tealBrand hover:bg-tealBrand-hover text-white text-xs font-semibold"
                    >
                      {t.voice.openReview}
                    </button>
                  </div>
                </div>
              )}

              <div ref={mobileBottomRef} />
            </div>

            {/* Mobile Prominent Action-Required Banner above Bottom Input Bar */}
            {activeCandidate && (
              <div className="shrink-0 mb-2 bg-[#FFF7ED] border-2 border-[#FF6845] rounded-2xl p-3 space-y-2 shadow-sm ss-msg-enter">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Pointer className="w-4 h-4 text-[#FF6845] motion-safe:animate-bounce shrink-0" aria-hidden="true" />
                    <span className="text-xs font-bold text-[#202C2B] truncate">
                      {t.voice.actionNeededCue}: {activeSnap.buyer_name || activeSnap.party_name || t.review.walkIn}
                    </span>
                  </div>
                  <span className="text-xs font-semibold text-ink tabular-nums shrink-0">
                    {activeSnap.total_amount != null ? formatInr(activeSnap.total_amount, language) : '—'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {isOwnerApproval && activeVal?.policy_digest ? (
                    <button
                      type="button"
                      disabled={mobileBannerBusy}
                      onClick={async () => {
                        setMobileBannerBusy(true);
                        try {
                          await onApproveException?.(activeCandidate.candidate_id, activeRev, activeVal.policy_digest);
                        } finally {
                          setMobileBannerBusy(false);
                        }
                      }}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#92400E] text-white text-xs font-semibold disabled:opacity-50"
                    >
                      {t.review.approveException}
                    </button>
                  ) : activeCandidate.posting_status === 'PENDING_CONFIRMATION' ? (
                    <button
                      type="button"
                      disabled={mobileBannerBusy}
                      onClick={async () => {
                        setMobileBannerBusy(true);
                        try {
                          await onConfirmSale?.({
                            candidateId: activeCandidate.candidate_id,
                            revision: activeRev,
                            snapshot: activeSnap,
                          });
                        } finally {
                          setMobileBannerBusy(false);
                        }
                      }}
                      className="min-h-[40px] px-3 py-1.5 rounded-xl bg-tealBrand text-white text-xs font-semibold disabled:opacity-50"
                    >
                      {t.review.confirmSale}
                    </button>
                  ) : null}

                  <button
                    type="button"
                    disabled={mobileBannerBusy}
                    onClick={async () => {
                      setMobileBannerBusy(true);
                      try {
                        await onCancelDraft?.({ candidateId: activeCandidate.candidate_id });
                      } finally {
                        setMobileBannerBusy(false);
                      }
                    }}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] text-xs font-semibold disabled:opacity-50"
                  >
                    {t.inventory.cancelBtn}
                  </button>

                  <button
                    type="button"
                    onClick={() => onToggleMobilePreview?.(true)}
                    className="min-h-[40px] px-3 py-1.5 rounded-xl border border-stoneBorder bg-surface text-ink text-xs font-semibold ml-auto"
                  >
                    {t.voice.openReview}
                  </button>
                </div>
              </div>
            )}

            {/* Anchored Bottom Pill Input & Coral Mic + Teal Live/Send (Normal Flex Flow, Zero Overlay) */}
            <form onSubmit={handleSendText} className="shrink-0 pt-2 pb-1 space-y-1">
              <div className="flex items-center justify-between px-2 text-[11px] text-inkSecondary">
                <span className="truncate">{textNotice || t.voice.mobileHint}</span>
                <span className="shrink-0 font-medium">INR (₹)</span>
              </div>
              <div className="bg-surface border border-stoneBorder-strong rounded-[28px] shadow-sm px-2 py-1.5 flex items-center gap-1.5">
                <label htmlFor="mobile-voice-input" className="sr-only">
                  {t.voice.typeLabel}
                </label>
                <input
                  id="mobile-voice-input"
                  type="text"
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  placeholder={t.voice.typePlaceholder}
                  maxLength={1000}
                  className="flex-1 min-w-0 min-h-[44px] bg-transparent px-3 text-base text-ink focus:outline-none"
                />

                {/* Single Live Voice / Send Pill */}
                {textInput.trim() ? (
                  <button
                    type="submit"
                    disabled={sendingText}
                    className="h-11 px-4 rounded-full bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-40 ss-btn-motion"
                  >
                    <Send className="w-4 h-4" aria-hidden="true" />
                    <span>{t.voice.sendText}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => (live.micActive ? live.stopMicrophone() : live.startMicrophone())}
                    aria-pressed={live.micActive}
                    className={`h-11 pl-2 pr-3.5 rounded-full text-sm font-semibold inline-flex items-center gap-2 shrink-0 ss-btn-motion ${
                      live.micActive
                        ? 'bg-[#B91C1C] hover:bg-[#991B1B] text-white'
                        : 'bg-tealBrand hover:bg-tealBrand-hover text-white'
                    }`}
                  >
                    <span className="w-7 h-7 rounded-full bg-canvas flex items-center justify-center shrink-0">
                      {live.micActive ? (
                        <MicOff className="w-4 h-4 text-[#B91C1C]" aria-hidden="true" />
                      ) : (
                        <AudioLines className="w-4 h-4 text-tealBrand" aria-hidden="true" />
                      )}
                    </span>
                    <span>{live.micActive ? t.voice.stopMic : t.voice.liveBtn}</span>
                  </button>
                )}
              </div>
            </form>
          </>
        )}
      </div>

      {/* =====================================================================
          DESKTOP VIEW (lg+): 3-Column Agent | Session Chat | Preview (100dvh)
         ===================================================================== */}
      <div className="hidden lg:grid lg:grid-cols-12 lg:grid-rows-[minmax(0,1fr)] gap-3.5 items-stretch lg:flex-1 lg:min-h-0">
        {/* LEFT COLUMN: Agent Avatar, Lip-Sync Waveform & Coral Mic Controls */}
        <aside
          aria-label={t.voice.agentTitle}
          className={`lg:col-span-3 lg:h-full lg:min-h-0 lg:overflow-y-auto bg-surface border border-stoneBorder rounded-2xl p-3.5 flex flex-col justify-between gap-2 ss-card-motion transition-opacity duration-300 ${
            guidedFocusActive ? 'opacity-45 hover:opacity-95' : ''
          }`}
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h1 className="text-base font-semibold text-ink">{t.voice.agentTitle}</h1>
              <Badge variant={live.micActive || live.connectionState === 'speaking' ? 'teal' : 'neutral'}>
                {t.status[live.connectionState] || t.status.idle}
              </Badge>
            </div>

            <div className="flex flex-col items-center text-center space-y-2">
              <AgentAvatar
                connectionState={live.connectionState}
                sampleAudioFrame={live.sampleAudioFrame}
                speakerMuted={live.speakerMuted}
              />

              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-surfaceMuted border border-stoneBorder text-xs font-medium text-ink tabular-nums">
                <span>{statusPillText}</span>
              </div>

              <p className="hidden xl:block text-xs text-inkSecondary leading-snug max-w-[230px]">
                {t.voice.avatarHint}
              </p>
            </div>

            {live.errorCode && t.voice.errors[live.errorCode] && (
              <p
                role="alert"
                className="text-xs text-[#92400E] bg-[#FEF3C7] border border-[#FCD34D] rounded-xl px-3 py-2"
              >
                {t.voice.errors[live.errorCode]}
              </p>
            )}
          </div>

          <div className="space-y-2 pt-1">
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => (live.micActive ? live.stopMicrophone() : live.startMicrophone())}
                aria-label={live.micActive ? t.voice.stopMic : t.voice.startMic}
                aria-pressed={live.micActive}
                title={live.micActive ? t.voice.stopMic : t.voice.startMic}
                className={`w-11 h-11 rounded-full flex items-center justify-center border-2 ss-btn-motion ${
                  live.micActive
                    ? 'bg-[#B91C1C] border-[#B91C1C] text-white'
                    : 'bg-[#FF6845] hover:bg-[#F25734] border-[#202C2B]/20 text-[#202C2B]'
                }`}
              >
                {live.micActive ? (
                  <MicOff className="w-5 h-5" aria-hidden="true" />
                ) : (
                  <Mic className="w-5 h-5" aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                onClick={live.toggleSpeakerMute}
                aria-label={live.speakerMuted ? t.voice.unmuteAudio : t.voice.muteAudio}
                aria-pressed={live.speakerMuted}
                title={live.speakerMuted ? t.voice.unmuteAudio : t.voice.muteAudio}
                className="w-11 h-11 rounded-full border border-stoneBorder-strong bg-surfaceMuted hover:bg-surfaceHover text-ink flex items-center justify-center ss-btn-motion"
              >
                {live.speakerMuted ? (
                  <VolumeX className="w-5 h-5 text-inkSecondary" aria-hidden="true" />
                ) : (
                  <Volume2 className="w-5 h-5 text-tealBrand" aria-hidden="true" />
                )}
              </button>

              {live.connectionState === 'unavailable' || live.connectionState === 'ended' ? (
                <button
                  type="button"
                  onClick={() => live.reconnect().catch(() => {})}
                  aria-label={t.voice.reconnect}
                  title={t.voice.reconnect}
                  className="w-11 h-11 rounded-full border border-stoneBorder-strong bg-surfaceMuted hover:bg-surfaceHover text-tealBrand flex items-center justify-center ss-btn-motion"
                >
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!isConnectedOrActive && !live.conversationId}
                  onClick={live.endSession}
                  aria-label={t.voice.endSession}
                  title={t.voice.endSession}
                  className="w-11 h-11 rounded-full border border-stoneBorder bg-surfaceMuted hover:bg-[#FEF2F2] hover:border-[#FECACA] text-inkSecondary hover:text-[#B91C1C] flex items-center justify-center disabled:opacity-40 ss-btn-motion"
                >
                  <PhoneOff className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>

            <details className="pt-1.5 border-t border-stoneBorder text-xs group">
              <summary className="min-h-[36px] flex items-center justify-between cursor-pointer font-medium text-ink list-none">
                <span className="inline-flex items-center gap-1.5">
                  <Activity className="w-4 h-4 text-tealBrand" aria-hidden="true" />
                  <span>{t.voice.connectionDetails}</span>
                </span>
                <ChevronDown className="w-4 h-4 text-inkSecondary group-open:rotate-180" aria-hidden="true" />
              </summary>

              <div className="mt-1.5 space-y-1.5 text-xs text-inkSecondary bg-surfaceMuted border border-stoneBorder rounded-xl p-2.5">
                <div className="flex justify-between">
                  <span className="font-semibold text-ink">{t.voice.connectionScope}</span>
                  <span className="font-mono">{live.conversationId ? live.conversationId.slice(0, 8) : '—'}</span>
                </div>
                <div className="flex justify-between tabular-nums">
                  <span>{t.voice.audioSent}</span>
                  <span className="text-ink font-medium">
                    {formatBytes(live.metrics.inputBytesSent)} · {formatAudioSeconds(live.metrics.inputBytesSent, live.metrics.inputRate)}
                  </span>
                </div>
                <div className="flex justify-between tabular-nums">
                  <span>{t.voice.audioReceived}</span>
                  <span className="text-ink font-medium">
                    {formatBytes(live.metrics.outputBytesReceived)} · {formatAudioSeconds(live.metrics.outputBytesReceived, live.metrics.outputRate)}
                  </span>
                </div>
              </div>
            </details>
          </div>
        </aside>

        {/* CENTER COLUMN: Session Chat & Pinned-Bottom Composer Bar */}
        <section
          aria-label={t.voice.sessionChatTitle}
          className={`lg:col-span-5 lg:h-full lg:min-h-0 lg:overflow-hidden bg-surface border border-stoneBorder rounded-2xl p-3.5 flex flex-col justify-between ss-card-motion transition-opacity duration-300 ${
            guidedFocusActive ? 'opacity-45 hover:opacity-95' : ''
          }`}
        >
          <div className="space-y-3 flex-1 flex flex-col min-h-0">
            <div className="flex items-center justify-between border-b border-stoneBorder pb-2.5 shrink-0">
              <h2 className="text-base font-semibold text-ink">{t.voice.sessionChatTitle}</h2>
              {live.micActive && <Badge variant="teal">{t.status.listening}</Badge>}
            </div>

            <div aria-live="polite" className="flex-1 min-h-0 overflow-y-auto space-y-3 pr-1">
              {live.transcripts.length === 0 && live.toolTraces.length === 0 ? (
                <div className="bg-surfaceMuted border border-stoneBorder rounded-xl p-4 space-y-2 ss-msg-enter">
                  <p className="text-base text-ink">{t.voice.welcomeHint}</p>
                  <p className="text-sm text-inkSecondary">{t.voice.examplePrompt}</p>
                </div>
              ) : (
                <>
                  {live.transcripts.map((entry) =>
                    entry.role === 'user' ? (
                      <div key={entry.id} className="flex flex-col items-end space-y-1 ss-msg-enter">
                        <span className="text-xs font-medium text-inkSecondary bg-surfaceMuted border border-stoneBorder rounded-md px-2 py-0.5">
                          {t.voice.youLabel}
                        </span>
                        <div className="max-w-[88%] bg-surfaceMuted border border-stoneBorder rounded-2xl rounded-tr-sm px-4 py-3 text-base text-ink flex items-start gap-2.5">
                          <Mic className="w-4 h-4 text-[#FF6845] shrink-0 mt-1" aria-hidden="true" />
                          <p className="leading-relaxed break-words ss-text-apply">{entry.text}</p>
                        </div>
                      </div>
                    ) : (
                      <div key={entry.id} className="flex flex-col items-start space-y-1.5 ss-msg-enter">
                        <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                          <BrandMark size={22} />
                          <span>{t.voice.agentLabel}</span>
                          {!entry.finished && <Badge variant="teal">{t.voice.partialTag}</Badge>}
                        </div>
                        <div className="max-w-[92%] bg-surface border border-stoneBorder rounded-2xl rounded-tl-sm px-4 py-3 text-base text-ink shadow-sm">
                          <p className="leading-relaxed break-words ss-text-apply">{entry.text}</p>
                        </div>
                      </div>
                    )
                  )}

                  {live.toolTraces.length > 0 && (
                    <div className="flex flex-col items-start space-y-1.5 ss-msg-enter">
                      <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                        <BrandMark size={22} />
                        <span>{t.voice.actionsTitle}</span>
                      </div>
                      <div className="w-full max-w-[92%] bg-surface border border-stoneBorder rounded-2xl p-4 space-y-2.5">
                        {live.toolTraces.slice(-5).map((tr, idx) => {
                          const toolLabel = t.voice.tools[tr.tool] || tr.tool;
                          const phaseLabel = t.voice.phases[tr.phase] || tr.phase;
                          const done = tr.phase === 'completed' || tr.phase === 'finished';
                          return (
                            <div
                              key={tr.id}
                              className="flex items-center justify-between gap-3 text-sm border-l-2 border-tealBrand pl-3 py-0.5 ss-text-apply"
                            >
                              <div className="font-medium text-ink">
                                <span className="tabular-nums text-inkSecondary mr-1.5">{idx + 1}.</span>
                                <span>{toolLabel}</span>
                              </div>
                              <span className="inline-flex items-center gap-1 text-xs font-medium text-tealBrand shrink-0">
                                {done && <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />}
                                <span>{phaseLabel}</span>
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}
              <div ref={chatBottomRef} />
            </div>
          </div>

          <form onSubmit={handleSendText} className="pt-3 mt-2 border-t border-stoneBorder space-y-1.5 shrink-0">
            {textNotice && <p className="text-xs text-inkSecondary">{textNotice}</p>}
            <div className="flex items-center gap-2 bg-surfaceMuted border border-stoneBorder-strong rounded-xl p-1.5">
              <label htmlFor="voice-text-input" className="sr-only">
                {t.voice.typeLabel}
              </label>
              <input
                id="voice-text-input"
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder={t.voice.typePlaceholder}
                maxLength={1000}
                className="flex-1 min-w-[160px] min-h-[44px] bg-transparent px-3 py-2 text-base text-ink focus:outline-none"
              />
              <div className="flex items-center gap-1.5 ml-auto shrink-0">
                <button
                  type="button"
                  onClick={() => (live.micActive ? live.stopMicrophone() : live.startMicrophone())}
                  aria-pressed={live.micActive}
                  className={`min-h-[44px] px-3.5 py-2 rounded-lg text-sm font-semibold inline-flex items-center gap-1.5 ss-btn-motion ${
                    live.micActive
                      ? 'bg-[#B91C1C] text-white'
                      : 'bg-[#FF6845] hover:bg-[#F25734] text-[#202C2B]'
                  }`}
                >
                  {live.micActive ? (
                    <>
                      <MicOff className="w-4 h-4" aria-hidden="true" />
                      <span>{t.voice.stopMic}</span>
                    </>
                  ) : (
                    <>
                      <Mic className="w-4 h-4" aria-hidden="true" />
                      <span>{t.voice.voiceBtn}</span>
                    </>
                  )}
                </button>

                <button
                  type="submit"
                  disabled={sendingText || !textInput.trim()}
                  className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold inline-flex items-center gap-1.5 disabled:opacity-40 ss-btn-motion"
                >
                  <Send className="w-4 h-4" aria-hidden="true" />
                  <span>{t.voice.sendText}</span>
                </button>
              </div>
            </div>
          </form>
        </section>

        {/* RIGHT COLUMN: Preview (Sale Draft / Invoice + Live Stock Reflection) */}
        <div className="lg:col-span-4 lg:h-full lg:min-h-0 lg:overflow-y-auto space-y-3 pr-0.5">
          <div
            className={`bg-surface border rounded-2xl p-4 space-y-2.5 transition-shadow duration-300 ${
              guidedFocusActive
                ? 'border-[#FF6845] ring-2 ring-[#FF6845] ring-offset-2 ring-offset-canvas'
                : 'border-stoneBorder'
            }`}
          >
            <h2 className="text-base font-semibold text-ink">{t.voice.previewTitle}</h2>
            <SaleReviewCard
              candidateActions={candidateActions}
              candidates={candidates}
              selectedCandidateId={selectedCandidateId}
              onSelectCandidate={onSelectCandidate}
              validationByCandidate={validationByCandidate}
              savedReceipt={savedReceipt}
              onClearSavedReceipt={onClearSavedReceipt}
              getRequestId={getRequestId}
              onApproveException={onApproveException}
              onConfirmSale={onConfirmSale}
              onCancelDraft={onCancelDraft}
              onClarifyCandidate={onClarifyCandidate}
              onReviewCandidate={onReviewCandidate}
              guidedFocusActive={guidedFocusActive}
              onDismissGuidedFocus={() => setDismissedFocusKey(guidedFocusKey)}
              language={language}
              t={t}
            />
          </div>

          <StockReflectionCard
            activeCandidate={activeCandidate}
            savedReceipt={savedReceipt}
            inventory={inventory}
            t={t}
          />
        </div>
      </div>
    </div>
  );
}
