import React, { useEffect, useState } from 'react';
import { fetchShopAddress, saveShopAddress } from '../../api/dashboardApi';

export default function ShopAddressForm({ t }) {
  const copy = t.shopAddress;
  const [address, setAddress] = useState('');
  const [status, setStatus] = useState('loading');

  useEffect(() => {
    let current = true;
    fetchShopAddress()
      .then((saved) => {
        if (!current) return;
        setAddress(saved);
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
      setAddress(await saveShopAddress(address));
      setStatus('saved');
    } catch {
      setStatus('saveFailed');
    }
  };

  // Saving over an address that never loaded would erase it.
  const disabled = ['loading', 'loadFailed', 'saving'].includes(status);

  return (
    <form onSubmit={handleSubmit} className="bg-surface border border-stoneBorder rounded-xl p-5 sm:p-7 space-y-4">
      <label className="block text-lg font-semibold text-ink">
        {copy.title}
        <span className="block text-sm font-normal text-inkSecondary mt-1">{copy.hint}</span>
        <textarea
          rows={2}
          maxLength={200}
          disabled={disabled}
          autoComplete="street-address"
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setStatus('ready');
          }}
          className="mt-2 w-full bg-surface border border-stoneBorder-strong rounded-lg px-3.5 py-2.5 text-base font-normal text-ink disabled:bg-surfaceMuted disabled:text-inkSecondary"
        />
      </label>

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
