import React from 'react';
import { Building2, FileText, LogOut, Menu, RefreshCw } from 'lucide-react';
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
  mobilePreviewOpen = false,
  onToggleMobilePreview,
  mobileNavOpen = false,
  onToggleMobileNav,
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
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 py-2 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2 lg:gap-4">
        {/* Brand + Business + Status (Mobile top bar matches reference) */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto] lg:flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {/* Mobile-only Left Sidebar Toggle */}
            <button
              type="button"
              onClick={() => onToggleMobileNav?.(!mobileNavOpen)}
              aria-expanded={mobileNavOpen}
              aria-label={t.voice.menuLabel}
              className="lg:hidden min-h-[44px] min-w-[44px] -ml-1 rounded-xl text-ink hover:bg-surfaceHover inline-flex items-center justify-center ss-btn-motion"
            >
              <Menu className="w-5 h-5" aria-hidden="true" />
            </button>

            <span className="hidden sm:inline-flex"><BrandMark size={30} /></span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <span className="font-semibold text-sm sm:text-base text-ink tracking-tight truncate min-w-0">
                  {t.appName}
                </span>
                <span className="hidden xl:inline text-inkSecondary text-xs">/</span>
                <span className="hidden xl:inline text-xs font-medium text-inkSecondary whitespace-nowrap">
                  {t.header.workspaceSubtitle}
                </span>
                <span className="hidden lg:inline-flex"><Badge variant={statusVariant}>{statusLabel}</Badge></span>
              </div>
              <p className="text-xs text-inkSecondary flex items-center gap-1 truncate">
                <Building2 className="w-3 h-3 shrink-0 text-tealBrand" aria-hidden="true" />
                <span className="font-medium text-ink truncate max-w-[130px] sm:max-w-[220px]">
                  {businessName}
                </span>
              </p>
            </div>
          </div>

          {/* Mobile-only Right Trigger: Draft & Stock Pill */}
          <div className="flex lg:hidden items-center gap-1.5 min-w-0 max-w-[48vw]">
            <button
              type="button"
              onClick={() => {
                if (activeTab !== 'voice') {
                  setActiveTab('voice');
                  onToggleMobilePreview?.(true);
                } else {
                  onToggleMobilePreview?.(!mobilePreviewOpen);
                }
                onToggleMobileNav?.(false);
              }}
              aria-pressed={activeTab === 'voice' && mobilePreviewOpen}
              className={`min-h-[44px] min-w-0 max-w-full px-2.5 py-1.5 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 ss-btn-motion ${
                activeTab === 'voice' && mobilePreviewOpen
                  ? 'bg-tealBrand text-white border-tealBrand'
                  : pendingCount > 0
                  ? 'bg-[var(--status-warning-bg)] border-coralBrand ring-2 ring-coralBrand/60 text-ink'
                  : 'bg-surface border-stoneBorder text-ink hover:bg-surfaceHover'
              }`}
            >
              <FileText
                className={`w-4 h-4 ${
                  activeTab === 'voice' && mobilePreviewOpen ? 'text-white' : 'text-tealBrand'
                }`}
                aria-hidden="true"
              />
              <span className="min-w-0 break-words text-left">{t.voice.draftAndStock}</span>
              <span
                className={`min-w-[18px] h-[18px] px-1 rounded-full text-[11px] font-bold inline-flex items-center justify-center tabular-nums ${
                  pendingCount > 0
                    ? 'bg-coralBrand text-ink'
                    : activeTab === 'voice' && mobilePreviewOpen
                    ? 'bg-white/20 text-white'
                    : 'bg-surfaceMuted text-inkSecondary'
                }`}
              >
                {pendingCount}
              </span>
            </button>
          </div>
        </div>

        <div className="lg:hidden flex items-center min-w-0" role="status" aria-live="polite">
          <Badge variant={statusVariant}>{statusLabel}</Badge>
        </div>

        {/* Desktop Navigation Tabs (Inline single-bar on lg+) */}
        <nav aria-label="Workspace navigation" className="hidden lg:block overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1 min-w-max">
            {tabs.map((tab) => {
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={isActive ? 'page' : undefined}
                  className={`min-h-[40px] px-3 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap inline-flex items-center gap-1.5 ss-btn-motion ${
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
                          : 'bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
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
              className={`w-4 h-4 text-tealBrand ${refreshing ? 'animate-spin motion-reduce:animate-none' : ''}`}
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
            className="min-h-[40px] px-3 py-1.5 rounded-lg border border-stoneBorder bg-surface hover:bg-[var(--status-danger-bg)] hover:border-[var(--status-danger-border)] hover:text-[var(--status-danger)] text-inkSecondary text-sm font-medium inline-flex items-center gap-1.5 ss-btn-motion"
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
