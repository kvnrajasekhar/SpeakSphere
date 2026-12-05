import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '../../api/client';
import { parsePcmSampleRate, pcm16ToFloat32 } from '../../features/voice/audioUtils';

function decodeBase64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export default function useSpokenPrompt(text, locale, muted) {
  const [unavailable, setUnavailable] = useState(false);
  const audioCtxRef = useRef(null);
  const activeSourceRef = useRef(null);
  const activeAudioElRef = useRef(null);
  const reqIdRef = useRef(0);

  const stopHostedAudio = useCallback(() => {
    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.stop();
        activeSourceRef.current.disconnect();
      } catch {
        // Ignore already-stopped source
      }
      activeSourceRef.current = null;
    }
    if (activeAudioElRef.current) {
      try {
        activeAudioElRef.current.pause();
      } catch {
        // Ignore
      }
      activeAudioElRef.current = null;
    }
  }, []);

  const speakBrowserFallback = useCallback((message, language) => {
    const synth = window.speechSynthesis;
    if (!synth || !window.SpeechSynthesisUtterance) {
      setUnavailable(true);
      return;
    }
    synth.cancel();
    const voice = synth.getVoices().find((v) => v.lang.split('-')[0] === language.split('-')[0]);
    if (!voice) {
      setUnavailable(true);
      return;
    }
    const utterance = new window.SpeechSynthesisUtterance(message);
    utterance.lang = language;
    utterance.voice = voice;
    utterance.onstart = () => setUnavailable(false);
    utterance.onerror = (event) => {
      if (!['interrupted', 'canceled'].includes(event.error)) setUnavailable(true);
    };
    setUnavailable(false);
    try {
      synth.speak(utterance);
    } catch {
      setUnavailable(true);
    }
  }, []);

  const speak = useCallback(async (message = text, language = locale) => {
    reqIdRef.current += 1;
    const myReqId = reqIdRef.current;
    stopHostedAudio();
    window.speechSynthesis?.cancel();

    if (muted || !message) return;

    const langCode = String(language || 'en').split('-')[0].toLowerCase();
    try {
      const { data } = await apiClient.post('/api/v1/speech/onboarding', {
        text: String(message).slice(0, 500),
        language: ['en', 'te', 'hi', 'ta'].includes(langCode) ? langCode : 'en',
      });
      if (myReqId !== reqIdRef.current) return;

      const mime = data?.mime_type || 'audio/pcm;rate=24000';
      const b64 = data?.audio_base64;
      if (!b64) throw new Error('Empty hosted audio');

      if (mime.toLowerCase().includes('pcm')) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) throw new Error('No AudioContext');
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioCtx();
        }
        if (audioCtxRef.current.state === 'suspended') {
          await audioCtxRef.current.resume();
        }
        const bytes = decodeBase64ToBytes(b64);
        const float32 = pcm16ToFloat32(bytes.buffer);
        const rate = parsePcmSampleRate(mime, 24000);
        const buffer = audioCtxRef.current.createBuffer(1, float32.length, rate);
        buffer.copyToChannel(float32, 0);
        const src = audioCtxRef.current.createBufferSource();
        src.buffer = buffer;
        src.connect(audioCtxRef.current.destination);
        activeSourceRef.current = src;
        src.start();
        setUnavailable(false);
        return;
      }

      const audioEl = new Audio(`data:${mime};base64,${b64}`);
      activeAudioElRef.current = audioEl;
      await audioEl.play();
      setUnavailable(false);
      return;
    } catch {
      if (myReqId !== reqIdRef.current) return;
      speakBrowserFallback(message, language);
    }
  }, [text, locale, muted, speakBrowserFallback, stopHostedAudio]);

  useEffect(() => {
    speak();
    const synth = window.speechSynthesis;
    const voicesChanged = () => {
      // Browser voices may load after mount; retry the same prompt once they are available.
      speak();
    };
    synth?.addEventListener('voiceschanged', voicesChanged);
    return () => {
      reqIdRef.current += 1;
      stopHostedAudio();
      synth?.removeEventListener('voiceschanged', voicesChanged);
      synth?.cancel();
    };
  }, [speak, stopHostedAudio]);

  return { speak, unavailable };
}
