import React, { useEffect, useState } from 'react';
import { fetchCreditLimits, saveCreditLimits } from '../../api/dashboardApi';

const toText = (value) => (value == null ? '' : String(value));
const toLimit = (text) => (text.trim() === '' ? null : text.trim());

export default function CreditLimitsForm({ t }) {
  const copy = t.creditLimits;
  const [limits, setLimits] = useState({ daily: '', monthly: '' });
  const [status, setStatus] = useState('loading');

  const show = (data) => setLimits({ daily: toText(data.daily), monthly: toText(data.monthly) });

  useEffect(() => {
    let current = true;
    fetchCreditLimits()
      .then((data) => {
        if (!current) return;
        show(data);
        setStatus('ready');
      })
      .catch(() => current && setStatus('loadFailed'));
    return () => {
      current = false;
    };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setStatus('saving');
    try {
      show(await saveCreditLimits({ daily: toLimit(limits.daily), monthly: toLimit(limits.monthly) }));
      setStatus('saved');
    } catch {
      setStatus('saveFailed');
    }
  };

  // Saving over limits that never loaded would erase them.
  const disabled = ['loading', 'loadFailed', 'saving'].includes(status);

  return (
    <form
      onSubmit={handleSubmit}
      aria-labelledby="credit-limits-heading"
      className="bg-surface border border-stoneBorder rounded-xl p-5 sm:p-7 space-y-5"
    >
      <div>
        <h2 id="credit-limits-heading" className="text-lg font-semibold text-ink">{copy.title}</h2>
        <p className="text-sm text-inkSecondary mt-1">{copy.hint}</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {['daily', 'monthly'].map((period) => (
          <label key={period} className="block text-base font-medium text-ink">
            {copy[period]}
            <input
              type="number"
              inputMode="decimal"
              min="0"
              max="9999999999"
              step="0.01"
              disabled={disabled}
              value={limits[period]}
              onChange={(e) => {
                const { value } = e.target;
                setLimits((prev) => ({ ...prev, [period]: value }));
                setStatus('ready');
              }}
              placeholder={copy.noLimit}
              className="mt-1.5 w-full bg-surface border border-stoneBorder-strong rounded-lg px-3.5 py-2.5 text-base text-ink disabled:bg-surfaceMuted disabled:text-inkSecondary"
            />
          </label>
        ))}
      </div>

      {(status === 'loadFailed' || status === 'saveFailed') && (
        <p role="alert" className="text-base text-[#B91C1C]">{copy[status]}</p>
      )}
      {status === 'saved' && <p role="status" className="text-base text-[#166534]">{copy.saved}</p>}

      <button
        type="submit"
        disabled={disabled}
        className="min-h-[48px] px-6 py-3 rounded-xl bg-tealBrand hover:bg-tealBrand-hover text-white text-base font-semibold disabled:opacity-50"
      >
        {status === 'saving' ? t.account.saving : copy.save}
      </button>
    </form>
  );
}
