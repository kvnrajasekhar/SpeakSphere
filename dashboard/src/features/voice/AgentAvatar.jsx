import React, { useEffect, useRef } from 'react';

const WAVE_BAR_COUNT = 21;

export default function AgentAvatar({
  connectionState = 'idle',
  sampleAudioFrame,
  speakerMuted = false,
}) {
  const outerRingRef = useRef(null);
  const accentRingRef = useRef(null);
  const mouthRef = useRef(null);
  const innerMouthRef = useRef(null);
  const barRefs = useRef([]);

  const isActive = connectionState === 'speaking' || connectionState === 'listening' || connectionState === 'processing';

  useEffect(() => {
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    const bands = new Float32Array(WAVE_BAR_COUNT);
    let rafId = 0;
    let phase = 0;

    const tick = () => {
      phase += 0.14;
      const sample = sampleAudioFrame ? sampleAudioFrame(bands) : { overall: 0, isSpeaking: false, isListening: false };
      const speaking = (sample.isSpeaking || connectionState === 'speaking') && !speakerMuted;
      const listening = sample.isListening || connectionState === 'listening';

      // Combine real AnalyserNode energy with gentle fallback cadence if audio buffer is quiet
      let energy = sample.overall;
      if (speaking && energy < 0.04) {
        energy = 0.22 + 0.16 * Math.abs(Math.sin(phase * 1.9)) + 0.08 * Math.sin(phase * 3.1);
      } else if (listening && energy < 0.03) {
        energy = 0.08 + 0.04 * Math.abs(Math.sin(phase * 1.2));
      }

      if (!prefersReduced) {
        if (outerRingRef.current) {
          const scale = 1 + energy * 0.09;
          outerRingRef.current.style.transform = `scale(${scale.toFixed(3)})`;
        }
        if (accentRingRef.current) {
          const scale = 1 + energy * 0.14;
          accentRingRef.current.style.transform = `scale(${scale.toFixed(3)})`;
          accentRingRef.current.style.opacity = speaking ? '0.92' : listening ? '0.6' : '0.18';
        }
        if (mouthRef.current && innerMouthRef.current) {
          // Lip-sync aperture driven by low/mid vocal energy
          const openY = speaking ? 2.5 + energy * 14 : listening ? 2.5 + energy * 4 : 2.2;
          const openX = speaking ? 11 + (bands[3] || energy) * 6 : 10;
          mouthRef.current.setAttribute('ry', openY.toFixed(2));
          mouthRef.current.setAttribute('rx', openX.toFixed(2));
          innerMouthRef.current.setAttribute('ry', Math.max(0.8, openY * 0.52).toFixed(2));
          innerMouthRef.current.setAttribute('rx', Math.max(4, openX * 0.65).toFixed(2));
        }

        for (let i = 0; i < WAVE_BAR_COUNT; i += 1) {
          const bar = barRefs.current[i];
          if (!bar) continue;
          const centerWeight = 1 - Math.abs(i - (WAVE_BAR_COUNT - 1) / 2) / ((WAVE_BAR_COUNT + 1) / 2);
          const bandVal = bands[i] || 0;
          const synthetic = speaking
            ? (0.25 + 0.55 * Math.abs(Math.sin(phase * 1.8 + i * 0.55))) * energy
            : listening
            ? (0.18 + 0.35 * Math.abs(Math.sin(phase + i * 0.45))) * Math.max(0.15, energy)
            : 0.08;
          const level = Math.max(0.12, Math.min(1, (bandVal * 1.4 + synthetic) * (0.45 + 0.65 * centerWeight)));
          bar.style.transform = `scaleY(${level.toFixed(3)})`;
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [connectionState, sampleAudioFrame, speakerMuted]);

  return (
    <div className="flex flex-col items-center space-y-2 w-full">
      {/* Architectural Lip-Sync Avatar */}
      <div className="relative w-24 h-24 sm:w-28 sm:h-28 flex items-center justify-center">
        <div
          ref={accentRingRef}
          aria-hidden="true"
          className="absolute inset-0.5 rounded-full border-2 border-[#FF6845] opacity-20"
        />
        <div
          ref={outerRingRef}
          aria-hidden="true"
          className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-tealBrand border-4 border-tealBrand-tint flex items-center justify-center shadow-sm"
        >
          <svg
            viewBox="0 0 120 120"
            className="w-16 h-16 sm:w-20 sm:h-20"
            role="img"
            aria-label="SpeakSphere voice avatar"
          >
            {/* Face disc */}
            <circle cx="60" cy="60" r="46" fill="#F3EEE8" />
            {/* Subtle brow / arc */}
            <path
              d="M36 44 Q44 39 51 44"
              stroke="#17645F"
              strokeWidth="2.8"
              strokeLinecap="round"
              fill="none"
            />
            <path
              d="M69 44 Q76 39 84 44"
              stroke="#17645F"
              strokeWidth="2.8"
              strokeLinecap="round"
              fill="none"
            />
            {/* Calm eyes */}
            <circle cx="44" cy="51" r="3.4" fill="#202C2B" />
            <circle cx="76" cy="51" r="3.4" fill="#202C2B" />
            {/* Coral acoustic dot indicator */}
            <circle
              cx="88"
              cy="28"
              r="5"
              fill={isActive ? '#FF6845' : '#BFB4A6'}
            />
            {/* Lip-syncing mouth */}
            <ellipse
              ref={mouthRef}
              cx="60"
              cy="75"
              rx="10"
              ry="2.2"
              fill="#17645F"
            />
            <ellipse
              ref={innerMouthRef}
              cx="60"
              cy="75.5"
              rx="6.5"
              ry="1"
              fill="#FF6845"
            />
          </svg>
        </div>
      </div>

      {/* Real-Time Audio Waveform Strip */}
      <div
        aria-hidden="true"
        className="w-full max-w-[200px] h-5 flex items-center justify-center gap-1 px-2"
      >
        {Array.from({ length: WAVE_BAR_COUNT }).map((_, i) => {
          const isCoralBar = i % 5 === 2 && isActive;
          return (
            <span
              key={i}
              ref={(el) => {
                barRefs.current[i] = el;
              }}
              className={`w-1.5 h-5 rounded-full origin-center ${
                isCoralBar ? 'bg-[#FF6845]' : isActive ? 'bg-tealBrand' : 'bg-stoneBorder-strong'
              }`}
              style={{ transform: 'scaleY(0.18)' }}
            />
          );
        })}
      </div>
    </div>
  );
}
