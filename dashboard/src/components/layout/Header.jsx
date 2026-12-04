import React from 'react';
import { Building2, LogOut, RefreshCw } from 'lucide-react';
import BrandMark from '../common/BrandMark';
import Badge from '../common/Badge';

const STATUS_VARIANTS = {
  listening: 'teal',
  speaking: 'teal',
  processing: 'sky',
  connecting: 'sky',
  reconnecting: 'amber',
  requesting_permission: 'sky',
  not_configured: 'amber',
  unavailable: 'rose',
  ended: 'neutral',
  idle: 'neutral',
};

export default function Header({
  session,
  activeTab,
  setActiveTab,
  refreshing,
  onRefresh,
  onLogout,
  connectionState = 'idle',
  pendingCount = 0,
  t,
}) {
  const tabs = [
    { id: 'voice', label: t.nav.voice },
    { id: 'activity', label: t.nav.activity, count: pendingCount },
    { id: 'inventory', label: t.nav.inventory },
    { id: 'extract', label: t.nav.extract },
    { id: 'account', label: t.nav.account },
  ];

  const businessName = session?.business_name || t.defaultBusiness;
  const statusLabel = t.status[connectionState] || t.status.idle;
  const statusVariant = STATUS_VARIANTS[connectionState] || 'neutral';

  return (
    <header className="border-b border-stoneBorder bg-surface">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 pt-3 pb-2 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark size={34} />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-base sm:text-lg text-ink tracking-tight">
                  {t.appName}
                </span>
                <Badge variant={statusVariant}>{statusLabel}</Badge>
              </div>
              <p className="text-sm text-inkSecondary flex items-center gap-1.5 truncate">
                <Building2 className="w-3.5 h-3.5 shrink-0 text-tealBrand" aria-hidden="true" />
                <span className="font-medium text-ink truncate max-w-[180px] sm:max-w-[300px]">
                  {businessName}
                </span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 ml-auto shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              title={t.header.refresh}
              aria-label={t.header.refresh}
            >
              <RefreshCw
                className={`w-4 h-4 text-tealBrand ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">{t.header.refresh}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('account')}
              className="min-h-[44px] px-2.5 py-1.5 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover inline-flex items-center gap-2"
              title={t.header.accountTitle}
            >
              {session?.picture ? (
                <img
                  src={session.picture}
                  alt={session.name || 'Account'}
                  className="w-7 h-7 rounded-full border border-stoneBorder object-cover shrink-0"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span className="w-7 h-7 rounded-full bg-tealBrand-tint text-tealBrand font-semibold text-sm flex items-center justify-center shrink-0">
                  {(session?.name || session?.email || 'U')[0].toUpperCase()}
                </span>
              )}
              <span className="hidden md:inline text-sm font-medium text-ink truncate max-w-[120px]">
                {session?.name || t.nav.account}
              </span>
            </button>

            <button
              type="button"
              onClick={onLogout}
              className="min-h-[44px] px-3 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] text-inkSecondary text-sm font-medium inline-flex items-center gap-1.5"
              title={t.header.signOut}
            >
              <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">{t.header.signOut}</span>
            </button>
          </div>
        </div>

        <nav aria-label="Workspace navigation" className="overflow-x-auto no-scrollbar border-t border-stoneBorder/70 pt-2">
          <div className="flex items-center gap-1.5 min-w-max">
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`min-h-[44px] px-4 py-2 rounded-lg text-base font-medium whitespace-nowrap inline-flex items-center gap-2 ${
                    isActive
                      ? 'bg-tealBrand text-white font-semibold'
                      : 'text-inkSecondary hover:text-ink hover:bg-surfaceHover'
                  }`}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span
                      className={`px-2 py-0.5 rounded-full text-xs font-semibold tabular-nums ${
                        isActive
                          ? 'bg-white text-tealBrand'
                          : 'bg-[#FEF3C7] text-[#92400E]'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      </div>
    </header>
  );
}
