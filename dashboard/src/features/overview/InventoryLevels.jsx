import React from 'react';
import { Package } from 'lucide-react';
import { formatInr } from '../../i18n/translations';

export default function InventoryLevels({ inventory = [], language = 'en', t }) {
  return (
    <div className="space-y-3">
      <h2 className="text-base font-semibold text-ink flex items-center gap-2">
        <Package className="w-4 h-4 text-tealBrand" aria-hidden="true" />
        <span>{t.inventory.title}</span>
      </h2>
      <div className="bg-surface border border-stoneBorder rounded-xl p-3 space-y-2">
        {inventory.length === 0 ? (
          <div className="p-4 text-center text-sm text-inkSecondary">{t.inventory.emptyTitle}</div>
        ) : (
          inventory.map((item) => (
            <div
              key={item.sku_id}
              className="p-3 rounded-lg bg-surfaceMuted border border-stoneBorder flex justify-between items-center text-sm gap-2"
            >
              <div className="min-w-0">
                <div className="font-medium text-ink truncate">{item.item_name}</div>
                <div className="text-xs text-inkSecondary tabular-nums">
                  {formatInr(item.default_unit_price, language)} / {item.unit}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div
                  className={`font-semibold tabular-nums ${
                    item.current_stock < 0 || item.below_reorder_level ? 'text-[#B91C1C]' : 'text-[#15803D]'
                  }`}
                >
                  {item.current_stock} <span className="text-xs font-normal text-inkSecondary">{item.unit}</span>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
