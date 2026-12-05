import React from 'react';
import {
  Activity,
  FileText,
  LogOut,
  Mic,
  Package,
  ReceiptText,
  RefreshCw,
  User,
  X,
} from 'lucide-react';
import BrandMark from '../common/BrandMark';

export default function MobileSidebar({
  open,
  onClose,
  session,
  activeTab,
  onSelectTab,
  onRefresh,
  refreshing,
  onLogout,
  pendingCount = 0,
  inventoryCount = 0,
  latencyMs = null,
  t,
}) {
  if (!open) return null;

  const navItems = [
    {
      id: 'voice',
      label: t.nav.voice,
      icon: Mic,
      badge: activeTab === 'voice' ? 'Active' : null,
      badgeVariant: 'active',
    },
    {
      id: 'telemetry',
      label: t.nav.telemetry,
      icon: Activity,
      badge: latencyMs != null ? `${latencyMs} ms` : null,
      badgeVariant: 'mono',
    },
    {
      id: 'activity',
      label: t.nav.activity,
      icon: ReceiptText,
      badge: pendingCount > 0 ? String(pendingCount) : null,
      badgeVariant: 'amber',
    },
    {
      id: 'inventory',
      label: t.nav.inventory,
      icon: Package,
      badge: inventoryCount > 0 ? String(inventoryCount) : null,
      badgeVariant: 'teal',
    },
    {
      id: 'extract',
      label: t.nav.extract,
      icon: FileText,
    },
    {
      id: 'account',
      label: t.nav.account,
      icon: User,
    },
  ];

  const businessName = session?.business_name || t.defaultBusiness;
  const userName = session?.name || session?.email || t.nav.account;
  const initials = userName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('') || 'U';

  return (
    <aside
      aria-label="Mobile workspace navigation"
      className="lg:hidden w-[265px] shrink-0 h-full bg-surfaceMuted border-r border-stoneBorder flex flex-col justify-between p-4 overflow-y-auto ss-page-transition"
    >
      <div>
        {/* Sidebar Header */}
        <div className="flex items-center justify-between gap-2 pb-3 border-b border-stoneBorder">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark size={32} />
            <div className="min-w-0">
              <div className="font-semibold text-sm text-tealBrand truncate">
                {t.appName}
              </div>
              <div className="text-xs text-inkSecondary truncate">
                {businessName}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.voice.menuLabel}
            className="min-h-[44px] min-w-[44px] -mr-2 rounded-xl text-inkSecondary hover:text-ink hover:bg-surfaceHover inline-flex items-center justify-center ss-btn-motion"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Vertical Icon Navigation List */}
        <nav className="mt-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  onSelectTab(item.id);
                  onClose();
                }}
                aria-current={isActive ? 'page' : undefined}
                className={`w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-sm font-medium ss-btn-motion ${
                  isActive
                    ? 'bg-tealBrand text-white font-semibold'
                    : 'text-ink hover:bg-surfaceHover'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-tealBrand'}`}
                    aria-hidden="true"
                  />
                  <span className="truncate">{item.label}</span>
                </span>

                {item.badge && (
                  <span
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold tabular-nums shrink-0 ${
                      isActive
                        ? 'bg-white/20 text-white'
                        : item.badgeVariant === 'amber'
                        ? 'bg-[#FEF3C7] text-[#92400E]'
                        : item.badgeVariant === 'mono'
                        ? 'font-mono text-tealBrand'
                        : 'bg-tealBrand-tint text-tealBrand'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Bottom Profile & Session Actions */}
      <div className="pt-3 mt-4 border-t border-stoneBorder space-y-2.5">
        <div className="flex items-center gap-2.5 px-1.5 py-1">
          {session?.picture ? (
            <img
              src={session.picture}
              alt={userName}
              className="w-8 h-8 rounded-full border border-stoneBorder object-cover shrink-0"
              referrerPolicy="no-referrer"
            />
          ) : (
            <span className="w-8 h-8 rounded-full bg-[#FF6845] text-[#202C2B] font-bold text-xs flex items-center justify-center shrink-0">
              {initials}
            </span>
          )}
          <div className="min-w-0">
            <div className="text-xs font-semibold text-ink truncate">{userName}</div>
            <div className="text-[11px] text-inkSecondary truncate">{businessName}</div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              onRefresh();
              onClose();
            }}
            disabled={refreshing}
            className="flex-1 min-h-[44px] px-2.5 py-2 rounded-xl border border-stoneBorder bg-surface hover:bg-surfaceHover text-xs font-semibold text-ink inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-tealBrand ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>{t.header.refresh}</span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="flex-1 min-h-[44px] px-2.5 py-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-xs font-semibold text-[#B91C1C] inline-flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{t.header.signOut}</span>
          </button>
        </div>
      </div>
    </aside>
  );
}
