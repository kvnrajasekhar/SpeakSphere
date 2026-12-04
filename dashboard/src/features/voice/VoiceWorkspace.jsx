import React, { useState } from 'react';
import {
  Activity,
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
import BusinessPulseCards from '../overview/BusinessPulseCards';
import SaleReviewCard from './SaleReviewCard';
import { formatAudioSeconds, formatBytes, formatTemplate } from '../../i18n/translations';

export default function VoiceWorkspace({
  live,
  summary,
  candidates = [],
  selectedCandidateId,
  onSelectCandidate,
  validationByCandidate,
  savedReceipt,
  onClearSavedReceipt,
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
  const [mobilePanel, setMobilePanel] = useState('conversation'); // conversation | review

  const pendingCount = candidates.filter(
    (c) => c.posting_status !== 'POSTED' && c.posting_status !== 'CANCELLED'
  ).length;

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

  const latencyDisplay =
    live.latency.status === 'interrupted'
      ? t.voice.interruptedNoLatency
      : live.latency.status === 'measured' && live.latency.latencyMs != null
      ? `${live.latency.latencyMs} ms`
      : t.voice.notMeasured;

  const isConnectedOrActive = ['listening', 'processing', 'speaking', 'idle'].includes(
    live.connectionState
  );

  return (
    <div className="space-y-5">
      {/* Mobile-only notice banner when a sale draft is waiting */}
      {pendingCount > 0 && mobilePanel === 'conversation' && (
        <div className="lg:hidden bg-tealBrand-tint border border-[#B9D8D4] rounded-xl p-3.5 flex items-center justify-between gap-3">
          <span className="text-sm font-semibold text-ink">{t.voice.reviewReadyBanner}</span>
          <button
            type="button"
            onClick={() => setMobilePanel('review')}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand text-white text-sm font-semibold shrink-0"
          >
            {t.voice.openReview}
          </button>
        </div>
      )}

      {/* Mobile View Switcher (< lg) */}
      <div className="lg:hidden grid grid-cols-2 gap-2 bg-surface border border-stoneBorder rounded-xl p-1.5">
        <button
          type="button"
          onClick={() => setMobilePanel('conversation')}
          className={`min-h-[44px] rounded-lg text-sm font-semibold ${
            mobilePanel === 'conversation' ? 'bg-tealBrand text-white' : 'text-inkSecondary hover:text-ink'
          }`}
        >
          {t.voice.mobileSwitchConversation}
        </button>
        <button
          type="button"
          onClick={() => setMobilePanel('review')}
          className={`min-h-[44px] rounded-lg text-sm font-semibold inline-flex items-center justify-center gap-2 ${
            mobilePanel === 'review' ? 'bg-tealBrand text-white' : 'text-inkSecondary hover:text-ink'
          }`}
        >
          <span>{t.voice.mobileSwitchReview}</span>
          {pendingCount > 0 && (
            <span
              className={`px-2 py-0.5 rounded-full text-xs tabular-nums ${
                mobilePanel === 'review' ? 'bg-white text-tealBrand' : 'bg-[#FEF3C7] text-[#92400E]'
              }`}
            >
              {pendingCount}
            </span>
          )}
        </button>
      </div>

      {/* Responsive 3-region Desktop / 2-region Tablet / 1-column Mobile Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Region (~260px / 3 cols): Voice Controls & Diagnostics */}
        <aside className="lg:col-span-3 bg-surface border border-stoneBorder rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h1 className="text-base font-semibold text-ink">{t.voice.controlsTitle}</h1>
            <Badge variant={live.micActive ? 'teal' : 'neutral'}>
              {t.status[live.connectionState] || t.status.idle}
            </Badge>
          </div>

          {/* Primary Voice Action Buttons */}
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => (live.micActive ? live.stopMicrophone() : live.startMicrophone())}
              className={`w-full min-h-[52px] px-4 py-3 rounded-xl text-base font-semibold inline-flex items-center justify-center gap-2.5 ${
                live.micActive
                  ? 'bg-[#B91C1C] hover:bg-[#991B1B] text-white'
                  : 'bg-tealBrand hover:bg-tealBrand-hover text-white'
              }`}
            >
              {live.micActive ? (
                <>
                  <MicOff className="w-5 h-5" aria-hidden="true" />
                  <span>{t.voice.stopMic}</span>
                </>
              ) : (
                <>
                  <Mic className="w-5 h-5" aria-hidden="true" />
                  <span>{t.voice.startMic}</span>
                </>
              )}
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={live.toggleSpeakerMute}
                aria-pressed={live.speakerMuted}
                className="min-h-[44px] px-3 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center justify-center gap-1.5"
              >
                {live.speakerMuted ? (
                  <VolumeX className="w-4 h-4 text-inkSecondary" aria-hidden="true" />
                ) : (
                  <Volume2 className="w-4 h-4 text-tealBrand" aria-hidden="true" />
                )}
                <span className="truncate">
                  {live.speakerMuted ? t.voice.unmuteAudio : t.voice.muteAudio}
                </span>
              </button>

              {live.connectionState === 'unavailable' || live.connectionState === 'ended' ? (
                <button
                  type="button"
                  onClick={() => live.reconnect().catch(() => {})}
                  className="min-h-[44px] px-3 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className="w-4 h-4 text-tealBrand" aria-hidden="true" />
                  <span>{t.voice.reconnect}</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!isConnectedOrActive && !live.conversationId}
                  onClick={live.endSession}
                  className="min-h-[44px] px-3 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-inkSecondary hover:text-ink text-sm font-medium inline-flex items-center justify-center gap-1.5 disabled:opacity-40"
                >
                  <PhoneOff className="w-4 h-4" aria-hidden="true" />
                  <span>{t.voice.endSession}</span>
                </button>
              )}
            </div>
          </div>

          {/* Live Microphone Audio Level Bar (scaleX GPU transform) */}
          {live.micActive && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs font-medium text-tealBrand">
                <span>{t.status.listening}</span>
                <span className="tabular-nums">{Math.round(live.micLevel * 100)}%</span>
              </div>
              <div
                className="h-2 w-full rounded-full bg-surfaceMuted border border-stoneBorder overflow-hidden"
                role="meter"
                aria-label={t.voice.micLevelLabel}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(live.micLevel * 100)}
              >
                <div
                  className="h-full w-full bg-tealBrand origin-left"
                  style={{ transform: `scaleX(${Math.max(0.04, Math.min(1, live.micLevel * 3))})` }}
                />
              </div>
            </div>
          )}

          {live.speakerMuted && (
            <p className="text-xs text-inkSecondary">{t.voice.micMutedHint}</p>
          )}

          {/* Error / Recovery Message */}
          {live.errorCode && t.voice.errors[live.errorCode] && (
            <p
              role="alert"
              className="text-sm text-[#92400E] bg-[#FEF3C7] border border-[#FCD34D] rounded-lg px-3 py-2.5"
            >
              {t.voice.errors[live.errorCode]}
            </p>
          )}

          {/* Typed Fallback Input */}
          <form onSubmit={handleSendText} className="space-y-2 pt-2 border-t border-stoneBorder">
            <label htmlFor="voice-text-input" className="block text-sm font-medium text-ink">
              {t.voice.typeLabel}
            </label>
            <div className="flex gap-2">
              <input
                id="voice-text-input"
                type="text"
                value={textInput}
                onChange={(e) => setTextInput(e.target.value)}
                placeholder={t.voice.typePlaceholder}
                maxLength={1000}
                className="flex-1 min-w-0 min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
              />
              <button
                type="submit"
                disabled={sendingText || !textInput.trim()}
                className="min-h-[44px] px-3.5 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold inline-flex items-center gap-1.5 shrink-0 disabled:opacity-40"
                aria-label={t.voice.sendText}
              >
                <Send className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            {textNotice && <p className="text-xs text-inkSecondary">{textNotice}</p>}
          </form>

          {/* Last Voice Response Latency */}
          <div className="pt-2 border-t border-stoneBorder flex items-center justify-between gap-2 text-sm">
            <span className="text-inkSecondary">{t.voice.lastResponse}</span>
            <span className="font-semibold text-ink tabular-nums text-right">
              {latencyDisplay}
            </span>
          </div>

          {/* Expandable Inline Connection Details (Brief §10.1, Zero Overlays) */}
          <details className="pt-2 border-t border-stoneBorder text-sm group">
            <summary className="min-h-[44px] flex items-center justify-between cursor-pointer font-medium text-ink list-none">
              <span className="inline-flex items-center gap-2">
                <Activity className="w-4 h-4 text-tealBrand" aria-hidden="true" />
                <span>{t.voice.connectionDetails}</span>
              </span>
              <ChevronDown className="w-4 h-4 text-inkSecondary group-open:rotate-180" aria-hidden="true" />
            </summary>

            <div className="mt-3 space-y-3 text-xs text-inkSecondary bg-surfaceMuted border border-stoneBorder rounded-lg p-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-ink">{t.voice.connectionScope}</span>
                <span className="font-mono">{live.conversationId ? live.conversationId.slice(0, 8) : '—'}</span>
              </div>

              <div className="space-y-1.5 tabular-nums">
                <div className="flex justify-between gap-2">
                  <span>{t.voice.audioSent}</span>
                  <span className="font-medium text-ink">
                    {formatBytes(live.metrics.inputBytesSent)} ·{' '}
                    {formatAudioSeconds(live.metrics.inputBytesSent, live.metrics.inputRate)} ({live.metrics.inputBytesSent} B)
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span>{t.voice.audioReceived}</span>
                  <span className="font-medium text-ink">
                    {formatBytes(live.metrics.outputBytesReceived)} ·{' '}
                    {formatAudioSeconds(live.metrics.outputBytesReceived, live.metrics.outputRate)} ({live.metrics.outputBytesReceived} B)
                  </span>
                </div>
              </div>

              {live.metrics.lastConnectionSummary && (
                <div className="pt-2 border-t border-stoneBorder space-y-1 tabular-nums">
                  <div className="font-medium text-ink">{t.voice.lastConnectionSummary}</div>
                  <div>
                    {t.voice.audioSent}: {formatBytes(live.metrics.lastConnectionSummary.inputBytesSent)} ·{' '}
                    {t.voice.audioReceived}: {formatBytes(live.metrics.lastConnectionSummary.outputBytesReceived)}
                  </div>
                </div>
              )}

              <p className="leading-relaxed">{t.voice.measurementBoundary}</p>
              <p className="leading-relaxed">{t.voice.byteDisclaimer}</p>

              <div className="pt-2 border-t border-stoneBorder space-y-1">
                <div className="font-semibold text-ink">{t.voice.toolTraceHeading}</div>
                {live.toolTraces.length === 0 ? (
                  <div>{t.voice.noToolTraces}</div>
                ) : (
                  <ul className="space-y-1">
                    {live.toolTraces.slice(-6).map((tr) => (
                      <li key={tr.id} className="flex justify-between gap-2 font-mono">
                        <span className="truncate">{tr.tool} ({tr.phase})</span>
                        <span className="tabular-nums shrink-0">
                          {tr.durationMs != null ? `${tr.durationMs}ms` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </details>
        </aside>

        {/* Center Region (5 cols on lg): Pulse Strip + Conversation & Action History */}
        <div
          className={`lg:col-span-5 space-y-4 ${
            mobilePanel === 'conversation' ? 'block' : 'hidden lg:block'
          }`}
        >
          <BusinessPulseCards
            summary={summary}
            pendingCount={pendingCount}
            language={language}
            t={t}
          />

          <section
            aria-label={t.voice.conversationTitle}
            className="bg-surface border border-stoneBorder rounded-xl p-4 sm:p-5 space-y-4"
          >
            <h2 className="text-base font-semibold text-ink">{t.voice.conversationTitle}</h2>

            {/* Finalized and live partial captions */}
            <div aria-live="polite" className="space-y-3 max-h-[380px] overflow-y-auto pr-1">
              {live.transcripts.length === 0 ? (
                <div className="bg-surfaceMuted border border-stoneBorder rounded-xl p-4 space-y-2">
                  <p className="text-base text-ink">{t.voice.welcomeHint}</p>
                  <p className="text-sm text-inkSecondary">{t.voice.examplePrompt}</p>
                </div>
              ) : (
                live.transcripts.map((entry) => (
                  <div
                    key={entry.id}
                    className={`rounded-xl px-4 py-3 text-base ${
                      entry.role === 'user'
                        ? 'bg-tealBrand-tint border border-[#B9D8D4] text-ink ml-4'
                        : 'bg-surfaceMuted border border-stoneBorder text-ink mr-4'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-semibold text-inkSecondary mb-1">
                      <span>{entry.role === 'user' ? t.voice.youLabel : t.voice.agentLabel}</span>
                      {!entry.finished && <span>{t.voice.partialTag}</span>}
                    </div>
                    <p className="leading-relaxed break-words">{entry.text}</p>
                  </div>
                ))
              )}
            </div>

            {/* Plain-English Agent Actions */}
            {live.toolTraces.length > 0 && (
              <div className="pt-3 border-t border-stoneBorder space-y-2">
                <h3 className="text-sm font-semibold text-inkSecondary">{t.voice.actionsTitle}</h3>
                <ul className="space-y-1.5">
                  {live.toolTraces.slice(-5).map((tr) => {
                    const toolLabel = t.voice.tools[tr.tool] || tr.tool;
                    const phaseLabel = t.voice.phases[tr.phase] || tr.phase;
                    return (
                      <li
                        key={tr.id}
                        className="text-sm bg-surfaceMuted border border-stoneBorder rounded-lg px-3 py-2 flex items-center justify-between gap-2"
                      >
                        <span className="font-medium text-ink">{toolLabel}</span>
                        <span className="text-xs text-inkSecondary shrink-0">{phaseLabel}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </section>
        </div>

        {/* Right Region (4 cols on lg): Receipt-Style Sale Review */}
        <div
          className={`lg:col-span-4 ${
            mobilePanel === 'review' ? 'block' : 'hidden lg:block'
          }`}
        >
          <SaleReviewCard
            candidates={candidates}
            selectedCandidateId={selectedCandidateId}
            onSelectCandidate={onSelectCandidate}
            validationByCandidate={validationByCandidate}
            savedReceipt={savedReceipt}
            onClearSavedReceipt={onClearSavedReceipt}
            onApproveException={onApproveException}
            onConfirmSale={onConfirmSale}
            onCancelDraft={onCancelDraft}
            onClarifyCandidate={onClarifyCandidate}
            onReviewCandidate={onReviewCandidate}
            language={language}
            t={t}
          />
        </div>
      </div>
    </div>
  );
}
