import React, { useEffect, useRef, useState } from 'react';

export default function OnboardingModal({ session, onComplete, onCancel }) {
  const dialogRef = useRef(null);
  const [name, setName] = useState(session?.name || '');
  const [phone, setPhone] = useState(session?.phone_number || '');
  const [business, setBusiness] = useState(session?.business_name || '');
  const [language, setLanguage] = useState(session?.preferred_language || 'en');
  const [script, setScript] = useState(session?.script_preference || 'Latin');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const development = session?.auth_provider === 'development';
  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const submit = async (event) => {
    event.preventDefault();
    setError('');
    if (!name.trim() || !business.trim()) { setError('Owner and business names are required.'); return; }
    setLoading(true);
    try {
      await onComplete({ name: name.trim(), phone_number: phone.trim(), business_name: business.trim(),
        preferred_language: language, script_preference: script });
    } catch (err) { setError(err.message || 'Could not save settings. Please try again.'); }
    finally { setLoading(false); }
  };
  const fieldClass = 'mt-1 w-full bg-slate-950 border border-slate-700 rounded-lg p-2 disabled:text-slate-400';
  return (
    <dialog ref={dialogRef} aria-labelledby="profile-title" onCancel={(event) => { event.preventDefault(); if (!loading) onCancel?.(); }}
      className="w-[calc(100%_-_2rem)] max-w-md max-h-[90vh] overflow-y-auto p-6 rounded-2xl border border-slate-700 bg-slate-900 text-slate-100 backdrop:bg-slate-950/80">
      <h2 id="profile-title" className="text-lg font-bold">{session?.needs_onboarding ? 'Set up your shop' : 'Account settings'}</h2>
      <p className="text-sm text-slate-400 mt-2">{development ? 'Development profile is fixed. Language and script settings apply to this session.' : 'Choose your business details and conversation preferences. Contact phone is optional.'}</p>
      {error && <p role="alert" className="text-sm text-rose-400 mt-3">{error}</p>}
      <form onSubmit={submit} className="space-y-4 mt-4">
        <label className="block text-sm">Account email
          <input type="email" disabled value={session?.email || ''} className={fieldClass} />
        </label>
        <label className="block text-sm">Owner name
          <input required maxLength={120} disabled={development} value={name} onChange={(e) => setName(e.target.value)} className={fieldClass} />
        </label>
        <label className="block text-sm">Business name
          <input required maxLength={150} disabled={development} value={business} onChange={(e) => setBusiness(e.target.value)} className={fieldClass} />
        </label>
        <label className="block text-sm">Contact phone (optional)
          <input type="tel" autoComplete="tel" maxLength={40} disabled={development} value={phone} placeholder="+91 98765 43210" onChange={(e) => setPhone(e.target.value)} className={fieldClass} />
        </label>
        <label className="block text-sm">Conversation language
          <input required pattern="[a-z]{2,3}(-[A-Z]{2})?" maxLength={6} value={language} onChange={(e) => setLanguage(e.target.value)} aria-describedby="language-help" className={fieldClass} />
          <span id="language-help" className="text-xs text-slate-400">Language code, e.g. en, hi, te, ta.</span>
        </label>
        <label className="block text-sm">Writing script
          <input required pattern="[A-Za-z][A-Za-z -]{0,39}" maxLength={40} value={script} onChange={(e) => setScript(e.target.value)} aria-describedby="script-help" className={fieldClass} />
          <span id="script-help" className="text-xs text-slate-400">For example Latin, Telugu, Tamil or Devanagari.</span>
        </label>
        <div className="flex gap-3 pt-2">
          <button type="submit" disabled={loading} className="bg-emerald-500 text-slate-950 rounded-lg p-2 disabled:opacity-50">{loading ? 'Saving…' : 'Save and continue'}</button>
          <button type="button" disabled={loading} onClick={onCancel}>{session?.needs_onboarding ? 'Sign out' : 'Close'}</button>
        </div>
      </form>
    </dialog>
  );
}
