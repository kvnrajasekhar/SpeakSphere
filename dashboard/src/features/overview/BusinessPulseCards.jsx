import React from 'react';
import { formatInr, formatTemplate } from '../../i18n/translations';

export default function BusinessPulseCards({
  summary,
  pendingCount = 0,
  language = 'en',
  t,
}) {
  const salesTotal = summary?.sales_total ?? 0;
  const cashAndUpi = (summary?.cash_received ?? 0) + (summary?.upi_received ?? 0);
  const creditExtended = summary?.credit_extended ?? 0;

  return (
    <div className="grid grid-cols-2 gap-3">
      <div className="bg-surface border border-stoneBorder rounded-xl p-3.5">
        <div className="text-xs font-medium text-inkSecondary">{t.pulse.salesToday}</div>
        <div className="text-lg sm:text-xl font-semibold text-ink tabular-nums mt-1">
          {formatInr(salesTotal, language)}
        </div>
        <div className="text-xs text-inkSecondary mt-0.5 tabular-nums">
          {formatTemplate(t.pulse.salesCount, { count: summary?.sales_count ?? 0 })}
        </div>
      </div>

      <div className="bg-surface border border-stoneBorder rounded-xl p-3.5">
        <div className="text-xs font-medium text-inkSecondary">{t.pulse.cashUpi}</div>
        <div className="text-lg sm:text-xl font-semibold text-ink tabular-nums mt-1">
          {formatInr(cashAndUpi, language)}
        </div>
        <div className="text-xs text-inkSecondary mt-0.5 tabular-nums truncate">
          {t.pulse.cashLabel}: {formatInr(summary?.cash_received ?? 0, language)}
        </div>
      </div>

      <div className="bg-surface border border-stoneBorder rounded-xl p-3.5">
        <div className="text-xs font-medium text-inkSecondary">{t.pulse.creditIssued}</div>
        <div className="text-lg sm:text-xl font-semibold text-[#92400E] tabular-nums mt-1">
          {formatInr(creditExtended, language)}
        </div>
        <div className="text-xs text-inkSecondary mt-0.5 tabular-nums">
          {t.pulse.collectionsLabel}: {formatInr(summary?.collections_total ?? 0, language)}
        </div>
      </div>

      <div className="bg-surface border border-stoneBorder rounded-xl p-3.5">
        <div className="text-xs font-medium text-inkSecondary">{t.pulse.needsReview}</div>
        <div className="text-lg sm:text-xl font-semibold text-tealBrand tabular-nums mt-1">
          {pendingCount}
        </div>
        <div className="text-xs text-inkSecondary mt-0.5 tabular-nums">
          {t.pulse.outstandingTotal}: {formatInr(summary?.total_receivables_outstanding ?? 0, language)}
        </div>
      </div>
    </div>
  );
}
