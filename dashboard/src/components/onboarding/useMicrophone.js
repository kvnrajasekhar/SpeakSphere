import { useCallback, useEffect, useRef, useState } from 'react';

export default function useMicrophone(enabled) {
  const [status, setStatus] = useState('IDLE');
  const [devices, setDevices] = useState([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [muted, setMuted] = useState(false);
  const bars = useRef([]);
  const capture = useRef(null);
  const generation = useRef(0);
  const stop = useCallback(() => {
    generation.current++;
    setStatus('IDLE');
    setMuted(false);
    const current = capture.current;
    if (current) {
      cancelAnimationFrame(current.frame);
      current.stream.getTracks().forEach((track) => track.stop());
      current.context.close().catch(() => {});
      capture.current = null;
    }
    bars.current.forEach((bar) => bar?.style.setProperty('--level', '0.08'));
  }, []);

  const start = useCallback(async (deviceId = '') => {
    stop();
    const ticket = generation.current;
    setStatus('PROMPTING');
    let stream;
    let context;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: true, noiseSuppression: true,
      } });
      if (ticket !== generation.current) { stream.getTracks().forEach((t) => t.stop()); return; }
      context = new (window.AudioContext || window.webkitAudioContext)();
      await context.resume();
      if (ticket !== generation.current) { stream.getTracks().forEach((t) => t.stop()); await context.close(); return; }
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const current = { stream, context, frame: 0 };
      capture.current = current;
      setStatus('ACTIVE');
      setMuted(false);
      setSelectedDeviceId(stream.getAudioTracks()[0].getSettings().deviceId || deviceId);
      navigator.mediaDevices.enumerateDevices().then((list) => {
        if (ticket === generation.current) setDevices(list.filter((d) => d.kind === 'audioinput'));
      }).catch(() => {});
      let smoothed = 0;
      const tick = () => {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
        smoothed = smoothed * 0.72 + Math.min(1, rms * 9) * 0.28;
        bars.current.forEach((bar, i) => {
          const height = Math.max(0.08, Math.min(1, smoothed * (1.35 - Math.abs(5.5 - i) * 0.1)));
          bar?.style.setProperty('--level', String(height));
          bar?.classList.toggle('is-loud', smoothed > 0.48 && i > 7);
        });
        current.frame = requestAnimationFrame(tick);
      };
      tick();
    } catch (error) {
      stream?.getTracks().forEach((t) => t.stop());
      context?.close().catch(() => {});
      if (ticket === generation.current) setStatus(error.name === 'NotAllowedError' ? 'DENIED' : 'UNAVAILABLE');
    }
  }, [stop]);

  useEffect(() => { if (!enabled) stop(); return stop; }, [enabled, stop]);
  const toggleMute = () => {
    const next = !muted;
    capture.current?.stream.getAudioTracks().forEach((t) => { t.enabled = !next; });
    setMuted(next);
  };
  return { status, devices, selectedDeviceId, muted, bars, start, stop, toggleMute };
}
