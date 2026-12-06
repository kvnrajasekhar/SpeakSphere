import React, { useEffect, useRef, useState } from 'react';

export default function LoginView({
  copy,
  googleClientId,
  developmentLoginEnabled,
  onDemoLogin,
  onGoogleLogin,
  loginError,
}) {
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
        window.google.accounts.id.initialize({
          client_id: googleClientId,
          callback: (response) => onGoogleLogin(response.credential),
        });
        container.current.replaceChildren();
        window.google.accounts.id.renderButton(container.current, {
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          width: 280,
          text: 'continue_with',
          locale: copy.locale.split('-')[0],
        });
      } else if (++attempts >= 50) {
        clearInterval(interval);
        setLoadFailed(true);
      }
    }, 200);
    return () => clearInterval(interval);
  }, [googleClientId, onGoogleLogin, copy.locale, retry]);

  return (
    <div className="space-y-5" data-demo-expanded={showDemoForm}>
      {googleClientId ? (
        <div
          ref={container}
          id="google-signin-btn"
          className="min-h-[48px] flex items-center"
        >
          <span className="text-base text-inkSecondary">{copy.googleLoading}</span>
        </div>
      ) : (
        <p className="text-base text-inkSecondary bg-surface border border-stoneBorder rounded-xl p-4">
          {copy.googleUnavailable}
        </p>
      )}

      {loadFailed && (
        <button
          type="button"
          onClick={() => setRetry(retry + 1)}
          className="min-h-[44px] px-3 py-2 text-base font-medium text-tealBrand underline rounded-lg hover:bg-surfaceHover"
        >
          {copy.saveError} {copy.retry}
        </button>
      )}

      {loginError && (
        <p role="alert" className="text-base text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-4 py-3">
          {loginError || copy.saveError}
        </p>
      )}

      {developmentLoginEnabled && (
        <div className="pt-6 border-t border-stoneBorder">
          <p className="text-sm text-inkSecondary mb-3">{copy.demoHint}</p>
          {!showDemoForm ? (
            <button
              type="button"
              onClick={() => setShowDemoForm(true)}
              className="ob-judge-demo min-h-[48px] px-4 py-2 rounded-lg border border-stoneBorder bg-surface text-base font-medium text-ink"
            >
              {copy.demo}
            </button>
          ) : (
            <form onSubmit={onDemoLogin} className="space-y-4 text-left max-w-sm bg-surface p-5 rounded-xl border border-stoneBorder">
              <label className="block text-base font-medium text-ink">
                {copy.username}
                <input
                  name="username"
                  autoComplete="username"
                  defaultValue="demo"
                  required
                  className="mt-1.5 w-full bg-surface border border-stoneBorder-strong rounded-lg px-3.5 py-3 text-base text-ink"
                />
              </label>
              <label className="block text-base font-medium text-ink">
                {copy.password}
                <input
                  name="password"
                  autoComplete="current-password"
                  type="password"
                  required
                  className="mt-1.5 w-full bg-surface border border-stoneBorder-strong rounded-lg px-3.5 py-3 text-base text-ink"
                />
              </label>
              <div className="flex flex-wrap gap-3">
                <button
                  type="submit"
                  className="min-h-[48px] px-5 py-2.5 bg-tealBrand hover:bg-tealBrand-hover text-white font-semibold rounded-lg text-base"
                >
                  {copy.next}
                </button>
                <button
                  type="button"
                  onClick={() => setShowDemoForm(false)}
                  className="min-h-[48px] px-4 py-2.5 rounded-lg border border-stoneBorder text-base font-medium text-inkSecondary hover:bg-surfaceHover"
                >
                  {copy.cancel}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
