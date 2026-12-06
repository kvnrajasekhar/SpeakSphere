import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, Edit3, Mic, Minus, Package, Plus, Search } from 'lucide-react';
import Badge from '../../components/common/Badge';
import { formatInr, formatTemplate } from '../../i18n/translations';

export default function InventoryTab({
  inventory = [],
  onOpenVoice,
  onAdjustInventory,
  language = 'en',
  t,
}) {
  const [query, setQuery] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [itemName, setItemName] = useState('');
  const [quantity, setQuantity] = useState('');
  const [unit, setUnit] = useState('pieces');
  const [variantLabel, setVariantLabel] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [source, setSource] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const requestIdRef = useRef('');
  const [editingKey, setEditingKey] = useState('');
  const [editQty, setEditQty] = useState(1);
  const [editUnitCost, setEditUnitCost] = useState('');
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState('');
  const editRequestIdRef = useRef('');

  const openCardEditor = (it, cardKey) => {
    setEditingKey(cardKey);
    setEditQty(1);
    setEditUnitCost(it.unit_cost != null ? String(it.unit_cost) : '');
    setEditError('');
    editRequestIdRef.current = '';
  };

  const handleCardUpdateSubmit = async (e, it) => {
    e.preventDefault();
    if (editSubmitting || !onAdjustInventory) return;
    const qtyNum = Number(editQty);
    if (!Number.isFinite(qtyNum) || qtyNum === 0) {
      setEditError(t.inventory?.addQuantityLabel || 'Enter a non-zero quantity');
      return;
    }
    setEditError('');
    if (!editRequestIdRef.current) {
      editRequestIdRef.current = `card-${crypto.randomUUID()}`;
    }
    setEditSubmitting(true);
    try {
      await onAdjustInventory({
        item_name: it.item_name,
        quantity: qtyNum,
        unit: it.unit || 'pieces',
        variant_label: it.variant_label || undefined,
        unit_cost: editUnitCost !== '' ? Number(editUnitCost) : undefined,
        adjustment_type: 'stock_added',
        request_id: editRequestIdRef.current,
      });
      editRequestIdRef.current = '';
      setEditingKey('');
    } catch (err) {
      setEditError(err?.message || 'Failed to update stock');
    } finally {
      setEditSubmitting(false);
    }
  };

  const handleManualSubmit = async (e) => {
    e.preventDefault();
    if (submitting || !onAdjustInventory) return;
    setFormError('');
    if (!requestIdRef.current) {
      requestIdRef.current = `manual-${crypto.randomUUID()}`;
    }
    setSubmitting(true);
    try {
      await onAdjustInventory({
        item_name: itemName.trim(),
        quantity: Number(quantity),
        unit: unit.trim() || 'pieces',
        variant_label: variantLabel.trim() || undefined,
        unit_cost: unitCost !== '' ? Number(unitCost) : undefined,
        source: source.trim() || undefined,
        adjustment_type: 'stock_added',
        request_id: requestIdRef.current,
      });
      requestIdRef.current = '';
      setItemName('');
      setQuantity('');
      setVariantLabel('');
      setUnitCost('');
      setSource('');
      setShowAddForm(false);
    } catch (err) {
      setFormError(err.message || 'Unable to update inventory.');
    } finally {
      setSubmitting(false);
    }
  };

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

        <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
          <div className="relative flex-1 sm:w-72">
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
          {onAdjustInventory && (
            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Add / Update stock</span>
            </button>
          )}
        </div>
      </div>

      {showAddForm && (
        <form
          onSubmit={handleManualSubmit}
          className="bg-surface border border-stoneBorder rounded-xl p-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-ink">Manual inventory adjustment</h2>
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="text-sm text-inkSecondary hover:text-ink"
            >
              Cancel
            </button>
          </div>
          {formError && (
            <p role="alert" className="text-sm text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-3 py-2">
              {formError}
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block text-sm font-medium text-ink">
              Item name
              <input
                type="text"
                required
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="e.g. Rice bags"
                className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
              />
            </label>
            <label className="block text-sm font-medium text-ink">
              Quantity to add
              <input
                type="number"
                step="any"
                min="0.01"
                required
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                placeholder="e.g. 50"
                className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink tabular-nums"
              />
            </label>
            <label className="block text-sm font-medium text-ink">
              Unit
              <input
                type="text"
                required
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder="pieces, kg, bags"
                className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
              />
            </label>
            <label className="block text-sm font-medium text-ink">
              Variant (optional)
              <input
                type="text"
                value={variantLabel}
                onChange={(e) => setVariantLabel(e.target.value)}
                placeholder="e.g. 25kg"
                className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
              />
            </label>
            <label className="block text-sm font-medium text-ink">
              Cost per unit (optional)
              <input
                type="number"
                step="0.01"
                min="0"
                value={unitCost}
                onChange={(e) => setUnitCost(e.target.value)}
                placeholder="₹"
                className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink tabular-nums"
              />
            </label>
            <label className="block text-sm font-medium text-ink">
              Source / supplier (optional)
              <input
                type="text"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder="e.g. Wholesale market"
                className="mt-1 w-full min-h-[44px] bg-surface border border-stoneBorder-strong rounded-lg px-3 py-2 text-base text-ink"
              />
            </label>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-sm font-semibold disabled:opacity-50"
            >
              {submitting ? 'Updating…' : 'Add to inventory'}
            </button>
          </div>
        </form>
      )}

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

                {(() => {
                  const cardKey = it.sku_id || `${it.item_name}::${it.variant_label || ''}`;
                  const isEditing = editingKey === cardKey;
                  if (!onAdjustInventory) return null;
                  if (!isEditing) {
                    return (
                      <div className="pt-2.5 mt-2.5 border-t border-borderLight flex justify-end">
                        <button
                          type="button"
                          onClick={() => openCardEditor(it, cardKey)}
                          aria-label={t.inventory?.updateStockBtn || 'Update'}
                          title={t.inventory?.updateStockBtn || 'Update'}
                          className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center gap-1.5 px-2.5 sm:px-3.5 py-2 rounded-lg border border-borderLight bg-surface hover:bg-canvas text-ink text-xs font-semibold transition-colors"
                        >
                          <Edit3 className="w-4 h-4 text-tealBrand" aria-hidden="true" />
                          <span className="hidden sm:inline">{t.inventory?.updateStockBtn || 'Update'}</span>
                        </button>
                      </div>
                    );
                  }
                  return (
                    <form
                      onSubmit={(e) => handleCardUpdateSubmit(e, it)}
                      className="pt-3 mt-3 border-t border-borderLight space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs text-inkSecondary">
                        <span className="font-medium text-ink">
                          {t.inventory?.addQuantityLabel || 'Add / adjust quantity'} ({it.unit})
                        </span>
                        <span className="tabular-nums">
                          {it.current_stock} →{' '}
                          <strong className="text-tealBrand">
                            {Number(it.current_stock || 0) + (Number(editQty) || 0)}
                          </strong>
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setEditQty((q) => (Number(q) || 0) - 1)}
                          aria-label="Decrease quantity by 1"
                          className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-borderLight bg-surface hover:bg-canvas text-ink"
                        >
                          <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <input
                          type="number"
                          step="any"
                          value={editQty}
                          onChange={(e) => setEditQty(e.target.value)}
                          className="min-h-[40px] w-20 px-2.5 py-1.5 rounded-lg border border-borderLight bg-surface text-ink text-sm font-semibold text-center tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() => setEditQty((q) => (Number(q) || 0) + 1)}
                          aria-label="Increase quantity by 1"
                          className="min-h-[40px] min-w-[40px] inline-flex items-center justify-center rounded-lg border border-borderLight bg-surface hover:bg-canvas text-ink"
                        >
                          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        {[5, 10].map((step) => (
                          <button
                            key={step}
                            type="button"
                            onClick={() => setEditQty((q) => (Number(q) || 0) + step)}
                            className="min-h-[40px] px-2.5 py-1.5 rounded-lg border border-borderLight bg-canvas hover:bg-tealBrand-tint text-ink text-xs font-semibold tabular-nums"
                          >
                            +{step}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        <label className="text-xs text-inkSecondary shrink-0">
                          {t.inventory?.unitCost || 'Cost (₹)'}
                        </label>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          placeholder="Optional"
                          value={editUnitCost}
                          onChange={(e) => setEditUnitCost(e.target.value)}
                          className="min-h-[38px] w-full px-2.5 py-1 rounded-lg border border-borderLight bg-surface text-ink text-xs tabular-nums"
                        />
                      </div>

                      {editError && (
                        <div className="text-xs text-coralBrand font-medium">{editError}</div>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="submit"
                          disabled={editSubmitting}
                          className="min-h-[40px] flex-1 px-3 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white text-xs font-semibold disabled:opacity-50"
                        >
                          {editSubmitting
                            ? (t.inventory?.savingStockBtn || 'Saving...')
                            : (t.inventory?.saveStockBtn || 'Save stock')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingKey('')}
                          className="min-h-[40px] px-3 py-2 rounded-lg border border-borderLight bg-surface hover:bg-canvas text-ink text-xs font-medium"
                        >
                          {t.voice?.cancelBtn || 'Cancel'}
                        </button>
                      </div>
                    </form>
                  );
                })()}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
