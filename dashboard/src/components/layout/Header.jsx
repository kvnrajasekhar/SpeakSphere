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
    { id: 'telemetry', label: t.nav.telemetry },
    { id: 'activity', label: t.nav.activity, count: pendingCount },
    { id: 'inventory', label: t.nav.inventory },
    { id: 'extract', label: t.nav.extract },
    { id: 'account', label: t.nav.account },
  ];

  const businessName = session?.business_name || t.defaultBusiness;
  const statusLabel = t.status[connectionState] || t.status.idle;
  const statusVariant = STATUS_VARIANTS[connectionState] || 'neutral';

  return (
    <header className="border-b border-stoneBorder bg-surface shrink-0">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2 lg:gap-4">
        {/* Brand + Business + Status */}
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandMark size={30} />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-semibold text-base text-ink tracking-tight whitespace-nowrap">
                  {t.appName}
                </span>
                <span className="hidden xl:inline text-inkSecondary text-xs">/</span>
                <span className="hidden xl:inline text-xs font-medium text-inkSecondary whitespace-nowrap">
                  {t.header.workspaceSubtitle}
                </span>
                <Badge variant={statusVariant}>{statusLabel}</Badge>
              </div>
              <p className="text-xs text-inkSecondary flex items-center gap-1 truncate">
                <Building2 className="w-3 h-3 shrink-0 text-tealBrand" aria-hidden="true" />
                <span className="font-medium text-ink truncate max-w-[160px] sm:max-w-[220px]">
                  {businessName}
                </span>
              </p>
            </div>
          </div>

          {/* Mobile-only right actions */}
          <div className="flex lg:hidden items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className="min-h-[44px] min-w-[44px] px-2.5 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink inline-flex items-center justify-center disabled:opacity-50 ss-btn-motion"
              title={t.header.refresh}
              aria-label={t.header.refresh}
            >
              <RefreshCw
                className={`w-4 h-4 text-tealBrand ${refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="min-h-[44px] min-w-[44px] px-2.5 rounded-lg border border-stoneBorder bg-surface hover:bg-[#FEF2F2] hover:border-[#FECACA] text-inkSecondary hover:text-[#B91C1C] inline-flex items-center justify-center ss-btn-motion"
              title={t.header.signOut}
              aria-label={t.header.signOut}
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs (Inline single-bar on lg+) */}
        <nav aria-label="Workspace navigation" className="overflow-x-auto no-scrollbar border-t lg:border-t-0 border-stoneBorder/70 pt-1.5 lg:pt-0">
          <div className="flex items-center gap-1 min-w-max">
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`min-h-[44px] lg:min-h-[40px] px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap inline-flex items-center gap-1.5 ss-btn-motion ${
                    isActive
                      ? 'bg-tealBrand text-white font-semibold'
                      : 'text-inkSecondary hover:text-ink hover:bg-surfaceHover'
                  }`}
                >
                  <span>{tab.label}</span>
                  {typeof tab.count === 'number' && tab.count > 0 && (
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-xs font-semibold tabular-nums ${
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

        {/* Desktop-only right actions */}
        <div className="hidden lg:flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium inline-flex items-center gap-1.5 disabled:opacity-50 ss-btn-motion"
            title={t.header.refresh}
            aria-label={t.header.refresh}
          >
            <RefreshCw
              className={`w-4 h-4 text-tealBrand ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span className="hidden xl:inline">{t.header.refresh}</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('account')}
            className="min-h-[40px] px-2.5 py-1 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover inline-flex items-center gap-2 ss-btn-motion"
            title={t.header.accountTitle}
          >
            {session?.picture ? (
              <img
                src={session.picture}
                alt={session.name || 'Account'}
                className="w-6 h-6 rounded-full border border-stoneBorder object-cover shrink-0"
                referrerPolicy="no-referrer"
              />
            ) : (
              <span className="w-6 h-6 rounded-full bg-tealBrand-tint text-tealBrand font-semibold text-xs flex items-center justify-center shrink-0">
                {(session?.name || session?.email || 'U')[0].toUpperCase()}
              </span>
            )}
            <span className="hidden xl:inline text-sm font-medium text-ink truncate max-w-[110px]">
              {session?.name || t.nav.account}
            </span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-stoneBorder bg-surface hover:bg-[#FEF2F2] hover:border-[#FECACA] hover:text-[#B91C1C] text-inkSecondary text-sm font-medium inline-flex items-center gap-1.5 ss-btn-motion"
            title={t.header.signOut}
          >
            <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span className="hidden xl:inline">{t.header.signOut}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
