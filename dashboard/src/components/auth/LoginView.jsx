import React, { useEffect, useRef, useState } from 'react';

export default function LoginView({ copy, googleClientId, developmentLoginEnabled, onDemoLogin, onGoogleLogin, loginError }) {
  const [showDemoForm, setShowDemoForm] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const container = useRef(null);
  useEffect(() => {
    if (!googleClientId) return;
    let attempts = 0;
    setLoadFailed(false);
    const interval = setInterval(() => {
      if (window.google?.accounts?.id && container.current) {
        clearInterval(interval);
        window.google.accounts.id.initialize({ client_id: googleClientId,
          callback: (response) => onGoogleLogin(response.credential) });
        container.current.replaceChildren();
        window.google.accounts.id.renderButton(container.current, {
          theme: 'filled_black', size: 'large', shape: 'pill', width: 280,
          text: 'continue_with', locale: copy.locale.split('-')[0],
        });
      } else if (++attempts >= 50) {
        clearInterval(interval);
        setLoadFailed(true);
      }
    }, 200);
    return () => clearInterval(interval);
  }, [googleClientId, onGoogleLogin, copy.locale, retry]);
  return (
    <div className="space-y-5">
      {googleClientId ? (
        <div ref={container} id="google-signin-btn" className="min-h-[44px] flex items-center">
          <span className="text-sm text-slate-400">{copy.googleLoading}</span>
        </div>
      ) : <p className="text-sm text-slate-400">{copy.googleUnavailable}</p>}
      {loadFailed && <button onClick={() => setRetry(retry + 1)} className="text-sm underline">{copy.saveError} {copy.retry}</button>}
      {loginError && <p role="alert" className="text-sm text-rose-300">{copy.saveError}</p>}
      {developmentLoginEnabled && (
        <div className="pt-6 border-t border-slate-800">
          <p className="text-xs text-slate-400 mb-3">{copy.demoHint}</p>
          {!showDemoForm ? (
            <button onClick={() => setShowDemoForm(true)} className="text-sm underline">{copy.demo}</button>
          ) : (
            <form onSubmit={onDemoLogin} className="space-y-3 text-left max-w-sm">
              <label className="block text-sm">{copy.username}
                <input name="username" autoComplete="username" defaultValue="demo" required className="mt-1 w-full bg-slate-900 border border-slate-700 rounded-lg p-3" />
              </label>
              <label className="block text-sm">{copy.password}
                <input name="password" autoComplete="current-password" type="password" required className="mt-1 w-full bg-slate-900 border border-slate-700 rounded-lg p-3" />
              </label>
              <div className="flex gap-3">
                <button type="submit" className="bg-emerald-400 text-slate-950 rounded-lg p-3">{copy.next}</button>
                <button type="button" onClick={() => setShowDemoForm(false)}>{copy.cancel}</button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
