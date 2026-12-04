import React, { useState, useEffect, useCallback } from 'react';
import { setOnUnauthorized } from './api/client';
import {
  fetchSession,
  fetchAuthConfig,
  loginWithGoogle,
  loginWithDemo,
  onboardUser,
  logoutUser,
  updatePreferences,
  fetchOnboarding,
  saveOnboardingStep,
} from './api/authApi';
import {
  fetchSummary,
  fetchInventory,
  fetchParties,
  fetchTransactions,
  fetchCandidates,
  confirmCandidate,
  cancelCandidate,
  clarifyCandidate,
  reviewCandidate,
} from './api/dashboardApi';

import Header from './components/layout/Header';
import Footer from './components/layout/Footer';
import AlertBanner from './components/common/AlertBanner';
import OnboardingJourney from './components/auth/OnboardingJourney';
import OnboardingModal from './components/auth/OnboardingModal';

import OverviewTab from './features/overview/OverviewTab';
import CandidatesTab from './features/candidates/CandidatesTab';
import TransactionsTab from './features/transactions/TransactionsTab';
import InventoryTab from './features/inventory/InventoryTab';
import ExtractorTab from './features/extractor/ExtractorTab';

export default function App() {
  const [session, setSession] = useState(null);
  const [loginError, setLoginError] = useState('');
  const [googleClientId, setGoogleClientId] = useState('');
  const [developmentLoginEnabled, setDevelopmentLoginEnabled] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [onboarding, setOnboarding] = useState(null);
  const [startupError, setStartupError] = useState(false);

  const [activeTab, setActiveTab] = useState('overview');
  const [summary, setSummary] = useState(null);
  const [inventory, setInventory] = useState([]);
  const [parties, setParties] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [candidates, setCandidates] = useState([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [actionMessage, setActionMessage] = useState(null);

  const MERCHANT_ID = session?.merchant_id || '';

  // Handle automatic 401 unauthorization
  useEffect(() => {
    setOnUnauthorized(() => {
      setSession(null);
      setOnboarding(null);
      fetchOnboarding().then(setOnboarding).catch(() => setStartupError(true));
    });
  }, []);

  // Initialize session & auth config on mount
  useEffect(() => {
    fetchSession()
      .then((data) => {
        if (data) setSession(data);
        return fetchOnboarding().then(setOnboarding);
      })
      .catch(() => setStartupError(true))
      .finally(() => setLoading(false));

    fetchAuthConfig()
      .then((cfg) => {
        if (cfg?.google_client_id) setGoogleClientId(cfg.google_client_id);
        setDevelopmentLoginEnabled(Boolean(cfg?.development_login_enabled));
      })
      .catch(console.error);
  }, []);

  // Google OAuth Login handler
  const handleGoogleLogin = async (credential) => {
    try {
      setLoginError('');
      const userSession = await loginWithGoogle(credential);
      const progress = await fetchOnboarding();
      setSession(userSession);
      setOnboarding(progress);
    } catch (err) {
      setLoginError(err.message || 'Google sign-in failed');
    }
  };

  // Demo Login handler
  const handleDemoLogin = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      setLoginError('');
      const userSession = await loginWithDemo(
        form.get('username') || 'demo',
        form.get('password') || ''
      );
      setSession(userSession);
    } catch (err) {
      setLoginError(err.message || 'Sign-in failed. Please verify credentials.');
    }
  };

  // Onboarding completion handler
  const handleOnboardComplete = async (profileData) => {
    const updated = session.auth_provider === 'development'
      ? { ...session, ...await updatePreferences(profileData) }
      : await onboardUser(profileData);
    setSession(updated);
    setShowProfileModal(false);
    setActionMessage({
      type: 'success',
      text: `Merchant setup complete! Welcome ${updated.business_name} to SpeakSphere.`,
    });
    // Trigger initial fetch immediately
    if (updated.merchant_id) {
      fetchDashboardData(updated.merchant_id);
    }
  };

  const handleOnboardingStep = async (step, value) => {
    const progress = await saveOnboardingStep(step, value);
    setOnboarding(progress);
    if (progress.session) setSession(progress.session);
  };

  // Logout handler
  const handleLogout = async () => {
    try { await logoutUser(); }
    catch (err) {
      setActionMessage({ type: 'error', text: err.message });
      setLoginError(err.message);
      return;
    }
    setSession(null);
    setOnboarding(null);
    try { setOnboarding(await fetchOnboarding()); }
    catch { setStartupError(true); }
    setShowProfileModal(false);
    setSummary(null);
    setInventory([]);
    setParties([]);
    setTransactions([]);
    setCandidates([]);
  };

  // Fetch all dashboard data for the active merchant
  const fetchDashboardData = useCallback(async (merchantId) => {
    const targetId = merchantId || MERCHANT_ID;
    if (!targetId) return;

    try {
      setRefreshing(true);
      const [sum, inv, part, txns, cands] = await Promise.all([
        fetchSummary(targetId),
        fetchInventory(targetId),
        fetchParties(targetId),
        fetchTransactions(targetId),
        fetchCandidates(targetId),
      ]);

      if (sum) setSummary(sum);
      if (inv) setInventory(inv);
      if (part) setParties(part);
      if (txns) setTransactions(txns);
      if (cands) setCandidates(cands);
    } catch (err) {
      console.error('Dashboard fetch error:', err);
    } finally {
      setRefreshing(false);
    }
  }, [MERCHANT_ID]);

  // Polling effect every 8 seconds
  useEffect(() => {
    if (!session || session.needs_onboarding || !MERCHANT_ID) return;
    fetchDashboardData(MERCHANT_ID);
    const interval = setInterval(() => fetchDashboardData(MERCHANT_ID), 8000);
    return () => clearInterval(interval);
  }, [session, MERCHANT_ID, fetchDashboardData]);

  // Candidate Actions
  const handleConfirmCandidate = async (candidateId) => {
    try {
      const data = await confirmCandidate(MERCHANT_ID, candidateId);
      setActionMessage({
        type: 'success',
        text: `Transaction committed! Txn ID: ${data.txn_id}`,
      });
      fetchDashboardData();
    } catch (e) {
      setActionMessage({
        type: 'error',
        text: `Commit failed: ${e.message}`,
      });
    }
  };

  const handleCancelCandidate = async (candidateId) => {
    try {
      await cancelCandidate(MERCHANT_ID, candidateId);
      setActionMessage({
        type: 'info',
        text: 'Candidate marked as CANCELLED.',
      });
      fetchDashboardData();
    } catch (e) {
      setActionMessage({ type: 'error', text: e.message });
    }
  };

  const handleClarifyCandidate = async (candidateId, answer, revision) => {
    try {
      const data = await clarifyCandidate(candidateId, answer, revision);
      setActionMessage({
        type: 'info',
        text: data.question || 'Reply saved. Review updated details before confirming.',
      });
      fetchDashboardData();
    } catch (e) {
      setActionMessage({ type: 'error', text: e.message });
    }
  };

  const handleReviewCandidate = async (candidateId, candidateFacts, note) => {
    try {
      const data = await reviewCandidate(candidateId, candidateFacts, note);
      setActionMessage({
        type: 'info',
        text: data.review_resolved
          ? 'Review saved. Check details and confirm.'
          : data.detail || 'Still requires review.',
      });
      fetchDashboardData();
    } catch (e) {
      setActionMessage({ type: 'error', text: e.message });
    }
  };

  if (loading || (!onboarding && !startupError)) {
    return <main className="min-h-screen bg-slate-950 text-slate-100 grid place-items-center"><p role="status">SpeakSphere…</p></main>;
  }

  if (startupError) {
    return <main className="min-h-screen bg-slate-950 text-slate-100 grid place-items-center p-5"><button onClick={() => window.location.reload()} className="p-4 rounded-lg border border-slate-700">Could not load SpeakSphere. Try again.</button></main>;
  }

  if (!session || session.needs_onboarding) {
    return (
      <OnboardingJourney
        progress={onboarding}
        session={session}
        onSave={handleOnboardingStep}
        onCancel={handleLogout}
        onGoogleLogin={handleGoogleLogin}
        googleClientId={googleClientId}
        developmentLoginEnabled={developmentLoginEnabled}
        onDemoLogin={handleDemoLogin}
        loginError={loginError}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans">
      {/* Post-OAuth Onboarding Modal or Settings Modal */}
      {showProfileModal && (
        <OnboardingModal
          session={session}
          onComplete={handleOnboardComplete}
          onCancel={() => setShowProfileModal(false)}
        />
      )}

      {/* Top Navigation */}
      <Header
        session={session}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        refreshing={refreshing}
        onRefresh={() => fetchDashboardData()}
        onLogout={handleLogout}
        onOpenProfile={() => setShowProfileModal(true)}
      />

      {/* Global Alert Notification Banner */}
      <AlertBanner
        actionMessage={actionMessage}
        onClose={() => setActionMessage(null)}
      />

      {/* Main Content View */}
      <main className="flex-1 p-3 sm:p-5 md:p-6 max-w-7xl w-full mx-auto space-y-4 sm:space-y-6">
        {activeTab === 'overview' && (
          <OverviewTab
            summary={summary}
            parties={parties}
            inventory={inventory}
            candidates={candidates}
            onConfirmCandidate={handleConfirmCandidate}
            onCancelCandidate={handleCancelCandidate}
            onClarifyCandidate={handleClarifyCandidate}
            onReviewCandidate={handleReviewCandidate}
          />
        )}

        {activeTab === 'candidates' && (
          <CandidatesTab
            candidates={candidates}
            onConfirmCandidate={handleConfirmCandidate}
          />
        )}

        {activeTab === 'transactions' && (
          <TransactionsTab transactions={transactions} />
        )}

        {activeTab === 'inventory' && (
          <InventoryTab inventory={inventory} />
        )}

        {activeTab === 'demo' && (
          <ExtractorTab
            session={session}
            merchantId={MERCHANT_ID}
            onExtractionSuccess={() => fetchDashboardData()}
            onNavigateTab={(tab) => setActiveTab(tab)}
          />
        )}
      </main>

      {/* Global Footer */}
      <Footer />
    </div>
  );
}
