import React, { useState } from 'react';
import { CreditCard } from 'lucide-react';
import { savePartyPhone } from '../../api/dashboardApi';
import { formatInr } from '../../i18n/translations';

function PhoneEditor({ party, onSaved, t }) {
  const [draft, setDraft] = useState(null); // null while the number is only shown
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSave = async (e) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      await savePartyPhone(party.party_id, draft);
      setDraft(null);
      await onSaved?.();
    } catch (err) {
      setError(err.status === 422 ? t.activity.phoneInvalid
        : err.status === 409 ? t.activity.phoneTaken : t.activity.phoneFailed);
    } finally {
      setSaving(false);
    }
  };

  if (draft === null) {
    return (
      <div className="flex flex-wrap items-center gap-x-2 text-xs text-inkSecondary">
        {party.phone && <span className="tabular-nums">{party.phone}</span>}
        <button
          type="button"
          onClick={() => setDraft((party.phone || '').replace(/^\+91/, ''))}
          aria-label={`${party.phone ? t.activity.editPhone : t.activity.addPhone}: ${party.display_name}`}
          className="min-h-[44px] font-semibold text-tealBrand hover:underline"
        >
          {party.phone ? t.activity.editPhone : t.activity.addPhone}
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSave} className="pt-2 space-y-2">
      <input
        type="tel"
        inputMode="tel"
        required
        maxLength={20}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        placeholder={t.review.phoneField}
        aria-label={t.review.phoneField}
        className="w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink tabular-nums"
      />
      {error && <p role="alert" className="text-xs text-[#92400E]">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={saving}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold disabled:opacity-50"
        >
          {t.activity.savePhone}
        </button>
        <button
          type="button"
          onClick={() => {
            setDraft(null);
            setError('');
          }}
          className="min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder bg-surface text-inkSecondary text-sm font-medium"
        >
          {t.review.cancelEdit}
        </button>
      </div>
    </form>
  );
}

export default function CounterpartyUdhaar({ parties = [], onSaved, language = 'en', t }) {
  return (
    <div className="space-y-3">
      <h2 className="text-base font-semibold text-ink flex items-center gap-2">
        <CreditCard className="w-4 h-4 text-tealBrand" aria-hidden="true" />
        <span>{t.activity.partiesTitle}</span>
      </h2>

      <div className="bg-surface border border-stoneBorder rounded-xl p-3 space-y-2">
        {parties.length === 0 ? (
          <div className="text-center p-4 text-sm text-inkSecondary">{t.activity.noParties}</div>
        ) : (
          parties.map((p) => (
            <div key={p.party_id} className="p-3 rounded-lg bg-surfaceMuted border border-stoneBorder text-sm">
              <div className="flex justify-between items-start gap-2">
                <div className="min-w-0 font-semibold text-ink break-words">{p.display_name}</div>
                <div className="text-right shrink-0 tabular-nums">
                  <div
                    className={`font-semibold ${
                      p.current_udhaar_balance > 0 ? 'text-[#92400E]' : 'text-inkSecondary'
                    }`}
                  >
                    {formatInr(p.current_udhaar_balance, language)}
                  </div>
                  {p.credit_limit != null && (
                    <div className="text-xs text-inkSecondary">
                      {t.activity.creditLimit}: {formatInr(p.credit_limit, language)}
                    </div>
                  )}
                </div>
              </div>
              <PhoneEditor party={p} onSaved={onSaved} t={t} />
            </div>
          ))
        )}
      </div>
    </div>
  );
}
