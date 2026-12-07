import React, { useMemo, useRef, useState } from 'react';
import { AlertTriangle, Edit3, Package, Plus, Search } from 'lucide-react';
import Badge from '../../components/common/Badge';
import { formatInr, formatTemplate } from '../../i18n/translations';

const emptyForm = () => ({ item_name: '', variant_label: '', quantity: '1', unit: 'pieces', default_unit_price: '', unit_cost: '', reorder_level: '0' });
const inputStyle = 'mt-1 w-full min-h-[44px] rounded-lg border border-stoneBorder-strong bg-surface px-3 py-2 text-base text-ink';

function ItemFields({ form, change, editing, t }) {
  const fields = [
    ['item_name', t.inventory.itemName, 'text'],
    ['variant_label', t.inventory.brand, 'text'],
    [editing ? 'current_stock' : 'quantity', editing ? t.inventory.available : t.inventory.addQuantityLabel, 'number'],
    ...(!editing ? [['unit', t.inventory.unit, 'text']] : []),
    ['default_unit_price', t.inventory.defaultPrice, 'number'],
    ['unit_cost', t.inventory.purchaseCost, 'number'],
    ['reorder_level', t.inventory.reorderLevel, 'number'],
  ];
  return <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
    {fields.map(([name, label, type]) => <label key={name} className="block text-sm font-medium text-ink min-w-0">
      {label}
      <input name={name} type={type} value={form[name] ?? ''} onChange={(e) => change(name, e.target.value)}
        placeholder={name === 'variant_label' ? t.inventory.brandHint : undefined}
        required={name !== 'unit_cost' && (editing || name !== 'variant_label')} maxLength={type === 'text' ? 150 : undefined}
        step={type === 'number' ? 'any' : undefined}
        min={type === 'number' && name !== 'current_stock' ? name === 'quantity' ? '0.001' : '0' : undefined}
        className={inputStyle} />
    </label>)}
  </div>;
}

