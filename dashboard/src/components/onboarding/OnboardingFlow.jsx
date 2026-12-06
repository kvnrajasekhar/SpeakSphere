import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, AudioLines, Check, ChevronRight, Mic, MicOff, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import BrandMark from '../common/BrandMark';
import LoginView from '../auth/LoginView';
import useSpeechAnswer from '../auth/useSpeechAnswer';
import { copyFor, SCRIPT_BY_LANGUAGE } from '../auth/onboardingCopy';
import { useI18n } from '../../i18n/I18nProvider';
import useMicrophone from './useMicrophone';
import { flowCopy, parsePracticeSale } from './flowCopy';
import { ConfettiBurst, LiveInvoicePreviewSVG, ReadyVisual, ShopkeeperCounterSVG } from './OnboardingVisuals';
import './onboarding.css';

const STEPS = ['LANGUAGE', 'MIC_CHECK', 'SHOP_SETUP', 'DEMO_SANDBOX', 'SHOP_READY'];

export default function OnboardingFlow({ progress, session, onSave, onPersistProfile, onComplete, googleClientId, developmentLoginEnabled, onDemoLogin, onGoogleLogin, loginError }) {
  const [mobile, setMobile] = useState(() => window.matchMedia('(max-width: 1023px)').matches);
  const [step, setStep] = useState(() => session ? 'SHOP_SETUP' : 'WELCOME_CAROUSEL');
  const [slide, setSlide] = useState(0);
  const [carouselHovered, setCarouselHovered] = useState(false);
  const { language, setLanguage } = useI18n();
  const [muted, setMuted] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ ownerName: progress.name || session?.name || '', businessName: progress.business_name || '', phoneOptional: progress.phone_number || '' });
  const [voiceField, setVoiceField] = useState('businessName');
  const [demoState, setDemoState] = useState('READY');
  const [transcript, setTranscript] = useState('');
  const [demoSale, setDemoSale] = useState(null);
  const [rewardReady, setRewardReady] = useState(false);
  const heading = useRef(null);
  const touch = useRef(null);
  const demoTimer = useRef(null);
  const copy = copyFor(language);
  const c = flowCopy[language] || flowCopy.en;
  const mic = useMicrophone(step === 'MIC_CHECK');
  const index = Math.max(0, STEPS.indexOf(step));

  const speech = useSpeechAnswer({ locale: copy.locale, onTranscript: (text, isFinal) => {
    if (step === 'SHOP_SETUP') setForm((prev) => ({ ...prev, [voiceField]: text }));
    if (step === 'DEMO_SANDBOX') {
      setTranscript(text);
      const sale = parsePracticeSale(text);
      setDemoSale(sale);
      if (isFinal && sale) setDemoState('DRAFT_READY');
    }
  } });

  useEffect(() => {
    const media = window.matchMedia('(max-width: 1023px)');
    const change = () => setMobile(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  useEffect(() => { setLanguage(progress.preferred_language in flowCopy ? progress.preferred_language : 'en'); }, []);
  useEffect(() => { document.documentElement.lang = language; }, [language]);
  useEffect(() => {
    if (step !== 'WELCOME_CAROUSEL' || carouselHovered) return;
    const timer = setInterval(() => {
      if (!document.hidden) setSlide((current) => (current + 1) % 3);
    }, 5000);
    return () => clearInterval(timer);
  }, [step, carouselHovered, slide]);
  useEffect(() => {
    speech.stopListening();
    window.speechSynthesis?.cancel();
    setError('');
    heading.current?.focus({ preventScroll: true });
    if (mobile && step === 'SHOP_READY') setStep('DEMO_SANDBOX');
  }, [step, mobile]);
  useEffect(() => () => { clearTimeout(demoTimer.current); window.speechSynthesis?.cancel(); }, []);
  useEffect(() => {
    if (demoState === 'APPROVED') {
      const timer = setTimeout(() => setRewardReady(true), 1200);
      return () => clearTimeout(timer);
    }
  }, [demoState]);
  useEffect(() => {
    if (demoState === 'DRAFT_READY') { clearTimeout(demoTimer.current); speech.stopListening(); }
  }, [demoState]);

  const speak = (code = language) => {
    if (muted) return;
    speech.stopListening();
    window.speechSynthesis?.cancel();
    if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) { setVoiceMessage(copy.speechUnavailable); return; }
    const utterance = new SpeechSynthesisUtterance(flowCopy[code].greeting);
    utterance.lang = copyFor(code).locale;
    utterance.rate = 0.95;
    utterance.onerror = () => setVoiceMessage(copyFor(code).speechUnavailable);
    setVoiceMessage('');
    window.speechSynthesis.speak(utterance);
  };
  const selectLanguage = (code) => {
    setLanguage(code);
    speak(code);
    onSave?.('language', code).catch(() => {});
  };
  const continueLanguage = async () => {
    setBusy(true); setError('');
    try {
      await onSave('language', language);
      setStep('MIC_CHECK');
    } catch (err) { setError(err.message || copy.saveError); }
    finally { setBusy(false); }
  };
  const googleLogin = async (credential) => {
    if (busy) return;
    setBusy(true);
    try {
      const signedIn = await onGoogleLogin(credential);
      if (signedIn?.needs_onboarding) {
        setForm((prev) => ({ ...prev, ownerName: prev.ownerName || signedIn.name || '' }));
        setStep('SHOP_SETUP');
      }
    } catch (err) { setError(err.message || copy.saveError); }
    finally { setBusy(false); }
  };
  const saveProfile = async (event) => {
    event.preventDefault();
    if (busy) return;
    speech.stopListening();
    setBusy(true); setError('');
    try {
      await onPersistProfile({ name: form.ownerName.trim(), business_name: form.businessName.trim(), phone_number: form.phoneOptional.trim() || null, preferred_language: language, script_preference: SCRIPT_BY_LANGUAGE[language] });
      setStep('DEMO_SANDBOX');
    } catch (err) { setError(err.message || copy.saveError); }
    finally { setBusy(false); }
  };
  const startDemo = () => {
    setTranscript(''); setDemoSale(null); setError(''); setDemoState('LISTENING'); speech.startListening();
    clearTimeout(demoTimer.current);
    demoTimer.current = setTimeout(() => { speech.stopListening(); setDemoState((state) => state === 'LISTENING' ? 'READY' : state); }, 15000);
  };
  const sample = () => {
    clearTimeout(demoTimer.current); speech.stopListening(); setTranscript(c.sample); setDemoSale(parsePracticeSale(c.sample)); setError(''); setDemoState('DRAFT_READY');
  };
  const createDraft = () => {
    const sale = parsePracticeSale(transcript);
    if (!sale) { setError(language === 'te' ? 'వస్తువు, సంఖ్య, మొత్తం, నగదు లేదా UPI స్పష్టంగా చెప్పండి.' : language === 'hi' ? 'वस्तु, मात्रा, कुल रकम और नकद या UPI बताएँ।' : 'Include one item, its quantity, total amount, and cash, UPI, or udhaar. Example: Sold 3 notebooks for ₹150 UPI.'); return; }
    speech.stopListening(); clearTimeout(demoTimer.current); setDemoSale(sale); setError(''); setDemoState('DRAFT_READY');
  };
  const finish = () => { speech.stopListening(); mic.stop(); onComplete(); };
  const back = () => {
    if (step === 'LANGUAGE') setStep('WELCOME_CAROUSEL');
    else setStep(STEPS[Math.max(0, index - 1)]);
  };
  const voiceControls = <div className="ob-voice-controls">
    <button type="button" onClick={() => { window.speechSynthesis?.cancel(); setMuted(!muted); }} aria-pressed={muted}>{muted ? <VolumeX size={17}/> : <Volume2 size={17}/>} {muted ? copy.unmute : copy.mute}</button>
    <button type="button" onClick={() => speak()} disabled={muted}><RotateCcw size={15}/>{copy.listen}</button>
  </div>;
  const backButton = <button className="ob-back" type="button" onClick={back} disabled={busy}><ArrowLeft size={18}/><span>{c.back}</span></button>;
  const title = step === 'LANGUAGE' ? copy.language : step === 'MIC_CHECK' ? c.micTitle : step === 'SHOP_SETUP' ? (session ? c.setup : c.signInSetupTitle) : step === 'SHOP_READY' ? c.ready : c.demoTitle;
  const description = step === 'LANGUAGE' ? 'Tap a language to hear a greeting.' : step === 'MIC_CHECK' ? c.micHint : step === 'SHOP_SETUP' ? (session ? c.setupHint : c.signInSetupHint) : step === 'SHOP_READY' ? `${form.businessName} ${c.readyHint}` : c.demoHint;
  const titleBlock = <div className="ob-title"><h1 ref={heading} tabIndex={-1}>{title}</h1><p>{step === 'LANGUAGE' && language !== 'en' ? copy.languageHint : description}</p></div>;

  if (step === 'WELCOME_CAROUSEL') return <main className="ob-root ob-welcome" aria-label="Welcome to SpeakSphere">
    <div className="ob-welcome-art" aria-hidden="true"><ShopkeeperCounterSVG/></div>
    <header className="ob-welcome-brand"><BrandMark size={34}/><span>SpeakSphere</span><span className="ob-welcome-tagline">Your voice. Your shop. In sync.</span></header>
    <div className="ob-desktop-intro"><h1>Less typing.<br/>More shopkeeping.</h1><p>A sale, a stock update, a payment.<br/>Just say it. SpeakSphere keeps up.</p></div>
    <div className="ob-slides" onMouseEnter={() => setCarouselHovered(true)} onMouseLeave={() => setCarouselHovered(false)} onTouchStart={(e) => { touch.current = e.touches[0].clientX; }} onTouchEnd={(e) => {
      if (touch.current === null) return;
      const delta = touch.current - e.changedTouches[0].clientX;
      if (Math.abs(delta) > 45) setSlide((prev) => Math.max(0, Math.min(2, prev + (delta > 0 ? 1 : -1))));
      touch.current = null;
    }}>
      <div className="ob-slide-track" style={{ transform: `translateX(-${slide * 100}%)` }}>
        <section aria-hidden={slide !== 0}><div className="ob-floating-voice"><AudioLines size={32}/><span>Sold 2 cotton shirts for ₹500</span></div><h1>Voice billing<br/><span className="ob-speed">4× faster</span><br/>than typing</h1></section>
        <section aria-hidden={slide !== 1}><div className="ob-language-cloud"><span>తెలుగు</span><span>हिन्दी</span><span>English</span></div><h1>Speak in<br/>your language.</h1><p>తెలుగు, हिन्दी, or English</p></section>
        <section aria-hidden={slide !== 2}><div className="ob-feature-pills">{['Cotton Shirt −2', '₹500 UPI', '₹200 Cash', '₹300 Udhaar'].map((label) => <span key={label}><Check size={17}/>{label}</span>)}</div><h1>Sales spoken.<br/>Stock sorted.</h1><p>Auto-tracks Stock, UPI, Cash &amp; Udhaar</p></section>
      </div>
    </div>
    <footer className="ob-welcome-footer"><div className="ob-pagination">{[0, 1, 2].map((i) => <button key={i} aria-label={`Welcome slide ${i + 1}`} aria-current={slide === i ? 'step' : undefined} onClick={() => setSlide(i)}><span/></button>)}</div><button className="ob-primary" onClick={() => setStep('LANGUAGE')}>{c.getStarted}<ChevronRight size={18}/></button></footer>
  </main>;

  const centered = step === 'MIC_CHECK' || step === 'DEMO_SANDBOX';
  return <main className={`ob-root ${centered ? 'ob-centered' : 'ob-split'}`} lang={language} data-step={step}>
    <header className="ob-header"><div className="ob-brand"><BrandMark size={31}/><span>SpeakSphere</span></div><nav aria-label="Onboarding progress"><ol>{c.stepLabels.map((label, i) => <li key={i} aria-current={i === Math.min(index, 3) ? 'step' : undefined}><span>{label}</span>{i < 3 && <ChevronRight size={17}/>}</li>)}</ol><div className="ob-progress-track" role="progressbar" aria-label="Shop setup progress" aria-valuemin={0} aria-valuemax={4} aria-valuenow={Math.min(index + 1, 4)}><span style={{ transform: `scaleX(${Math.min(index + 1, 4) / 4})` }}/></div></nav></header>
    <div className="ob-mobile-nav">{backButton}<div className="ob-segments" aria-label={`Step ${Math.min(index + 1, 4)} of 4`}>{c.stepLabels.map((label, i) => <span key={i} className={i <= index ? 'is-complete' : ''}/>)}</div>{step === 'DEMO_SANDBOX' && <button onClick={finish}>{c.skip}</button>}</div>
    <div className="ob-body" key={step}>
      {centered ? <>
        <div className="ob-canvas-nav">{backButton}{step === 'DEMO_SANDBOX' && <button type="button" className="ob-skip" onClick={finish}>{c.skip}</button>}</div>
        <div className="ob-center-content">{titleBlock}
          {step === 'MIC_CHECK' ? <section className="ob-interactive-card ob-mic-card">
            <h2>{c.micQuestion}</h2>
            <div className="ob-equalizer" aria-label={mic.status === 'ACTIVE' && !mic.muted ? c.active : c.muted}>{Array.from({ length: 12 }, (_, i) => <span className="ob-bar-track" key={i}><i ref={(node) => { mic.bars.current[i] = node; }}/></span>)}</div>
            <p role="status" className="ob-mic-status">{mic.status === 'DENIED' ? c.denied : mic.status === 'UNAVAILABLE' ? c.unavailable : mic.status === 'PROMPTING' ? c.checking : mic.status === 'ACTIVE' ? (mic.muted ? c.muted : c.active) : c.micHint}</p>
            <div className="ob-mic-tools">{mic.status === 'ACTIVE' ? <>
              <button type="button" className="ob-icon-button" onClick={mic.toggleMute} aria-label={mic.muted ? c.unmuteMic : c.muteMic} aria-pressed={mic.muted}>{mic.muted ? <MicOff size={20}/> : <Mic size={20}/>}</button>
              <label className="ob-device">{c.changeMic}<select aria-label={c.changeMic} value={mic.selectedDeviceId} onChange={(e) => mic.start(e.target.value)}>{mic.devices.length ? mic.devices.map((device, i) => <option key={device.deviceId} value={device.deviceId}>{device.label || `${c.defaultMic} ${i + 1}`}</option>) : <option value={mic.selectedDeviceId}>{c.defaultMic}</option>}</select></label>
            </> : <button className="ob-secondary ob-enable-mic" onClick={() => mic.start()} disabled={mic.status === 'PROMPTING'}><Mic size={18}/>{mic.status === 'PROMPTING' ? c.checking : c.enable}</button>}</div>
            <div className="ob-bottom-actions"><button className="ob-primary ob-coral" disabled={mic.status !== 'ACTIVE' || mic.muted} onClick={() => setStep('SHOP_SETUP')}>{c.works}<ChevronRight size={18}/></button><button className="ob-text-button" onClick={() => setStep('SHOP_SETUP')}>{c.skipMic}</button></div>
          </section> : <section className="ob-interactive-card ob-demo-card" aria-label="Isolated practice sale">
            {demoState === 'APPROVED' && <><ConfettiBurst/><div className="ob-well-done" role="status"><Check size={20}/>{c.wellDone}</div></>}
            <p className="ob-practice-note">{c.practice}</p>
            {!['DRAFT_READY', 'APPROVED'].includes(demoState) ? <>
              <div className="ob-demo-entry"><div className="ob-record-control">
              <button className={`ob-demo-mic ${speech.listening ? 'is-listening' : ''}`} aria-label={speech.listening ? c.stop : c.listen} onClick={() => speech.listening ? (speech.stopListening(), setDemoState('READY')) : startDemo()}>{speech.listening ? <MicOff size={30}/> : <Mic size={30}/>}</button>
              </div><div className="ob-sale-input">
              <label className="ob-sale-label" htmlFor="practice-sale">{language === 'te' ? 'మీ అమ్మకం చెప్పండి లేదా టైప్ చేయండి' : language === 'hi' ? 'अपनी बिक्री बोलें या टाइप करें' : 'Speak or type your own sale'}</label>
              <textarea id="practice-sale" value={transcript} maxLength={500} placeholder={c.sample} onChange={(e) => { setTranscript(e.target.value); setError(''); }}/>
              <button className="ob-primary ob-preview" onClick={createDraft}>{language === 'te' ? 'బిల్లు చూడండి' : language === 'hi' ? 'बिल देखें' : 'Preview my invoice'}</button>
              </div>{speech.listening && <p className="ob-listening-status" role="status">{copy.listeningStatus}</p>}</div>
              <button className="ob-sample" onClick={sample}><span>{c.sampleLabel}</span>“{c.sample}”</button>
              {(speech.feedbackKey || !speech.supported) && <p role="status" className="ob-speech-feedback">{copy[speech.feedbackKey] || c.speechHint} {transcript && c.retrySpeech}</p>}
            </> : <div className="ob-receipt-region"><LiveInvoicePreviewSVG businessName={form.businessName} ownerName={form.ownerName} demo sale={demoSale} approved={demoState === 'APPROVED'}/>{demoState !== 'APPROVED' && <button className="ob-text-button" onClick={() => { setDemoState('READY'); setRewardReady(false); }}>{language === 'te' ? 'అమ్మకం సవరించండి' : language === 'hi' ? 'बिक्री बदलें' : 'Edit sale'}</button>}</div>}
            {error && <p role="alert" className="ob-error">{error}</p>}
            <div className="ob-bottom-actions">{demoState === 'APPROVED' ? <><p>{c.approved}</p><button className="ob-primary" disabled={!rewardReady} onClick={() => mobile ? finish() : setStep('SHOP_READY')}>{mobile ? c.open : c.readyNext}<ChevronRight size={18}/></button></> : <button className="ob-primary" disabled={demoState !== 'DRAFT_READY'} onClick={() => { speech.stopListening(); setDemoState('APPROVED'); }}>{c.approve}<Check size={18}/></button>}</div>
          </section>}
        </div>
      </> : <>
        <div className="ob-form-pane"><div className="ob-desktop-back">{backButton}</div><div className="ob-form-content">{titleBlock}
          {step === 'LANGUAGE' && <>
            <div className="ob-language-tiles">{[['en', 'English'], ['te', 'తెలుగు'], ['hi', 'हिन्दी']].map(([code, label]) => <button type="button" key={code} lang={code} disabled={busy} aria-pressed={language === code} onClick={() => selectLanguage(code)}><span>{label}</span>{language === code && <Volume2 size={22}/>}</button>)}</div>
            {voiceControls}{voiceMessage && <p role="status" className="ob-speech-feedback">{voiceMessage}</p>}
            <div className="ob-bottom-actions"><button className="ob-primary ob-lang-continue" disabled={busy} onClick={continueLanguage}>{busy ? copy.saving : c.continue}<ChevronRight size={18}/></button></div>
          </>}
          {step === 'SHOP_SETUP' && (!session ? <div className="ob-login"><p>{c.googleHint}</p><LoginView copy={{ ...copy, demo: c.judge }} googleClientId={googleClientId} developmentLoginEnabled={developmentLoginEnabled} onGoogleLogin={googleLogin} onDemoLogin={onDemoLogin} loginError={loginError}/></div> : <form id="shop-setup" onSubmit={saveProfile}>
            <div className="ob-google-profile">
              {session.picture ? <img src={session.picture} alt={session.name || form.ownerName || 'Profile'} referrerPolicy="no-referrer"/> : <span className="ob-google-avatar-fallback" aria-hidden="true">{(session.name || form.ownerName || 'S').slice(0, 1).toUpperCase()}</span>}
              <div className="min-w-0">
                <div className="text-sm font-semibold text-ink truncate">{session.name || form.ownerName}</div>
                {session.email && <div className="text-xs text-inkSecondary truncate">{session.email}</div>}
              </div>
            </div>
            <div className="ob-mobile-invoice"><LiveInvoicePreviewSVG businessName={form.businessName} ownerName={form.ownerName}/></div>
            <label htmlFor="business-name">{c.shop}</label><input id="business-name" autoComplete="organization" maxLength={150} required value={form.businessName} disabled={busy} onFocus={() => setVoiceField('businessName')} onChange={(e) => setForm({ ...form, businessName: e.target.value })}/>
            <button className="ob-speak-answer" type="button" onClick={() => speech.listening ? speech.stopListening() : speech.startListening()} disabled={busy}>{speech.listening ? <MicOff size={18}/> : <Mic size={18}/>} {speech.listening ? copy.stopListening : copy.speakAnswer}</button>
            {speech.feedbackKey && <p role="status" className="ob-speech-feedback">{copy[speech.feedbackKey]}</p>}
            <label htmlFor="owner-name">{c.owner}</label><input id="owner-name" autoComplete="name" maxLength={120} required value={form.ownerName} disabled={busy} onFocus={() => { speech.stopListening(); setVoiceField('ownerName'); }} onChange={(e) => setForm({ ...form, ownerName: e.target.value })}/>
            <label htmlFor="phone-number">{c.phone}</label><input id="phone-number" type="tel" autoComplete="tel" maxLength={40} value={form.phoneOptional} disabled={busy} onChange={(e) => setForm({ ...form, phoneOptional: e.target.value })}/>
            <div className="ob-bottom-actions"><button className="ob-primary" disabled={busy || !form.ownerName.trim() || !form.businessName.trim()} type="submit">{busy ? copy.saving : c.continue}<ChevronRight size={18}/></button></div>
          </form>)}
          {step === 'SHOP_READY' && <div className="ob-bottom-actions"><button className="ob-primary" onClick={finish}>{c.open}<ChevronRight size={18}/></button></div>}
          {error && <p role="alert" className="ob-error">{error}</p>}
        </div></div>
        <aside className="ob-visual-stage" aria-label="Your voice counter">{step === 'SHOP_READY' ? <ReadyVisual/> : <><ShopkeeperCounterSVG greeting={step === 'LANGUAGE' ? c.greeting : undefined}/>{step === 'SHOP_SETUP' && <div className="ob-floating-invoice"><LiveInvoicePreviewSVG businessName={form.businessName} ownerName={form.ownerName}/></div>}</>}</aside>
      </>}
    </div>
  </main>;
}
