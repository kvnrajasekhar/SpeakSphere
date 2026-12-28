import React from 'react';
import { CreditCard } from 'lucide-react';
import { formatInr } from '../../i18n/translations';

export default function CounterpartyUdhaar({ parties = [], language = 'en', t }) {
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
            <div
              key={p.party_id}
              className="p-3 rounded-lg bg-surfaceMuted border border-stoneBorder flex justify-between items-center text-sm gap-2"
            >
              <div className="min-w-0">
                <div className="font-semibold text-ink truncate">{p.display_name}</div>
                {p.phone && <div className="text-xs text-inkSecondary">{p.phone}</div>}
              </div>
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
          ))
        )}
      </div>
    </div>
  );
}
