import React, { useState } from 'react';
import { Check, LogOut } from 'lucide-react';
import CreditLimitsForm from './CreditLimitsForm';
import ShopAddressForm from './ShopAddressForm';
import {
  LAUNCH_LANGUAGES,
  SCRIPT_BY_LANGUAGE,
  onboardingCopy,
} from './onboardingCopy';

export default function AccountSettingsView({
  session,
  onSaveProfile,
  onSavePreferences,
  onLogout,
  t,
}) {
  const development = session?.auth_provider === 'development';
  const [name, setName] = useState(session?.name || '');
  const [businessName, setBusinessName] = useState(session?.business_name || '');
  const [phone, setPhone] = useState(session?.phone_number || '');
  const [language, setLanguage] = useState(
    LAUNCH_LANGUAGES.includes(session?.preferred_language) ? session.preferred_language : 'en'
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedNotice, setSavedNotice] = useState('');

  const inferredScript = SCRIPT_BY_LANGUAGE[language] || 'Latin';

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSavedNotice('');

    if (!development && (!name.trim() || !businessName.trim())) {
      setError('Owner and business names are required.');
      return;
    }

    setSaving(true);
    try {
      if (development) {
        await onSavePreferences({
          preferred_language: language,
          script_preference: inferredScript,
        });
      } else {
        await onSaveProfile({
          name: name.trim(),
          business_name: businessName.trim(),
          phone_number: phone.trim(),
          preferred_language: language,
          script_preference: inferredScript,
        });
      }
      setSavedNotice(t.account.savedSuccess);
    } catch (err) {
      setError(err.message || 'Could not save settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="account-heading" className="max-w-2xl mx-auto space-y-6">
      <div className="bg-surface border border-stoneBorder rounded-xl p-5 sm:p-7 space-y-6">
        <div>
          <h1 id="account-heading" className="text-2xl font-semibold text-ink">
            {t.account.title}
          </h1>
          <p className="text-base text-inkSecondary mt-1">{t.account.subtitle}</p>
        </div>

        {development && (
          <p className="text-sm text-inkSecondary bg-surfaceMuted border border-stoneBorder rounded-lg px-4 py-3">
            {t.account.devNotice}
          </p>
        )}

        {error && (
          <p role="alert" className="text-base text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-xl px-4 py-3">
            {error}
          </p>
        )}

        {savedNotice && (
          <p role="status" className="text-base text-[#166534] bg-[#ECFDF5] border border-[#A7F3D0] rounded-xl px-4 py-3">
            {savedNotice}
          </p>
        )}

        <form onSubmit={handleSubmit} className="space-y-5">
          <fieldset className="space-y-2.5">
            <legend className="text-base font-semibold text-ink">
              {t.account.languageLabel}
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {LAUNCH_LANGUAGES.map((code) => {
                const langObj = onboardingCopy[code];
                const selected = language === code;
                return (
                  <button
                    key={code}
                    type="button"
                    lang={code}
                    onClick={() => setLanguage(code)}
                    aria-pressed={selected}
                    className={`min-h-[48px] px-4 py-3 rounded-xl border-2 text-base font-medium flex items-center justify-between gap-2 ${
                      selected
                        ? 'border-tealBrand bg-tealBrand-tint text-ink'
                        : 'border-stoneBorder bg-surface hover:bg-surfaceHover text-ink'
                    }`}
                  >
                    <span>{langObj.label}</span>
                    {selected && <Check className="w-4 h-4 text-tealBrand shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <p className="text-sm text-inkSecondary">
              {t.account.scriptNote.replace('{script}', inferredScript)}
            </p>
          </fieldset>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block text-base font-medium text-ink">
              {t.account.emailLabel}
              <input
                type="email"
                disabled
                value={session?.email || ''}
                className="mt-1.5 w-full bg-surfaceMuted border border-stoneBorder rounded-lg px-3.5 py-2.5 text-base text-inkSecondary"
              />
            </label>

            <label className="block text-base font-medium text-ink">
              {t.account.phoneLabel}
              <input
                type="tel"
                autoComplete="tel"
                maxLength={40}
                disabled={development}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98765 43210"
                className="mt-1.5 w-full bg-surface border border-stoneBorder-strong rounded-lg px-3.5 py-2.5 text-base text-ink disabled:bg-surfaceMuted disabled:text-inkSecondary"
              />
            </label>

            <label className="block text-base font-medium text-ink">
              {t.account.ownerLabel}
              <input
                type="text"
                required={!development}
                maxLength={120}
                disabled={development}
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1.5 w-full bg-surface border border-stoneBorder-strong rounded-lg px-3.5 py-2.5 text-base text-ink disabled:bg-surfaceMuted disabled:text-inkSecondary"
              />
            </label>

            <label className="block text-base font-medium text-ink">
              {t.account.businessLabel}
              <input
                type="text"
                required={!development}
                maxLength={150}
                disabled={development}
                value={businessName}
                onChange={(e) => setBusinessName(e.target.value)}
                className="mt-1.5 w-full bg-surface border border-stoneBorder-strong rounded-lg px-3.5 py-2.5 text-base text-ink disabled:bg-surfaceMuted disabled:text-inkSecondary"
              />
            </label>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving}
              className="min-h-[48px] px-6 py-3 rounded-xl bg-tealBrand hover:bg-tealBrand-hover text-white text-base font-semibold disabled:opacity-50"
            >
              {saving ? t.account.saving : t.account.saveChanges}
            </button>
          </div>
        </form>
      </div>

      <ShopAddressForm t={t} />

      <CreditLimitsForm t={t} />

      <div className="bg-surface border border-stoneBorder rounded-xl p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-ink">{t.account.signOutSection}</h2>
          <p className="text-sm text-inkSecondary">{session?.email || session?.business_name}</p>
        </div>
        <button
          type="button"
          onClick={onLogout}
          className="min-h-[48px] px-5 py-2.5 rounded-xl border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] text-base font-semibold inline-flex items-center justify-center gap-2"
        >
          <LogOut className="w-4 h-4" aria-hidden="true" />
          <span>{t.account.signOutBtn}</span>
        </button>
      </div>
    </section>
  );
}
