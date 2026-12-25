import React, { useEffect, useState } from 'react';
import { Check, Loader2, Square, TriangleAlert } from 'lucide-react';

export default function PhotoMessage({ entry, activity, onStop, language = 'en', t }) {
  const current = activity?.id === entry.id ? activity : null;
  const phase = current?.phase || entry.photoPhase || 'replayed';
  const waiting = !['done', 'error', 'stopped', 'replayed'].includes(phase);
  const [longWait, setLongWait] = useState(false);
  useEffect(() => {
    setLongWait(false);
    if (!current || !waiting || current.totalMs != null || current.receivedAt == null) return;
    const timer = setTimeout(() => setLongWait(true), Math.max(0, 8000 - (performance.now() - current.receivedAt)));
    return () => clearTimeout(timer);
  }, [current?.id, current?.receivedAt, waiting, current?.totalMs]);
  const percent = current ? Math.min(100, Math.floor(current.receivedBytes / current.byteCount * 100)) : 100;
  const label = t.voice.photoStages[phase];
  const Icon = phase === 'error' ? TriangleAlert : waiting ? Loader2 : Check;
  return <div className="min-w-0 space-y-2">
    <img src={entry.photo} alt={t.voice.photoPreview} className="max-h-56 max-w-full rounded-lg object-contain" />
    {entry.text && <p className="leading-relaxed break-words ss-text-apply">{entry.text}</p>}
    <div className="rounded-lg bg-surfaceMuted text-ink border border-stoneBorder px-3 py-2.5 space-y-2">
      <div className="flex items-center gap-2">
        <Icon size={16} aria-hidden="true" className={waiting ? 'shrink-0 text-tealBrand animate-spin motion-reduce:animate-none'
          : phase === 'error' ? 'shrink-0 text-[var(--status-danger)]' : 'shrink-0 text-tealBrand'} />
        <span role="status" aria-live="polite" className="flex-1 text-sm font-medium">{label}</span>
        {phase === 'uploading' && <span aria-hidden="true" className="text-xs tabular-nums text-inkSecondary">{new Intl.NumberFormat(language, { style: 'percent' }).format(percent / 100)}</span>}
      </div>
      {phase === 'uploading' && <progress aria-label={t.voice.photoStages.uploading} max={current.byteCount} value={current.receivedBytes}
        className="block w-full h-1.5 accent-tealBrand" />}
      {longWait && <p className="text-sm text-inkSecondary leading-relaxed">{t.voice.photoLongWait}</p>}
      {phase === 'error' && <p className="text-sm text-inkSecondary">{current?.receivedAt != null || entry.photoReceived
        ? t.voice.photoResponseFailed : t.voice.photoSendFailed}</p>}
      {waiting && <button type="button" onClick={onStop} title={t.voice.stopPhotoHint}
        className="min-h-[44px] px-2 -ml-2 rounded-md text-sm text-inkSecondary inline-flex items-center gap-2 hover:bg-surfaceHover active:translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-tealBrand">
        <Square size={12} aria-hidden="true" />{t.voice.stopPhotoResponse}
      </button>}
    </div>
  </div>;
}
