import React, { useMemo, useState } from 'react';
import { AlertTriangle, Mic, Package, Search } from 'lucide-react';
import Badge from '../../components/common/Badge';
import { formatInr, formatTemplate } from '../../i18n/translations';

export default function InventoryTab({
  inventory = [],
  onOpenVoice,
  language = 'en',
  t,
}) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return inventory;
    return inventory.filter((item) =>
      [item.item_name, item.variant_label, item.sku_id]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [inventory, query]);

  return (
    <section aria-labelledby="inventory-heading" className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 id="inventory-heading" className="text-xl font-semibold text-ink">
            {t.inventory.title}
          </h1>
          <p className="text-sm text-inkSecondary tabular-nums">
            {formatTemplate(t.inventory.totalItems, { count: filtered.length })}
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="w-4 h-4 text-inkSecondary absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.inventory.searchPlaceholder}
            aria-label={t.inventory.searchPlaceholder}
            className="w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg pl-9 pr-3 py-2 text-base text-ink"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="bg-surface border border-stoneBorder rounded-xl p-8 text-center space-y-4">
          <Package className="w-10 h-10 mx-auto text-tealBrand opacity-75" aria-hidden="true" />
          <div className="space-y-1">
            <h2 className="text-lg font-semibold text-ink">{t.inventory.emptyTitle}</h2>
            <p className="text-base text-inkSecondary max-w-md mx-auto">
              {t.inventory.emptyBody}
            </p>
          </div>
          {onOpenVoice && (
            <button
              type="button"
              onClick={onOpenVoice}
              className="min-h-[48px] px-5 py-2.5 rounded-xl bg-tealBrand hover:bg-tealBrand-hover text-white text-base font-semibold inline-flex items-center gap-2"
            >
              <Mic className="w-4 h-4" aria-hidden="true" />
              <span>{t.inventory.goToVoice}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((it) => {
            const isNegative = Number(it.current_stock) < 0;
            return (
              <article
                key={it.sku_id}
                className="bg-surface border border-stoneBorder rounded-xl p-4 space-y-3"
              >
                <div className="flex justify-between items-start gap-2">
                  <div className="min-w-0">
                    <h2 className="font-semibold text-base text-ink break-words">
                      {it.item_name}
                    </h2>
                    {it.variant_label && (
                      <p className="text-sm text-inkSecondary">{it.variant_label}</p>
                    )}
                    <p className="text-xs text-inkSecondary font-mono mt-0.5">{it.sku_id}</p>
                  </div>
                  <Badge variant={isNegative || it.below_reorder_level ? 'rose' : 'emerald'}>
                    {isNegative || it.below_reorder_level ? t.inventory.lowStock : t.inventory.inStock}
                  </Badge>
                </div>

                {isNegative && (
                  <div className="bg-[#FEF3C7] border border-[#FCD34D] text-[#92400E] rounded-lg px-3 py-2 text-xs font-medium flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{t.inventory.negativeStock}</span>
                  </div>
                )}

                <div className="pt-2 border-t border-stoneBorder flex justify-between items-baseline">
                  <span className="text-sm text-inkSecondary">{t.inventory.available}</span>
                  <span
                    className={`text-xl font-semibold tabular-nums ${
                      isNegative ? 'text-[#B91C1C]' : 'text-ink'
                    }`}
                  >
                    {it.current_stock}{' '}
                    <span className="text-sm font-normal text-inkSecondary">{it.unit}</span>
                  </span>
                </div>

                <div className="flex justify-between text-sm text-inkSecondary">
                  <span>{t.inventory.defaultPrice}</span>
                  <span className="text-ink font-medium tabular-nums">
                    {formatInr(it.default_unit_price, language)}
                  </span>
                </div>

                <div className="flex justify-between text-sm text-inkSecondary">
                  <span>{t.inventory.reorderLevel}</span>
                  <span className="text-ink font-medium tabular-nums">
                    {it.reorder_level} {it.unit}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
