import React from 'react';
import { Activity, Clock, Cpu, Radio } from 'lucide-react';
import Badge from '../../components/common/Badge';
import BusinessPulseCards from '../overview/BusinessPulseCards';
import { formatAudioSeconds, formatBytes } from '../../i18n/translations';

export default function TelemetryTab({
  live,
  summary,
  pendingCount = 0,
  language = 'en',
  t,
}) {
  const latencyText =
    live.latency.status === 'interrupted'
      ? t.voice.interruptedNoLatency
      : live.latency.status === 'measured' && live.latency.latencyMs != null
      ? `${live.latency.latencyMs} ms`
      : t.voice.notMeasured;

  return (
    <section aria-labelledby="telemetry-heading" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 id="telemetry-heading" className="text-xl font-semibold text-ink">
            {t.voice.telemetryTitle}
          </h1>
          <p className="text-base text-inkSecondary mt-0.5">{t.voice.telemetrySubtitle}</p>
        </div>
        <Badge variant={live.micActive || live.connectionState === 'speaking' ? 'teal' : 'neutral'}>
          {t.status[live.connectionState] || t.status.idle}
        </Badge>
      </div>

      {/* Business Pulse KPIs */}
      <BusinessPulseCards
        summary={summary}
        pendingCount={pendingCount}
        language={language}
        t={t}
      />

      {live.photoActivity && <section aria-label={t.voice.photoTimings} className="bg-surface border border-stoneBorder rounded-xl p-5 space-y-4">
        <h2 className="text-base font-semibold text-ink">{t.voice.photoTimings}</h2>
        <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-4">
          {Object.entries(t.voice.photoTimingLabels).map(([key, label]) => <div key={key}>
            <dt className="text-sm text-inkSecondary">{label}</dt>
            <dd className="text-base font-semibold tabular-nums text-ink mt-1">{live.photoActivity[key] == null ? '—'
              : key.endsWith('Bytes') || key === 'byteCount' ? formatBytes(live.photoActivity[key])
              : `${new Intl.NumberFormat(language).format(live.photoActivity[key])} ms`}</dd>
          </div>)}
        </dl>
        <p className="text-sm text-inkSecondary">{t.voice.photoTimingNote}</p>
      </section>}

      {/* Live Voice Telemetry & Audio Byte Counters (§10.1) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-surface border border-stoneBorder rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink flex items-center gap-2">
              <Radio className="w-4 h-4 text-tealBrand" aria-hidden="true" />
              <span>{t.voice.connectionDetails}</span>
            </h2>
            <Badge variant="teal">{t.voice.connectionScope}</Badge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 tabular-nums">
            <div className="bg-surfaceMuted border border-stoneBorder rounded-lg p-3.5">
              <div className="text-xs font-medium text-inkSecondary">{t.voice.audioSent}</div>
              <div className="text-lg font-semibold text-ink mt-1">
                {formatBytes(live.metrics.inputBytesSent)}
              </div>
              <div className="text-xs text-inkSecondary mt-0.5">
                {formatAudioSeconds(live.metrics.inputBytesSent, live.metrics.inputRate)} · {live.metrics.inputBytesSent} B
              </div>
            </div>

            <div className="bg-surfaceMuted border border-stoneBorder rounded-lg p-3.5">
              <div className="text-xs font-medium text-inkSecondary">{t.voice.audioReceived}</div>
              <div className="text-lg font-semibold text-ink mt-1">
                {formatBytes(live.metrics.outputBytesReceived)}
              </div>
              <div className="text-xs text-inkSecondary mt-0.5">
                {formatAudioSeconds(live.metrics.outputBytesReceived, live.metrics.outputRate)} · {live.metrics.outputBytesReceived} B
              </div>
            </div>
          </div>

          <div className="bg-surfaceMuted border border-stoneBorder rounded-lg p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm text-inkSecondary">
              <Clock className="w-4 h-4 text-tealBrand shrink-0" aria-hidden="true" />
              <span>{t.voice.lastResponse}</span>
            </div>
            <span className="text-base font-semibold text-ink tabular-nums text-right">
              {latencyText}
            </span>
          </div>

          {live.metrics.lastConnectionSummary && (
            <div className="bg-surfaceMuted border border-stoneBorder rounded-lg p-3.5 text-xs text-inkSecondary space-y-1 tabular-nums">
              <div className="font-semibold text-ink">{t.voice.lastConnectionSummary}</div>
              <div>
                {t.voice.audioSent}: {formatBytes(live.metrics.lastConnectionSummary.inputBytesSent)} ·{' '}
                {t.voice.audioReceived}: {formatBytes(live.metrics.lastConnectionSummary.outputBytesReceived)}
              </div>
            </div>
          )}

          <div className="text-xs text-inkSecondary space-y-1 pt-1 border-t border-stoneBorder">
            <p>
              {t.voice.conversationId}: <span className="font-mono text-ink">{live.conversationId || '—'}</span>
            </p>
            <p>{t.voice.measurementBoundary}</p>
            <p>{t.voice.byteDisclaimer}</p>
          </div>
        </div>

        {/* Agent Tool Trace Log */}
        <div className="bg-surface border border-stoneBorder rounded-xl p-5 space-y-4">
          <h2 className="text-base font-semibold text-ink flex items-center gap-2">
            <Cpu className="w-4 h-4 text-tealBrand" aria-hidden="true" />
            <span>{t.voice.toolTraceHeading}</span>
          </h2>

          {live.toolTraces.length === 0 ? (
            <div className="bg-surfaceMuted border border-stoneBorder rounded-lg p-6 text-center text-sm text-inkSecondary">
              <Activity className="w-6 h-6 text-tealBrand mx-auto mb-2 opacity-60" aria-hidden="true" />
              <span>{t.voice.noToolTraces}</span>
            </div>
          ) : (
            <div className="border border-stoneBorder rounded-lg overflow-hidden">
              <table className="w-full text-left text-sm">
                <thead className="bg-surfaceMuted text-inkSecondary border-b border-stoneBorder">
                  <tr>
                    <th className="px-3 py-2 font-medium">{t.voice.actionsTitle}</th>
                    <th className="px-3 py-2 font-medium">Phase</th>
                    <th className="px-3 py-2 font-medium text-right">ms</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stoneBorder">
                  {live.toolTraces.slice(-12).reverse().map((tr) => (
                    <tr key={tr.id}>
                      <td className="px-3 py-2 font-mono text-xs text-ink">{tr.tool}</td>
                      <td className="px-3 py-2 text-xs text-inkSecondary">{tr.phase}</td>
                      <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-ink">
                        {tr.durationMs != null ? `${tr.durationMs}` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
