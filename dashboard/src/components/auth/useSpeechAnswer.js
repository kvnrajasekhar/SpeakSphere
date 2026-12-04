import { useCallback, useEffect, useRef, useState } from 'react';

export default function useSpeechAnswer({ locale, onTranscript }) {
  const SpeechRec = typeof window !== 'undefined'
    ? window.SpeechRecognition || window.webkitSpeechRecognition
    : null;
  const supported = Boolean(SpeechRec);

  const [listening, setListening] = useState(false);
  const [feedbackKey, setFeedbackKey] = useState('');
  const recognitionRef = useRef(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  const stopListening = useCallback(() => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.onresult = null;
        recognitionRef.current.onerror = null;
        recognitionRef.current.onend = null;
        recognitionRef.current.stop();
      } catch {
        // Ignore stop errors
      }
      recognitionRef.current = null;
    }
    setListening(false);
  }, []);

  const resetFeedback = useCallback(() => {
    setFeedbackKey('');
  }, []);

  const startListening = useCallback(() => {
    if (!SpeechRec) {
      setFeedbackKey('speechUnsupported');
      return;
    }
    // Cancel any active spoken prompt before capturing user speech
    try {
      window.speechSynthesis?.cancel();
    } catch {
      // Ignore synthesis cancel errors
    }

    stopListening();
    setFeedbackKey('');

    const recognition = new SpeechRec();
    recognition.lang = locale || 'en-IN';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    let gotResult = false;

    recognition.onstart = () => {
      setListening(true);
    };

    recognition.onresult = (event) => {
      let transcript = '';
      let isFinal = false;
      for (let i = 0; i < event.results.length; i += 1) {
        transcript += event.results[i][0]?.transcript || '';
        if (event.results[i].isFinal) isFinal = true;
      }
      const cleaned = transcript.trim();
      if (cleaned) {
        gotResult = true;
        onTranscriptRef.current?.(cleaned, isFinal);
        if (isFinal) {
          setFeedbackKey('speechCaptured');
        }
      }
    };

    recognition.onerror = (event) => {
      const code = event?.error || '';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        setFeedbackKey('micDenied');
      } else if (code === 'no-speech' || code === 'audio-capture') {
        setFeedbackKey('speechNoResult');
      } else if (code !== 'aborted') {
        setFeedbackKey('speechNoResult');
      }
      setListening(false);
      recognitionRef.current = null;
    };

    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
      if (!gotResult) {
        setFeedbackKey((curr) => curr || 'speechNoResult');
      }
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setFeedbackKey('speechUnsupported');
    }
  }, [SpeechRec, locale, stopListening]);

  useEffect(() => {
    return () => stopListening();
  }, [stopListening, locale]);

  return {
    supported,
    listening,
    feedbackKey,
    startListening,
    stopListening,
    resetFeedback,
  };
}
