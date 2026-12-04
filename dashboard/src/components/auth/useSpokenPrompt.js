import { useCallback, useEffect, useState } from 'react';

export default function useSpokenPrompt(text, locale, muted) {
  const [unavailable, setUnavailable] = useState(false);
  const speak = useCallback((message = text, language = locale) => {
    const synth = window.speechSynthesis;
    if (!synth || !window.SpeechSynthesisUtterance) { setUnavailable(true); return; }
    synth.cancel();
    if (muted) return;
    const voice = synth.getVoices().find((v) => v.lang.split('-')[0] === language.split('-')[0]);
    // shortcut: browser voices vary by device; add hosted TTS when guaranteed language audio is required.
    if (!voice) { setUnavailable(true); return; }
    const utterance = new window.SpeechSynthesisUtterance(message);
    utterance.lang = language;
    utterance.voice = voice;
    utterance.onstart = () => setUnavailable(false);
    utterance.onerror = (event) => {
      if (!['interrupted', 'canceled'].includes(event.error)) setUnavailable(true);
    };
    setUnavailable(false);
    try { synth.speak(utterance); } catch { setUnavailable(true); }
  }, [text, locale, muted]);

  useEffect(() => {
    speak();
    const synth = window.speechSynthesis;
    const voicesChanged = () => speak();
    synth?.addEventListener('voiceschanged', voicesChanged);
    return () => {
      synth?.removeEventListener('voiceschanged', voicesChanged);
      synth?.cancel();
    };
  }, [speak]);
  return { speak, unavailable };
}
