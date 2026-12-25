/* Hallmark · waive 28b · camera dialog is mounted after a user gesture and never the LCP · a live permission-gated webcam has no prerecorded poster */
import React, { useEffect, useRef, useState } from 'react';
import { Camera, ImagePlus, Loader2, Mic, Send, X } from 'lucide-react';
import { preparePhoto } from './photoUtils';

const LIVE_BAR_COUNT = 5;

function MobileLiveButton({ active, connectionState, sampleAudioFrame, onClick, ariaLabel }) {
  const barRefs = useRef([]);
  const haloRef = useRef(null);

  useEffect(() => {
    if (!active) return undefined;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const bands = new Float32Array(LIVE_BAR_COUNT);
    let rafId = 0;
    let phase = 0;

    const tick = () => {
      phase += 0.18;
      const sample = sampleAudioFrame ? sampleAudioFrame(bands) : { overall: 0, isSpeaking: false, isListening: true };
      const energy = Math.min(1, Math.max(0.08, sample.overall || (0.12 + 0.08 * Math.sin(phase))));

      if (!prefersReduced) {
        if (haloRef.current) {
          haloRef.current.style.transform = `scale(${(1.06 + energy * 0.34).toFixed(3)})`;
          haloRef.current.style.opacity = `${Math.min(0.65, 0.22 + energy * 0.55).toFixed(2)}`;
        }
        for (let i = 0; i < LIVE_BAR_COUNT; i += 1) {
          const bar = barRefs.current[i];
          if (!bar) continue;
          const centerWeight = 1 - Math.abs(i - (LIVE_BAR_COUNT - 1) / 2) / 3;
          const band = bands[i] || 0;
          const wave = 0.24 + 0.32 * Math.abs(Math.sin(phase * 1.6 + i * 0.85));
          const level = Math.max(0.22, Math.min(1, (band * 1.6 + wave * (0.55 + energy)) * (0.65 + 0.45 * centerWeight)));
          bar.style.transform = `scaleY(${level.toFixed(3)})`;
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [active, connectionState, sampleAudioFrame]);

  return (
    <div className="relative h-[50px] w-[50px] shrink-0 flex items-center justify-center">
      {active && (
        <>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full bg-[#FF6845]/40 ss-voice-ripple"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full bg-[#FF6845]/25 ss-voice-ripple-delay"
          />
          <span
            ref={haloRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-full bg-[#FF6845]/35 transition-transform duration-75"
          />
        </>
      )}
      <button
        type="button"
        onClick={onClick}
        aria-label={ariaLabel}
        aria-pressed={active}
        className={`relative z-10 h-[50px] w-[50px] min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center shadow-sm ss-btn-motion ${
          active
            ? 'bg-tealBrand border-2 border-[#FF6845] text-white'
            : 'bg-[#FF6845] hover:bg-[#F25734] text-[#202C2B]'
        }`}
      >
        {active ? (
          <span aria-hidden="true" className="flex items-center justify-center gap-[3px] h-5">
            {Array.from({ length: LIVE_BAR_COUNT }).map((_, i) => (
              <span
                key={i}
                ref={(el) => {
                  barRefs.current[i] = el;
                }}
                className={`w-[3px] h-5 rounded-full origin-center ${
                  i === 2 ? 'bg-[#FF6845]' : 'bg-white'
                }`}
                style={{ transform: 'scaleY(0.35)' }}
              />
            ))}
          </span>
        ) : (
          <Mic size={21} aria-hidden="true" />
        )}
      </button>
    </div>
  );
}

export default function ChatComposer({ live, onFallbackTextSubmit, t, mobile = false }) {
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [showPhotoOptions, setShowPhotoOptions] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const upload = useRef(null);
  const dialog = useRef(null);
  const video = useRef(null);
  const cameraStream = useRef(null);
  const locked = useRef(false);
  const request = useRef(null);
  const generation = useRef(0);
  const closeCamera = () => {
    cameraStream.current?.getTracks().forEach((track) => track.stop());
    cameraStream.current = null;
    setCameraOpen(false);
  };
  useEffect(() => () => {
    generation.current++;
    cameraStream.current?.getTracks().forEach((track) => track.stop());
  }, []);
  useEffect(() => {
    if (!cameraOpen) return;
    dialog.current.showModal();
    video.current.srcObject = cameraStream.current;
    video.current.play().catch(() => { closeCamera(); setError(t.voice.cameraUnavailable); });
  }, [cameraOpen]);

  const openCamera = async () => {
    setShowPhotoOptions(false);
    if (!navigator.mediaDevices?.getUserMedia) { setError(t.voice.cameraUnavailable); return; }
    locked.current = true;
    setBusy(true);
    setError('');
    const ticket = generation.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
      if (ticket !== generation.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      cameraStream.current = stream;
      setCameraOpen(true);
    } catch {
      if (ticket === generation.current) setError(t.voice.cameraUnavailable);
    } finally {
      if (ticket === generation.current) { locked.current = false; setBusy(false); }
    }
  };

  const capturePhoto = async () => {
    if (!video.current?.videoWidth || locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const prepared = await preparePhoto(video.current);
      setPhoto(prepared);
      request.current = null;
    } catch { setError(t.voice.invalidPhoto); }
    finally { closeCamera(); locked.current = false; setBusy(false); }
  };

  const selectPhoto = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    setShowPhotoOptions(false);
    if (!file || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError('');
    const ticket = generation.current;
    try {
      const prepared = await preparePhoto(file);
      if (ticket === generation.current) { setPhoto(prepared); request.current = null; }
    } catch {
      if (ticket === generation.current) setError(t.voice.invalidPhoto);
    } finally {
      if (ticket === generation.current) { locked.current = false; setBusy(false); }
    }
  };

  const submit = async (event) => {
    event.preventDefault();
    const caption = text.trim();
    if (locked.current || (!photo && !caption)) return;
    locked.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (photo) {
        if (!request.current || request.current.text !== caption) request.current = { id: crypto.randomUUID(), text: caption };
        await live.sendPhotoCommand(photo, caption, request.current.id);
      } else if (!(await live.sendTextCommand(caption))) {
        await onFallbackTextSubmit(caption);
        setNotice(t.voice.sendTextFallbackNotice);
      }
      setPhoto(null);
      setText('');
      request.current = null;
    } catch (err) {
      if (err.message === 'PHOTO_STOPPED') setNotice(t.voice.photoStages.stopped);
      else if (err.message === 'PHOTO_REPLY_PENDING') setError(t.voice.photoReplyPending);
      else setError(photo ? t.voice.photoSendFailed : t.voice.messageSendFailed);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };

  return <form onSubmit={submit} aria-label={t.voice.messageComposer}
    className={mobile ? 'shrink-0 pt-2 pb-1 space-y-2' : 'pt-3 mt-2 border-t border-stoneBorder space-y-2 shrink-0'}>
    {cameraOpen && <dialog ref={dialog} onCancel={closeCamera} onClose={closeCamera}
      aria-label={t.voice.takePhoto} className="w-[min(90vw,640px)] rounded-2xl bg-surface p-4 backdrop:bg-black/60">
      <video ref={video} autoPlay playsInline muted className="w-full max-h-[65vh] rounded-xl bg-black" />
      <div className="flex justify-end gap-2 mt-3">
        <button type="button" onClick={closeCamera} aria-label={t.voice.closeCamera} className="min-h-[44px] px-4 border border-stoneBorder rounded-lg text-ink"><X size={20} /></button>
        <button type="button" onClick={capturePhoto} className="min-h-[44px] px-4 bg-tealBrand text-white rounded-lg">{t.voice.takePhoto}</button>
      </div>
    </dialog>}
    {mobile && <p className="px-2 text-[11px] text-inkSecondary">{t.voice.mobileHint}</p>}
    {photo && !busy && <div className="flex items-center gap-3 bg-surfaceMuted border border-stoneBorder rounded-xl p-2">
      <img src={photo.dataUrl} alt={t.voice.photoPreview} className="h-20 w-20 rounded-lg object-contain bg-white" />
      <span className="flex-1 text-sm text-inkSecondary">{t.voice.photoReady}</span>
      <button type="button" disabled={busy} aria-label={t.voice.removePhoto} onClick={() => { setPhoto(null); request.current = null; }}
        className="min-h-[44px] min-w-[44px] rounded-lg flex items-center justify-center text-ink disabled:opacity-40"><X size={18} aria-hidden="true" /></button>
    </div>}
    {error && <p role="alert" className="text-sm text-[var(--status-danger)] px-2">{error}</p>}
    {notice && <p role="status" className="text-xs text-inkSecondary px-2">{notice}</p>}
    <div className="relative">
      {showPhotoOptions && <div className="absolute bottom-full left-0 mb-2 z-20 bg-surface border border-stoneBorder rounded-xl shadow-lg p-1 min-w-[200px]">
        <button type="button" onClick={openCamera} className="w-full min-h-[44px] px-3 flex items-center gap-2 text-sm text-ink rounded-lg hover:bg-surfaceMuted"><Camera size={18} aria-hidden="true" />{t.voice.takePhoto}</button>
        <button type="button" onClick={() => upload.current.click()} className="w-full min-h-[44px] px-3 flex items-center gap-2 text-sm text-ink rounded-lg hover:bg-surfaceMuted"><ImagePlus size={18} aria-hidden="true" />{t.voice.uploadPhoto}</button>
      </div>}
      <div className={mobile ? 'flex items-center gap-2' : ''}>
        <div
          className={`flex items-center gap-1.5 border border-stoneBorder-strong ${
            mobile ? 'flex-1 min-w-0 bg-surface rounded-[28px] p-1 shadow-sm' : 'bg-surfaceMuted rounded-xl p-1.5'
          }`}
        >
          <input ref={upload} type="file" accept="image/*" onChange={selectPhoto} disabled={busy} aria-label={t.voice.uploadPhoto} className="hidden" />
          <button type="button" disabled={busy} aria-label={t.voice.addPhoto} aria-expanded={showPhotoOptions}
            onClick={() => setShowPhotoOptions((open) => !open)}
            className={`min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
              mobile
                ? 'h-11 w-11 bg-surfaceMuted hover:bg-surfaceHover border border-stoneBorder text-ink'
                : 'bg-coralAccent hover:bg-[var(--brand-accent-hover)] text-ink'
            }`}>
            <Camera size={20} aria-hidden="true" />
          </button>
          <input type="text" value={text} onChange={(event) => setText(event.target.value)} aria-label={t.voice.typeLabel}
            placeholder={photo ? t.voice.photoCaption : t.voice.typePlaceholder} maxLength={1000} disabled={busy}
            className="flex-1 min-w-0 w-0 min-h-[44px] bg-transparent px-2 text-base text-ink focus:outline-none disabled:opacity-60" />
          <button type="submit" disabled={busy || (!photo && !text.trim())} aria-label={busy ? t.voice.sendingMessage : t.voice.sendText}
            className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-40 ${
              mobile
                ? 'h-11 w-11 rounded-full text-tealBrand hover:bg-surfaceMuted disabled:text-inkSecondary/50 disabled:hover:bg-transparent'
                : 'px-3 bg-tealBrand hover:bg-tealBrand-hover text-white rounded-lg'
            }`}>
            {busy ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <Send size={19} aria-hidden="true" />}
            <span className={mobile ? 'sr-only' : 'hidden xl:inline'}>{t.voice.sendText}</span>
          </button>
        </div>
        {mobile && (
          <MobileLiveButton
            active={live.micActive}
            connectionState={live.connectionState}
            sampleAudioFrame={live.sampleAudioFrame}
            onClick={() => (live.micActive ? live.stopMicrophone() : live.startMicrophone())}
            ariaLabel={live.micActive ? t.voice.stopMic : t.voice.startMic}
          />
        )}
      </div>
    </div>
  </form>;
}
