import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Mic, MicOff, Volume2, VolumeX } from 'lucide-react';
import BrandMark from '../common/BrandMark';
import LoginView from './LoginView';
import { LAUNCH_LANGUAGES, copyFor, onboardingCopy, promptFor } from './onboardingCopy';
import useSpokenPrompt from './useSpokenPrompt';
import useSpeechAnswer from './useSpeechAnswer';

const steps = ['language', 'sign_in', 'name', 'business_name', 'phone_number'];

export default function OnboardingJourney({
  progress,
  session,
  onSave,
  onCancel,
  googleClientId,
  developmentLoginEnabled,
  onDemoLogin,
  onGoogleLogin,
  loginError,
}) {
  const [view, setView] = useState(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(false);
  const heading = useRef(null);

  const step = view || progress.step;
  const activeLanguage = progress.preferred_language || 'en';
  const copy = copyFor(activeLanguage);
  const { speak, unavailable } = useSpokenPrompt(promptFor(copy, step), copy.locale, muted);
  const index = Math.max(0, steps.indexOf(step));

  const {
    supported: speechInputSupported,
    listening,
    feedbackKey,
    startListening,
    stopListening,
    resetFeedback,
  } = useSpeechAnswer({
    locale: copy.locale,
    onTranscript: (spokenText) => {
      const normalized = step === 'phone_number'
        ? spokenText.replace(/[^\d+\s-]/g, '').trim() || spokenText
        : spokenText;
      setValue(normalized);
      setError('');
    },
  });

  useEffect(() => {
    document.documentElement.lang = activeLanguage;
    setValue(step === 'name' ? progress.name || session?.name || '' : progress[step] || '');
    setError('');
    stopListening();
    resetFeedback();
    heading.current?.focus();
  }, [
    step,
    activeLanguage,
    progress.name,
    progress.business_name,
    progress.phone_number,
    session?.name,
    stopListening,
    resetFeedback,
  ]);

  const save = async (answer) => {
    if (busy) return;
    stopListening();
    if (['name', 'business_name'].includes(step) && !answer.trim()) {
      setError(copy.invalid);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave(step, answer);
      setView(step === 'name' ? 'business_name' : step === 'business_name' ? 'phone_number' : null);
    } catch (err) {
      setError(err.status === 422 && step === 'phone_number' ? copy.phoneError : copy.saveError);
    } finally {
      setBusy(false);
    }
  };

  const hintText =
    step === 'language'
      ? copy.languageHint
      : step === 'sign_in'
      ? copy.signInHint
      : step === 'name'
      ? copy.nameHint
      : step === 'business_name'
      ? copy.businessHint
      : copy.phoneHint;

  const progressLabel = copy.stepOf
    .replace('{current}', String(index + 1))
    .replace('{total}', String(steps.length));

  return (
    <main className="min-h-screen bg-canvas text-ink flex flex-col" lang={activeLanguage}>
      <header className="border-b border-stoneBorder bg-surface">
        <div className="max-w-3xl mx-auto flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5">
          <span className="font-semibold text-base sm:text-lg tracking-tight flex items-center gap-2.5 text-ink">
            <BrandMark size={28} />
            <span>SpeakSphere</span>
          </span>
          <button
            type="button"
            onClick={() => setMuted(!muted)}
            className="min-h-[44px] px-3 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center gap-2"
            aria-label={muted ? copy.unmute : copy.mute}
            aria-pressed={muted}
          >
            {muted ? <VolumeX aria-hidden="true" className="w-4 h-4 text-inkSecondary" /> : <Volume2 aria-hidden="true" className="w-4 h-4 text-tealBrand" />}
            <span className="hidden sm:inline">{muted ? copy.unmute : copy.mute}</span>
          </button>
        </div>
      </header>

      <div key={step} className="flex-1 w-full max-w-[600px] mx-auto px-4 sm:px-6 py-8 sm:py-14 flex flex-col justify-center ss-page-transition">
        <div className="mb-6 space-y-2">
          <div className="flex items-center justify-between text-sm font-medium text-inkSecondary">
            <span>{copy.progress}</span>
            <span className="tabular-nums">{progressLabel}</span>
          </div>
          <div
            className="flex items-center gap-2"
            role="progressbar"
            aria-label={copy.progress}
            aria-valuemin={1}
            aria-valuemax={steps.length}
            aria-valuenow={index + 1}
          >
            {steps.map((item, i) => (
              <span
                key={item}
                aria-hidden="true"
                className={`h-1.5 flex-1 rounded-full ${i <= index ? 'bg-tealBrand' : 'bg-stoneBorder'}`}
              />
            ))}
          </div>
        </div>

        <h1
          ref={heading}
          tabIndex={-1}
          className="text-[26px] sm:text-[34px] font-semibold leading-snug tracking-tight text-ink outline-none break-words"
        >
          {copy[step]}
        </h1>
        <p className="text-base leading-relaxed text-inkSecondary mt-3 mb-7">
          {hintText}
        </p>

        <div aria-busy={busy}>
          {step === 'language' ? (
            <div className="grid grid-cols-1 gap-3">
              {LAUNCH_LANGUAGES.map((code) => {
                const language = onboardingCopy[code];
                const isSelected = progress.preferred_language === code;
                return (
                  <button
                    key={code}
                    type="button"
                    lang={code}
                    disabled={busy}
                    onClick={() => {
                      speak(language.greeting, language.locale);
                      save(code);
                    }}
                    className={`min-h-[56px] text-left rounded-xl border-2 px-5 py-4 text-xl font-medium bg-surface hover:bg-surfaceHover disabled:opacity-50 flex items-center justify-between gap-3 ${
                      isSelected
                        ? 'border-tealBrand text-ink'
                        : 'border-stoneBorder text-ink hover:border-tealBrand'
                    }`}
                  >
                    <span>{language.label}</span>
                    {isSelected ? (
                      <Check aria-hidden="true" className="w-5 h-5 text-tealBrand shrink-0" />
                    ) : (
                      <ArrowRight aria-hidden="true" className="w-5 h-5 text-tealBrand shrink-0" />
                    )}
                  </button>
                );
              })}
            </div>
          ) : step === 'sign_in' ? (
            <LoginView
              copy={copy}
              googleClientId={googleClientId}
              developmentLoginEnabled={developmentLoginEnabled}
              onDemoLogin={onDemoLogin}
              onGoogleLogin={onGoogleLogin}
              loginError={loginError}
            />
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                save(value);
              }}
              className="space-y-4"
            >
              <label htmlFor="onboarding-answer" className="sr-only">
                {copy[step]}
              </label>
              <input
                id="onboarding-answer"
                key={step}
                type={step === 'phone_number' ? 'tel' : 'text'}
                autoComplete={step === 'name' ? 'name' : step === 'business_name' ? 'organization' : 'tel'}
                inputMode={step === 'phone_number' ? 'tel' : 'text'}
                maxLength={step === 'name' ? 120 : step === 'business_name' ? 150 : 40}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                required={step !== 'phone_number'}
                disabled={busy}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? 'onboarding-error' : undefined}
                className="w-full bg-surface border-2 border-stoneBorder-strong rounded-xl px-4 py-3.5 text-lg sm:text-xl text-ink focus:border-tealBrand disabled:opacity-50"
              />

              {/* Speak answer or type equally discoverable */}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => (listening ? stopListening() : startListening())}
                  className={`min-h-[48px] px-4 py-2.5 rounded-xl border text-base font-medium inline-flex items-center gap-2 disabled:opacity-50 ${
                    listening
                      ? 'bg-tealBrand-tint border-tealBrand text-tealBrand'
                      : 'bg-surface border-stoneBorder-strong text-ink hover:bg-surfaceHover'
                  }`}
                >
                  {listening ? (
                    <>
                      <MicOff aria-hidden="true" className="w-5 h-5" />
                      <span>{copy.stopListening}</span>
                    </>
                  ) : (
                    <>
                      <Mic aria-hidden="true" className="w-5 h-5 text-tealBrand" />
                      <span>{copy.speakAnswer}</span>
                    </>
                  )}
                </button>
                {listening && (
                  <span role="status" className="text-sm font-medium text-tealBrand">
                    {copy.listeningStatus}
                  </span>
                )}
              </div>

              {!speechInputSupported && !feedbackKey && (
                <p className="text-sm text-inkSecondary">{copy.speechUnsupported}</p>
              )}
              {feedbackKey && copy[feedbackKey] && (
                <p role="status" className="text-sm text-inkSecondary">
                  {copy[feedbackKey]}
                </p>
              )}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="min-h-[48px] rounded-xl px-6 py-3 bg-tealBrand hover:bg-tealBrand-hover text-white text-base font-semibold inline-flex items-center justify-center gap-2.5 disabled:opacity-50"
                >
                  <span>{busy ? copy.saving : step === 'phone_number' ? copy.finish : copy.next}</span>
                  {step === 'phone_number' ? (
                    <Check aria-hidden="true" className="w-5 h-5" />
                  ) : (
                    <ArrowRight aria-hidden="true" className="w-5 h-5" />
                  )}
                </button>
                {step === 'phone_number' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => save('')}
                    className="min-h-[48px] rounded-xl px-5 py-3 border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-base font-medium disabled:opacity-50"
                  >
                    {copy.skip}
                  </button>
                )}
              </div>
            </form>
          )}
        </div>

        {error && (
          <p
            id="onboarding-error"
            role="alert"
            className="text-base text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-4 py-3 mt-4"
          >
            {error}
          </p>
        )}

        {loginError && step !== 'sign_in' && (
          <p
            role="alert"
            className="text-base text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-4 py-3 mt-4"
          >
            {copy.saveError}
          </p>
        )}

        <div className="mt-8 pt-4 border-t border-stoneBorder flex flex-wrap items-center gap-2 text-base">
          {step !== 'language' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError('');
                setView(step === 'phone_number' ? 'business_name' : step === 'business_name' ? 'name' : 'language');
              }}
              className="min-h-[44px] rounded-lg px-3.5 py-2 hover:bg-surfaceHover text-ink font-medium inline-flex items-center gap-2 disabled:opacity-50"
            >
              <ArrowLeft aria-hidden="true" className="w-4 h-4" />
              <span>{step === 'sign_in' || step === 'name' ? copy.changeLanguage : copy.back}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => speak()}
            className="min-h-[44px] rounded-lg px-3.5 py-2 hover:bg-surfaceHover text-ink font-medium inline-flex items-center gap-2"
          >
            <Volume2 aria-hidden="true" className="w-4 h-4 text-tealBrand" />
            <span>{copy.listen}</span>
          </button>
          {session && (
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="min-h-[44px] rounded-lg px-3.5 py-2 text-inkSecondary hover:text-ink hover:bg-surfaceHover ml-auto"
            >
              {copy.signOut}
            </button>
          )}
        </div>

        {unavailable && !muted && (
          <p role="status" className="mt-3 text-sm leading-relaxed text-inkSecondary">
            {copy.speechUnavailable}
          </p>
        )}
      </div>
    </main>
  );
}
