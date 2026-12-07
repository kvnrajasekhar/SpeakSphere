import React from 'react';
import { Package } from 'lucide-react';
import Badge from '../../components/common/Badge';

export default function StockReflectionCard({
  activeCandidate,
  savedReceipt,
  inventory = [],
  t,
}) {
  const snapshot = activeCandidate?.extracted_snapshot || activeCandidate?.candidate || {};
  const items = Array.isArray(snapshot.items) ? snapshot.items : [];
  const isSaved = Boolean(!activeCandidate && savedReceipt);

  const reflections = items.map((item, idx) => {
    const qty = Number(item.quantity) || 0;
    const matches = inventory.filter((inv) => item.variant_id
      ? inv.variant_id === item.variant_id
      : (item.sku_id ? inv.sku_id === item.sku_id : inv.item_name?.toLowerCase() === item.item_name?.toLowerCase())
        && (!item.variant_label || inv.variant_label?.toLowerCase() === item.variant_label.toLowerCase()));
    const matched = matches.length === 1 ? matches[0] : null;
    const current = matched ? Number(matched.current_stock) : null;
    const isStockAddition = ['stock_added', 'stock_adjustment', 'purchase'].includes(snapshot.transaction_type);
    const delta = isStockAddition ? qty : -qty;
    const after = current != null ? current + delta : null;
    return {
      key: item.variant_id || item.sku_id || `${item.item_name}-${item.variant_label || ''}-${idx}`,
      name: item.item_name,
      unit: item.unit || matched?.unit || t.voice.stockUnits,
      delta,
      current,
      after,
      isNew: !matched,
    };
  });

  return (
    <section
      aria-label={t.voice.stockReflectionTitle}
      className="bg-surface border border-stoneBorder rounded-xl p-4 sm:p-5 space-y-3 ss-card-motion"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-semibold text-ink flex items-center gap-2">
          <Package className="w-4 h-4 text-tealBrand shrink-0" aria-hidden="true" />
          <span>{t.voice.stockReflectionTitle}</span>
        </h3>
        {reflections.length > 0 && (
          <Badge variant={isSaved ? 'emerald' : 'teal'}>
            {isSaved ? t.voice.stockUpdatedTag : t.voice.stockProjectedTag}
          </Badge>
        )}
      </div>

      {reflections.length === 0 ? (
        <p className="text-sm text-inkSecondary">{t.voice.stockEmpty}</p>
      ) : (
        <div className="space-y-2.5">
          {reflections.map((row) => (
            <div
              key={row.key}
              className="bg-surfaceMuted border border-stoneBorder rounded-lg px-3.5 py-2.5 flex items-center justify-between gap-3 text-sm"
            >
              <div className="min-w-0">
                <div className="font-medium text-ink truncate">{row.name}</div>
                <div className="text-xs text-inkSecondary tabular-nums mt-0.5">
                  {row.isNew
                    ? t.review.statusNeedsReview
                    : `${row.current} → ${row.after} ${row.unit}`}
                </div>
              </div>
              <Badge variant={row.delta < 0 ? 'amber' : 'emerald'} className="shrink-0 tabular-nums">
                {row.delta > 0 ? `+${row.delta}` : row.delta}
              </Badge>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
