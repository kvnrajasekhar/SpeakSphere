import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  Mic,
  MicOff,
  PhoneOff,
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
import { formatAudioSeconds, formatBytes } from '../../i18n/translations';

export default function VoiceWorkspace({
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
  language = 'en',
  t,
}) {
  const [textInput, setTextInput] = useState('');
  const [sendingText, setSendingText] = useState(false);
  const [textNotice, setTextNotice] = useState('');
  const [mobilePanel, setMobilePanel] = useState('conversation'); // agent | conversation | review
  const chatBottomRef = useRef(null);

  const pending = candidates.filter(
    (c) => c.posting_status !== 'POSTED' && c.posting_status !== 'CANCELLED'
  );
  const activeCandidate =
    pending.find((c) => c.candidate_id === selectedCandidateId) || pending[0] || null;

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [live.transcripts.length, live.toolTraces.length]);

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
    } catch (err) {
      setTextNotice(err.message || t.voice.errors.disconnected);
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

  const statusPillText = `${t.status[live.connectionState] || t.status.idle} · ${latencyText}`;

  return (
    <div className="space-y-3 lg:h-full lg:min-h-0 flex flex-col">
      {/* Mobile-only notice banner when a sale draft is waiting */}
      {pending.length > 0 && mobilePanel !== 'review' && (
        <div className="lg:hidden bg-tealBrand-tint border border-[#B9D8D4] rounded-xl p-3.5 flex items-center justify-between gap-3 ss-msg-enter">
          <span className="text-sm font-semibold text-ink">{t.voice.reviewReadyBanner}</span>
          <button
            type="button"
            onClick={() => setMobilePanel('review')}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand text-white text-sm font-semibold shrink-0 ss-btn-motion"
          >
            {t.voice.openReview}
          </button>
        </div>
      )}

      {/* Mobile 3-Tab Switcher (< lg) */}
      <div className="lg:hidden grid grid-cols-3 gap-1.5 bg-surface border border-stoneBorder rounded-xl p-1.5">
        <button
          type="button"
          onClick={() => setMobilePanel('agent')}
          className={`min-h-[44px] rounded-lg text-sm font-semibold ss-btn-motion ${
            mobilePanel === 'agent' ? 'bg-tealBrand text-white' : 'text-inkSecondary hover:text-ink'
          }`}
        >
          {t.voice.mobileSwitchAgent}
        </button>
        <button
          type="button"
          onClick={() => setMobilePanel('conversation')}
          className={`min-h-[44px] rounded-lg text-sm font-semibold ss-btn-motion ${
            mobilePanel === 'conversation' ? 'bg-tealBrand text-white' : 'text-inkSecondary hover:text-ink'
          }`}
        >
          {t.voice.mobileSwitchConversation}
        </button>
        <button
          type="button"
          onClick={() => setMobilePanel('review')}
          className={`min-h-[44px] rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-1.5 ss-btn-motion ${
            mobilePanel === 'review' ? 'bg-tealBrand text-white' : 'text-inkSecondary hover:text-ink'
          }`}
        >
          <span>{t.voice.mobileSwitchReview}</span>
          {pending.length > 0 && (
            <span
              className={`px-1.5 py-0.5 rounded-full text-xs tabular-nums ${
                mobilePanel === 'review' ? 'bg-white text-tealBrand' : 'bg-[#FEF3C7] text-[#92400E]'
              }`}
            >
              {pending.length}
            </span>
          )}
        </button>
      </div>

      {/* Reference 3-Column Agent Workspace Layout fitting strictly inside 100dvh on desktop */}
      <div className="grid grid-cols-1 lg:grid-cols-12 lg:grid-rows-[minmax(0,1fr)] gap-3.5 items-stretch lg:flex-1 lg:min-h-0">
        {/* LEFT COLUMN: Agent Avatar, Lip-Sync Waveform & Coral Mic Controls */}
        <aside
          aria-label={t.voice.agentTitle}
          className={`lg:col-span-3 lg:h-full lg:min-h-0 lg:overflow-y-auto bg-surface border border-stoneBorder rounded-2xl p-3.5 flex flex-col justify-between gap-2 ss-card-motion ${
            mobilePanel === 'agent' ? 'flex' : 'hidden lg:flex'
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

              {/* Status & Real Latency Pill */}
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
            {/* Circular Controls matching reference: Coral Mic + Secondary Control */}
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

            {/* Inline Expandable Connection Details (Always visible inside 100dvh, Zero Overlays) */}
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
          className={`lg:col-span-5 lg:h-full lg:min-h-0 lg:overflow-hidden bg-surface border border-stoneBorder rounded-2xl p-3.5 flex flex-col justify-between min-h-[320px] ss-card-motion ${
            mobilePanel === 'conversation' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          <div className="space-y-3 flex-1 flex flex-col min-h-0">
            <div className="flex items-center justify-between border-b border-stoneBorder pb-2.5 shrink-0">
              <h2 className="text-base font-semibold text-ink">{t.voice.sessionChatTitle}</h2>
              {live.micActive && (
                <Badge variant="teal">{t.status.listening}</Badge>
              )}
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
                          {!entry.finished && (
                            <Badge variant="teal">{t.voice.partialTag}</Badge>
                          )}
                        </div>
                        <div className="max-w-[92%] bg-surface border border-stoneBorder rounded-2xl rounded-tl-sm px-4 py-3 text-base text-ink shadow-sm">
                          <p className="leading-relaxed break-words ss-text-apply">{entry.text}</p>
                        </div>
                      </div>
                    )
                  )}

                  {/* Real Agent Tool Action Card inside Session Chat */}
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

          {/* Bottom Composer Bar matching reference: Input + Coral Voice Pill + Teal Send */}
          <form onSubmit={handleSendText} className="pt-3 mt-2 border-t border-stoneBorder space-y-1.5 shrink-0">
            {textNotice && <p className="text-xs text-inkSecondary">{textNotice}</p>}
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 bg-surfaceMuted border border-stoneBorder-strong rounded-xl p-1.5">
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
        <div
          className={`lg:col-span-4 lg:h-full lg:min-h-0 lg:overflow-y-auto space-y-3 pr-0.5 ${
            mobilePanel === 'review' ? 'block' : 'hidden lg:block'
          }`}
        >
          <div className="bg-surface border border-stoneBorder rounded-2xl p-4 space-y-2.5">
            <h2 className="text-base font-semibold text-ink">{t.voice.previewTitle}</h2>
            <SaleReviewCard
              candidates={candidates}
              selectedCandidateId={selectedCandidateId}
              onSelectCandidate={onSelectCandidate}
              validationByCandidate={validationByCandidate}
              savedReceipt={savedReceipt}
              onClearSavedReceipt={onClearSavedReceipt}
              conversationId={live.conversationId}
              requestId={
                activeCandidate
                  ? getRequestId?.(
                      activeCandidate.candidate_id,
                      activeCandidate.revision || activeCandidate.snapshot_sha256
                    )
                  : undefined
              }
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
      </div>
    </div>
  );
}
