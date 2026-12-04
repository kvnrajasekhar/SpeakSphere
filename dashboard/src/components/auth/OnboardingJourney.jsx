import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Globe2, Store, Volume2, VolumeX } from 'lucide-react';
import LoginView from './LoginView';
import { copyFor, onboardingCopy, promptFor } from './onboardingCopy';
import useSpokenPrompt from './useSpokenPrompt';

const steps = ['language', 'sign_in', 'name', 'business_name', 'phone_number'];

export default function OnboardingJourney({ progress, session, onSave, onCancel, googleClientId,
  developmentLoginEnabled, onDemoLogin, onGoogleLogin, loginError }) {
  const [view, setView] = useState(null);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [muted, setMuted] = useState(false);
  const heading = useRef(null);
  const step = view || progress.step;
  const copy = copyFor(progress.preferred_language);
  const { speak, unavailable } = useSpokenPrompt(promptFor(copy, step), copy.locale, muted);
  const index = steps.indexOf(step);

  useEffect(() => {
    document.documentElement.lang = progress.preferred_language || 'en';
    setValue(step === 'name' ? progress.name || session?.name || '' : progress[step] || '');
    setError('');
    heading.current?.focus();
  }, [step, progress.preferred_language, progress.name, progress.business_name, progress.phone_number, session?.name]);

  const save = async (answer) => {
    if (busy) return;
    if (['name', 'business_name'].includes(step) && !answer.trim()) { setError(copy.invalid); return; }
    setBusy(true);
    setError('');
    try {
      await onSave(step, answer);
      setView(step === 'name' ? 'business_name' : step === 'business_name' ? 'phone_number' : null);
    } catch (err) {
      setError(err.status === 422 && step === 'phone_number' ? copy.phoneError : copy.saveError);
    } finally { setBusy(false); }
  };

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 flex flex-col" lang={progress.preferred_language || 'en'}>
      <header className="flex items-center justify-between gap-3 p-5 sm:px-10 border-b border-slate-800">
        <span className="font-semibold tracking-tight flex items-center gap-2"><Store aria-hidden="true" className="text-emerald-400 w-5 h-5" />SpeakSphere</span>
        <button type="button" onClick={() => setMuted(!muted)} className="rounded-lg p-3 hover:bg-slate-800 focus-visible:outline focus-visible:outline-emerald-400"
          aria-label={muted ? copy.unmute : copy.mute} aria-pressed={muted}>
          {muted ? <VolumeX aria-hidden="true" className="w-5 h-5" /> : <Volume2 aria-hidden="true" className="w-5 h-5" />}
        </button>
      </header>
      <div className="flex-1 w-full max-w-2xl mx-auto px-5 py-10 sm:py-16 flex flex-col justify-center">
        <div className="flex items-center gap-2 mb-8" role="progressbar" aria-label={copy.progress} aria-valuemin={1} aria-valuemax={5} aria-valuenow={index + 1}>
          {steps.map((item, i) => <span key={item} aria-hidden="true" className={`h-1 flex-1 rounded-full ${i <= index ? 'bg-emerald-400' : 'bg-slate-800'}`} />)}
        </div>
        <div className="mb-6 text-emerald-400" aria-hidden="true"><Globe2 className="w-8 h-8" /></div>
        <h1 ref={heading} tabIndex={-1} className="text-3xl sm:text-4xl font-semibold leading-relaxed tracking-tight outline-none break-words">{copy[step]}</h1>
        <p className="text-base leading-relaxed text-slate-400 mt-4 mb-8">{step === 'language' ? copy.languageHint : step === 'sign_in' ? copy.signInHint : step === 'name' ? copy.nameHint : step === 'business_name' ? copy.businessHint : copy.phoneHint}</p>
        <div aria-busy={busy}>
          {step === 'language' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {Object.entries(onboardingCopy).map(([code, language]) => (
                <button key={code} type="button" lang={code} disabled={busy} onClick={() => {
                  speak(language.greeting, language.locale);
                  save(code);
                }} className="text-left rounded-xl border border-slate-700 p-5 text-xl hover:border-emerald-400 hover:bg-slate-900 focus-visible:outline focus-visible:outline-emerald-400 disabled:opacity-50 flex items-center justify-between gap-3">
                  {language.label}<ArrowRight aria-hidden="true" className="w-5 h-5 text-emerald-400" />
                </button>
              ))}
            </div>
          ) : step === 'sign_in' ? (
            <LoginView copy={copy} googleClientId={googleClientId} developmentLoginEnabled={developmentLoginEnabled}
              onDemoLogin={onDemoLogin} onGoogleLogin={onGoogleLogin} loginError={loginError} />
          ) : (
            <form onSubmit={(event) => { event.preventDefault(); save(value); }} className="space-y-5">
              <label htmlFor="onboarding-answer" className="sr-only">{copy[step]}</label>
              <input id="onboarding-answer" key={step} type={step === 'phone_number' ? 'tel' : 'text'}
                autoComplete={step === 'name' ? 'name' : step === 'business_name' ? 'organization' : 'tel'}
                inputMode={step === 'phone_number' ? 'tel' : 'text'} maxLength={step === 'name' ? 120 : step === 'business_name' ? 150 : 40}
                value={value} onChange={(event) => setValue(event.target.value)} required={step !== 'phone_number'} disabled={busy}
                aria-invalid={Boolean(error)} aria-describedby={error ? 'onboarding-error' : undefined}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-4 py-4 text-xl focus:outline-none focus:border-emerald-400 disabled:opacity-50" />
              <div className="flex flex-col sm:flex-row gap-3">
                <button disabled={busy} className="rounded-xl px-6 py-4 bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-semibold flex items-center justify-center gap-3 disabled:opacity-50">
                  {busy ? copy.saving : step === 'phone_number' ? copy.finish : copy.next}
                  {step === 'phone_number' ? <Check aria-hidden="true" className="w-5 h-5" /> : <ArrowRight aria-hidden="true" className="w-5 h-5" />}
                </button>
                {step === 'phone_number' && <button type="button" disabled={busy} onClick={() => save('')} className="rounded-xl p-4 text-slate-300 hover:bg-slate-800 disabled:opacity-50">{copy.skip}</button>}
              </div>
            </form>
          )}
        </div>
        {error && <p id="onboarding-error" role="alert" className="text-rose-300 mt-4">{error}</p>}
        {loginError && step !== 'sign_in' && <p role="alert" className="text-rose-300 mt-4">{copy.saveError}</p>}
        <div className="mt-8 flex flex-wrap items-center gap-3 text-sm">
          {step !== 'language' && <button type="button" disabled={busy} onClick={() => {
            setError('');
            setView(step === 'phone_number' ? 'business_name' : step === 'business_name' ? 'name' : 'language');
          }} className="rounded-lg px-3 py-3 hover:bg-slate-800 flex items-center gap-2 disabled:opacity-50"><ArrowLeft aria-hidden="true" className="w-4 h-4" />{step === 'sign_in' || step === 'name' ? copy.changeLanguage : copy.back}</button>}
          <button type="button" onClick={() => speak()} className="rounded-lg px-3 py-3 hover:bg-slate-800 flex items-center gap-2"><Volume2 aria-hidden="true" className="w-4 h-4" />{copy.listen}</button>
          {session && <button type="button" disabled={busy} onClick={onCancel} className="rounded-lg px-3 py-3 text-slate-400 hover:text-white">{copy.signOut}</button>}
        </div>
        {unavailable && !muted && <p role="status" className="mt-3 text-sm leading-relaxed text-slate-400">{copy.speechUnavailable}</p>}
      </div>
    </main>
  );
}