export default function InventoryTab({ inventory = [], onOpenVoice, onAdjustInventory, onUpdateInventory, language = 'en', t }) {
  const [query, setQuery] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef('');
  const change = (name, value) => {
    request.current = '';
    setError('');
    setForm((prev) => ({ ...prev, [name]: value }));
  };
  const openEdit = (item) => {
    setEditing(item);
    setShowAddForm(false);
    setError('');
    request.current = '';
    setForm({ item_name: item.item_name, variant_label: item.variant_label || 'Unbranded',
      current_stock: String(item.current_stock), default_unit_price: item.default_unit_price ?? '',
      unit_cost: item.unit_cost ?? '', reorder_level: item.reorder_level ?? 0 });
  };
  const close = () => { setShowAddForm(false); setEditing(null); setError(''); request.current = ''; };
  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    request.current ||= crypto.randomUUID();
    try {
      const details = { item_name: form.item_name.trim(), variant_label: form.variant_label.trim(),
        default_unit_price: Number(form.default_unit_price),
        unit_cost: form.unit_cost === '' ? null : Number(form.unit_cost),
        reorder_level: Number(form.reorder_level), request_id: request.current };
      if (editing) {
        await onUpdateInventory(editing.variant_id, { ...details, revision: editing.revision, current_stock: Number(form.current_stock) });
      } else {
        await onAdjustInventory({ ...details, unit_cost: details.unit_cost ?? undefined,
          quantity: Number(form.quantity), unit: form.unit.trim(), adjustment_type: 'stock_added' });
      }
      close();
    } catch (err) {
      if (err.code === 'INLINE_BRAND_CONFIRMATION_REQUIRED' && err.choices?.length === 1) {
        const choice = err.choices[0];
        setForm((prev) => ({ ...prev, item_name: choice.item_name, variant_label: choice.variant_label }));
        request.current = '';
        setError(t.inventory.confirmBrand);
        return;
      }
      setError(err.message || t.inventory.saveFailed);
    } finally { setBusy(false); }
  };
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return inventory.filter((item) => !q || [item.item_name, item.variant_label, item.sku_id].some((value) => String(value || '').toLowerCase().includes(q)));
  }, [inventory, query]);
  const lowStock = inventory.filter((item) => item.below_reorder_level);
  const editor = <form onSubmit={submit} className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-semibold text-ink">{editing ? t.inventory.editDetails : t.inventory.newItem}</h2>
      {editing && <span className="text-sm text-inkSecondary">{editing.unit}</span>}
    </div>
    <ItemFields form={form} change={change} editing={Boolean(editing)} t={t} />
    {editing && <p className="text-sm text-inkSecondary">{t.inventory.stockCorrectionHint}</p>}
    {error && <p role="alert" className="text-sm text-[var(--status-danger)] break-words">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={busy} className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand hover:bg-tealBrand-hover text-white font-semibold disabled:opacity-50 ss-btn-motion">
        {busy ? t.inventory.savingStockBtn : editing ? t.inventory.saveDetails : t.inventory.addItem}
      </button>
      <button type="button" disabled={busy} onClick={close} className="min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder bg-surface text-ink ss-btn-motion">{t.inventory.cancelBtn}</button>
    </div>
  </form>;
  return <section aria-labelledby="inventory-heading" className="space-y-5">
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div><h1 id="inventory-heading" className="text-xl font-semibold text-ink">{t.inventory.title}</h1>
        <p className="text-sm text-inkSecondary">{formatTemplate(t.inventory.totalItems, { count: filtered.length })}</p></div>
      <div className="flex flex-wrap items-center gap-3 min-w-0">
        <label className="relative flex-1 min-w-[160px]">
          <span className="sr-only">{t.inventory.searchPlaceholder}</span>
          <Search className="absolute left-3 top-3.5 w-4 h-4 text-inkSecondary" aria-hidden="true" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t.inventory.searchPlaceholder}
            className="min-h-[44px] w-full pl-9 pr-3 py-2 rounded-lg border border-stoneBorder-strong bg-surface text-base text-ink" />
        </label>
        {onAdjustInventory && <button type="button" disabled={busy} onClick={() => {
          setEditing(null); setShowAddForm(true); setForm(emptyForm()); setError(''); request.current = '';
        }} className="min-h-[44px] px-4 py-2 rounded-lg bg-tealBrand text-white font-semibold inline-flex items-center gap-2 ss-btn-motion">
          <Plus className="w-4 h-4 shrink-0" aria-hidden="true" />{t.inventory.addItem}
        </button>}
      </div>
    </div>
    {lowStock.length > 0 && <div role="status" className="rounded-lg border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)] p-3 text-sm flex items-start gap-2">
      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
      <div><strong>{t.inventory.lowStock}</strong><p>{lowStock.map((item) => `${item.item_name} (${item.variant_label || 'Unbranded'}): ${item.current_stock} / ${item.reorder_level} ${item.unit}`).join('; ')}</p></div>
    </div>}
    {showAddForm && <div className="bg-surface border border-stoneBorder rounded-xl p-4 sm:p-5">{editor}</div>}
    {filtered.length === 0 ? <div className="bg-surface border border-stoneBorder rounded-xl p-6 space-y-3">
      <Package className="w-7 h-7 text-tealBrand" aria-hidden="true" /><h2 className="font-semibold text-ink">{t.inventory.emptyTitle}</h2>
      <button type="button" onClick={onOpenVoice} className="min-h-[44px] text-tealBrand font-semibold">{t.inventory.goToVoice}</button>
    </div> : <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      {filtered.map((item) => <article key={item.variant_id || item.sku_id} className={`min-w-0 bg-surface border border-stoneBorder rounded-xl p-4 sm:p-5 ${editing && editing.variant_id === item.variant_id ? 'md:col-span-2 xl:col-span-3' : ''}`}>
        {editing && editing.variant_id === item.variant_id ? editor : <div className="space-y-3">
          <div className="flex items-start justify-between gap-2"><div className="min-w-0">
            <h2 className="text-base font-semibold text-ink break-words">{item.item_name}</h2>
            <p className="text-sm text-inkSecondary break-words">{item.variant_label || t.inventory.unbranded}</p>
          </div><Badge variant={item.below_reorder_level ? 'amber' : 'emerald'}>{item.below_reorder_level ? t.inventory.lowStock : t.inventory.inStock}</Badge></div>
          <dl className="space-y-2 border-t border-stoneBorder pt-3 text-sm">
            {[[t.inventory.available, `${item.current_stock} ${item.unit}`],
              [t.inventory.defaultPrice, item.default_unit_price == null ? '—' : formatInr(item.default_unit_price, language)],
              [t.inventory.purchaseCost, item.unit_cost == null ? '—' : formatInr(item.unit_cost, language)],
              [t.inventory.reorderLevel, `${item.reorder_level} ${item.unit}`]].map(([label, value]) => <div key={label} className="flex justify-between gap-3">
                <dt className="text-inkSecondary">{label}</dt><dd className="text-ink font-medium text-right tabular-nums">{value}</dd></div>)}
          </dl>
          {onUpdateInventory && <button type="button" disabled={busy || !item.variant_id || !item.revision} onClick={() => openEdit(item)}
            aria-label={`${t.inventory.editDetails}: ${item.item_name} (${item.variant_label || t.inventory.unbranded})`}
            className="min-h-[44px] px-3 py-2 rounded-lg border border-stoneBorder text-ink inline-flex items-center gap-2 ss-btn-motion disabled:opacity-50">
            <Edit3 className="w-4 h-4 text-tealBrand" aria-hidden="true" />{t.inventory.editDetails}
          </button>}
        </div>}
      </article>)}
    </div>}
  </section>;
}
