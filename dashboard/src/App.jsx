import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { setOnUnauthorized } from './api/client';
import {
  fetchAuthConfig,
  fetchOnboarding,
  fetchSession,
  loginWithDemo,
  loginWithGoogle,
  logoutUser,
  onboardUser,
  saveOnboardingStep,
  updatePreferences,
} from './api/authApi';
import {
  adjustInventory,
  updateInventory,
  cancelCandidate,
  clarifyCandidate,
  confirmCandidate,
  fetchCandidates,
  fetchInventory,
  fetchParties,
  fetchSummary,
  fetchTransactions,
  reviewCandidate,
} from './api/dashboardApi';
import {
  approveOwnerException,
  cancelReversal,
  commitCandidateWorkflow,
  confirmReversal,
  fetchWorkflowRecovery,
  stageReversal,
  validateCandidateWorkflow,
} from './api/workflowApi';

import Header from './components/layout/Header';
import MobileSidebar from './components/layout/MobileSidebar';
import Footer from './components/layout/Footer';
import AlertBanner from './components/common/AlertBanner';
import LoadingSpinner from './components/common/LoadingSpinner';
import OnboardingFlow from './components/onboarding/OnboardingFlow';
import AccountSettingsView from './components/auth/AccountSettingsView';

import VoiceWorkspace from './features/voice/VoiceWorkspace';
import useLiveVoice from './features/voice/useLiveVoice';
import TelemetryTab from './features/telemetry/TelemetryTab';
import TransactionsTab from './features/transactions/TransactionsTab';
import InventoryTab from './features/inventory/InventoryTab';

import { tFor } from './i18n/translations';
import { normalizeLaunchLanguage } from './components/auth/onboardingCopy';

export default function App() {
  const [session, setSession] = useState(null);
  const [onboardingActive, setOnboardingActive] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [googleClientId, setGoogleClientId] = useState('');
  const [developmentLoginEnabled, setDevelopmentLoginEnabled] = useState(false);
  const [onboarding, setOnboarding] = useState(null);
  const [stagingToast, setStagingToast] = useState(null);
  const seenStagedKeysRef = useRef(new Set());
  const hasLoadedCandidatesRef = useRef(false);
  const toastTimerRef = useRef(null);
  const [startupError, setStartupError] = useState(false);

  const [activeTab, setActiveTab] = useState('voice');
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [summary, setSummary] = useState(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [inventory, setInventory] = useState([]);
  const [parties, setParties] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [txnHasMore, setTxnHasMore] = useState(false);
  const [loadingMoreTxns, setLoadingMoreTxns] = useState(false);
  const txnSearchRef = useRef('');
  const txnLimitRef = useRef(50);
  const txnEpochRef = useRef(0);
  const [candidates, setCandidates] = useState([]);
  const [selectedCandidateId, setSelectedCandidateId] = useState('');
  const [validationByCandidate, setValidationByCandidate] = useState({});
  const [savedReceipt, setSavedReceipt] = useState(null);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [actionMessage, setActionMessage] = useState(null);

  // Stable request_id per (candidate_id, revision) for idempotent commit retries
  const commitIntentIdsRef = useRef(new Map());
  const candidateActionsRef = useRef(new Map());
  const [candidateActions, setCandidateActions] = useState(new Map());
  const lockCandidate = (id) => {
    if (candidateActionsRef.current.has(id)) return false;
    candidateActionsRef.current.set(id, 'submitting');
    setCandidateActions(new Map(candidateActionsRef.current));
    return true;
  };
  const finishCandidate = (id, status) => {
    if (status) candidateActionsRef.current.set(id, status);
    else candidateActionsRef.current.delete(id);
    setCandidateActions(new Map(candidateActionsRef.current));
  };

  const MERCHANT_ID = session?.merchant_id || '';
  const activeLanguage = normalizeLaunchLanguage(
    session?.preferred_language || onboarding?.preferred_language || 'en'
  );
  const t = tFor(activeLanguage);

  useEffect(() => {
    document.documentElement.lang = activeLanguage;
  }, [activeLanguage]);

  useEffect(() => {
    setOnUnauthorized(() => {
      setSession(null);
      setOnboarding(null);
      fetchOnboarding().then(setOnboarding).catch(() => setStartupError(true));
    });
  }, []);

  useEffect(() => {
    fetchSession()
      .then((data) => {
        if (data) {
          setSession(data);
          if (!data.needs_onboarding) {
            window.history.replaceState(null, '', '/workspace');
            return;
          }
        }
        return fetchOnboarding().then(setOnboarding);
      })
      .catch(() => setStartupError(true))
      .finally(() => setLoading(false));

    fetchAuthConfig()
      .then((cfg) => {
        if (cfg?.google_client_id) setGoogleClientId(cfg.google_client_id);
        setDevelopmentLoginEnabled(Boolean(cfg?.development_login_enabled));
      })
      .catch(() => {});
  }, []);

  const fetchDashboardData = useCallback(async (merchantId) => {
    const targetId = merchantId || MERCHANT_ID;
    if (!targetId) return;

    const startEpoch = txnEpochRef.current;
    try {
      setRefreshing(true);
      const results = await Promise.allSettled([
        fetchSummary(targetId),
        fetchInventory(targetId),
        fetchParties(targetId),
        fetchTransactions(targetId, {
          limit: Math.min(100, txnLimitRef.current),
          offset: 0,
          search: txnSearchRef.current,
        }),
        fetchCandidates(targetId),
      ]);
      const [sumRes, invRes, partRes, txnsRes, candsRes] = results;

      if (sumRes.status === 'fulfilled' && sumRes.value) setSummary(sumRes.value);
      if (invRes.status === 'fulfilled' && invRes.value) setInventory(invRes.value);
      if (partRes.status === 'fulfilled' && partRes.value) setParties(partRes.value);
      if (txnsRes.status === 'fulfilled' && txnsRes.value && txnEpochRef.current === startEpoch) {
        setTransactions((prev) => {
          if (txnLimitRef.current <= 100 || prev.length <= 100) return txnsRes.value;
          const seen = new Set(txnsRes.value.map((r) => r.txn_id));
          return [...txnsRes.value, ...prev.filter((r) => !seen.has(r.txn_id))];
        });
        if (txnLimitRef.current <= 100) {
          setTxnHasMore(txnsRes.value.length >= Math.min(100, txnLimitRef.current));
        }
      }
      if (candsRes.status === 'fulfilled' && candsRes.value) {
        const mapped = candsRes.value.map((c) => {
          const status = candidateActionsRef.current.get(c.candidate_id);
          return ['POSTED', 'CANCELLED'].includes(status) ? { ...c, posting_status: status } : c;
        });
        setCandidates(mapped);
        const stagedStatuses = new Set(['PENDING_CONFIRMATION', 'NEEDS_REVIEW', 'STAGED', 'PENDING']);
        if (!hasLoadedCandidatesRef.current) {
          mapped.forEach((c) => {
            if (stagedStatuses.has(c.posting_status)) {
              seenStagedKeysRef.current.add(`${c.candidate_id}:${c.revision || c.snapshot_sha256 || c.posting_status}`);
            }
          });
          hasLoadedCandidatesRef.current = true;
        } else {
          const newlyStaged = mapped.find((c) => {
            const key = `${c.candidate_id}:${c.revision || c.snapshot_sha256 || c.posting_status}`;
            return stagedStatuses.has(c.posting_status) && !seenStagedKeysRef.current.has(key);
          });
          if (newlyStaged) {
            triggerStagingToast(newlyStaged);
          }
        }
      }
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) {
        setActionMessage({
          type: 'error',
          text: failed.reason?.message || 'Unable to refresh dashboard data. Tap Refresh to retry.',
        });
      }
    } finally {
      setRefreshing(false);
      setDataVersion((version) => version + 1);
    }
  }, [MERCHANT_ID]);

  const handleLoadMoreTransactions = useCallback(async (search = '') => {
    if (!MERCHANT_ID || loadingMoreTxns) return;
    setLoadingMoreTxns(true);
    txnEpochRef.current += 1;
    try {
      const older = await fetchTransactions(MERCHANT_ID, {
        limit: 50,
        offset: transactions.length,
        search,
      });
      setTransactions((prev) => {
        const seen = new Set(prev.map((row) => row.txn_id));
        const next = [...prev, ...older.filter((row) => !seen.has(row.txn_id))];
        txnLimitRef.current = Math.max(50, next.length);
        return next;
      });
      setTxnHasMore(older.length >= 50);
    } catch (err) {
      setActionMessage({ type: 'error', text: err.message || 'Unable to load older transactions.' });
    } finally {
      setLoadingMoreTxns(false);
    }
  }, [MERCHANT_ID, loadingMoreTxns, transactions.length]);

  const handleSearchTransactions = useCallback(async (search = '') => {
    if (!MERCHANT_ID) return;
    txnSearchRef.current = search;
    txnLimitRef.current = 50;
    const reqEpoch = ++txnEpochRef.current;
    try {
      const rows = await fetchTransactions(MERCHANT_ID, { limit: 50, offset: 0, search });
      if (txnEpochRef.current === reqEpoch) {
        setTransactions(rows);
        setTxnHasMore(rows.length >= 50);
      }
    } catch (err) {
      setActionMessage({ type: 'error', text: err.message || 'Unable to search transactions.' });
    }
  }, [MERCHANT_ID]);

  // A search left in Activity must not hide the sale that was just saved.
  useEffect(() => {
    if (activeTab !== 'activity' && txnSearchRef.current) handleSearchTransactions('');
  }, [activeTab, handleSearchTransactions]);

  const reconcileWorkflowState = useCallback(async () => {
    if (!MERCHANT_ID) return;
    try {
      const recovered = await fetchWorkflowRecovery();
      if (Array.isArray(recovered?.transactions)) {
        setTransactions(recovered.transactions);
      }
      await fetchDashboardData(MERCHANT_ID);
    } catch {
      await fetchDashboardData(MERCHANT_ID);
    }
  }, [MERCHANT_ID, fetchDashboardData]);

  const triggerStagingToast = useCallback((cand) => {
    if (!cand?.candidate_id) return;
    const key = `${cand.candidate_id}:${cand.revision || cand.snapshot_sha256 || cand.posting_status || 'STAGED'}`;
    if (seenStagedKeysRef.current.has(key)) return;
    seenStagedKeysRef.current.add(key);

    const snap = cand.extracted_snapshot || {};
    const party = snap.customer_name || snap.party_name || '';
    const firstItem = Array.isArray(snap.items) ? snap.items[0] : null;
    const itemText = firstItem
      ? `${firstItem.quantity ?? ''} ${firstItem.item_name || ''}`.trim()
      : '';
    const amount = Number(snap.total_amount ?? 0);
    const summary =
      [itemText || party, amount > 0 ? `₹${amount.toLocaleString('en-IN')}` : '']
        .filter(Boolean)
        .join(' · ') || t.activity.pendingSection;

    setStagingToast({ candidateId: cand.candidate_id, summary });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setStagingToast(null);
    }, 8000);
  }, [t.activity.pendingSection]);

  const handleCandidateEvent = useCallback((event) => {
    if (event.type === 'candidate.updated') {
      setSelectedCandidateId(event.candidate_id || '');
      setSavedReceipt(null);
      const effectiveStatus = ['POSTED', 'CANCELLED'].includes(candidateActionsRef.current.get(event.candidate_id))
        ? candidateActionsRef.current.get(event.candidate_id)
        : event.status;
      if (['PENDING_CONFIRMATION', 'NEEDS_REVIEW', 'STAGED', 'PENDING'].includes(effectiveStatus)) {
        triggerStagingToast({
          candidate_id: event.candidate_id,
          revision: event.revision,
          posting_status: effectiveStatus,
          extracted_snapshot: event.candidate,
        });
      }
      setCandidates((prev) => {
        const nextRow = {
          candidate_id: event.candidate_id,
          revision: event.revision,
          snapshot_sha256: event.revision,
          posting_status: ['POSTED', 'CANCELLED'].includes(candidateActionsRef.current.get(event.candidate_id))
            ? candidateActionsRef.current.get(event.candidate_id) : event.status,
          extracted_snapshot: event.candidate,
          validation_status: event.candidate?.validation_status,
          validation_warnings: event.candidate?.validation_warnings,
          stock_warnings: event.stock_warnings || [],
        };
        const exists = prev.some((c) => c.candidate_id === event.candidate_id);
        return exists
          ? prev.map((c) => (c.candidate_id === event.candidate_id ? { ...c, ...nextRow } : c))
          : [nextRow, ...prev];
      });
    } else if (event.type === 'inventory.updated') {
      setInventory((prev) => prev.map((item) => item.variant_id === event.item.variant_id ? event.item : item));
    } else if (event.type === 'candidate.validation') {
      setCandidates((prev) => prev.map((row) => row.candidate_id === event.candidate_id
        && (row.revision || row.snapshot_sha256) === event.revision
        ? { ...row, stock_warnings: event.stock_warnings || [] } : row));
      setValidationByCandidate((prev) => ({
        ...prev,
        [event.candidate_id]: event,
      }));
    }
  }, []);

  const handleCandidateResult = useCallback((msg) => {
    if (msg.error) {
      setActionMessage({ type: 'error', text: t.review.statusNeedsReview });
      reconcileWorkflowState();
      return;
    }
    const result = msg.result || {};
    if (result.transaction_id) {
      setSavedReceipt({
        transactionId: result.transaction_id,
        totalAmount: result.total_amount ?? null,
        partyName: result.party_name || '',
      });
      setActionMessage({
        type: 'success',
        text: t.review.statusSaved,
      });
    }
    fetchDashboardData();
  }, [fetchDashboardData, reconcileWorkflowState, t.review.statusNeedsReview, t.review.statusSaved]);

  const live = useLiveVoice({
    enabled: Boolean(session && !session.needs_onboarding && MERCHANT_ID && !onboardingActive),
    merchantId: MERCHANT_ID,
    onCandidateEvent: handleCandidateEvent,
    onCandidateResult: handleCandidateResult,
    onRecoveryNeeded: reconcileWorkflowState,
  });

  useEffect(() => {
    if (!session || session.needs_onboarding || !MERCHANT_ID || onboardingActive) return;
    fetchDashboardData(MERCHANT_ID);
    const interval = setInterval(() => fetchDashboardData(MERCHANT_ID), 12000);
    return () => clearInterval(interval);
  }, [session, MERCHANT_ID, fetchDashboardData, onboardingActive]);

  // The chat step that waits for a confirmation shows what happened to its draft.
  const { settleDraft } = live;
  useEffect(() => {
    candidateActions.forEach((status, id) => {
      if (status === 'POSTED') settleDraft(id, 'saved');
      if (status === 'CANCELLED') settleDraft(id, 'cancelled');
    });
  }, [candidateActions, settleDraft]);

  const handleGoogleLogin = async (credential) => {
    try {
      setLoginError('');
      const userSession = await loginWithGoogle(credential);
      const progress = await fetchOnboarding();
      setOnboardingActive(Boolean(userSession.needs_onboarding));
      setSession(userSession);
      setOnboarding(progress);
      if (!userSession.needs_onboarding) window.history.replaceState(null, '', '/workspace');
      return userSession;
    } catch (err) {
      setLoginError(err.message || 'Google sign-in failed');
      throw err;
    }
  };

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
      setOnboardingActive(Boolean(userSession.needs_onboarding));
      if (!userSession.needs_onboarding) window.history.replaceState(null, '', '/workspace');
    } catch (err) {
      setLoginError(err.message || 'Sign-in failed. Please verify credentials.');
    }
  };

  const handleOnboardingStep = async (step, value) => {
    const progress = await saveOnboardingStep(step, value);
    setOnboarding(progress);
    if (progress.session) setSession(progress.session);
  };

  const handleSaveProfile = async (profileData) => {
    const updated = await onboardUser(profileData);
    setSession(updated);
    setActionMessage({ type: 'success', text: t.account.savedSuccess });
  };

  const handleSavePreferences = async (prefs) => {
    const updated = await updatePreferences(prefs);
    if (updated.preferred_language !== session?.preferred_language || updated.script_preference !== session?.script_preference) {
      live.endSession();
    }
    setSession((prev) => (prev ? { ...prev, ...updated } : prev));
    setActionMessage({ type: 'success', text: tFor(normalizeLaunchLanguage(updated.preferred_language)).account.savedSuccess });
  };

  const handleLogout = async () => {
    live.endSession();
    try {
      await logoutUser();
    } catch (err) {
      setActionMessage({ type: 'error', text: err.message });
      setLoginError(err.message);
      return;
    }
    live.clearChat();
    setSession(null);
    setOnboardingActive(false);
    setOnboarding(null);
    try {
      setOnboarding(await fetchOnboarding());
    } catch {
      setStartupError(true);
    }
    setSummary(null);
    setInventory([]);
    setParties([]);
    setTransactions([]);
    setCandidates([]);
    setSavedReceipt(null);
    setValidationByCandidate({});
    setActiveTab('voice');
  };

  const getStableRequestId = (candidateId, revision) => {
    const key = `${candidateId}:${revision || 'latest'}`;
    if (!commitIntentIdsRef.current.has(key)) {
      commitIntentIdsRef.current.set(key, crypto.randomUUID());
    }
    return commitIntentIdsRef.current.get(key);
  };

  const handleConfirmSale = async (candidate) => {
    if (!lockCandidate(candidate.candidateId)) return;
    const requestId = getStableRequestId(candidate.candidateId, candidate.revision);
    try {
      let result;
      if (candidate.revision && /^[a-f0-9]{64}$/.test(candidate.revision)) {
        try {
          const val = await validateCandidateWorkflow(candidate.candidateId, candidate.revision);
          setValidationByCandidate((prev) => ({ ...prev, [candidate.candidateId]: val }));
          setCandidates((prev) => prev.map((row) => row.candidate_id === candidate.candidateId
            ? { ...row, stock_warnings: val.stock_warnings || [] } : row));
          if (val.stock_warnings?.some((warning) => warning.blocked)) {
            setActionMessage({ type: 'error', text: val.stock_warnings.map((warning) => warning.message).join(' ') });
            return;
          }
          const warningKey = (warnings) => JSON.stringify((warnings || []).map((warning) =>
            [warning.variant_id, String(warning.available), String(warning.requested), String(warning.projected)]));
          if (val.stock_warnings?.length && warningKey(val.stock_warnings) !== warningKey(candidate.stockWarnings)) {
            setActionMessage({ type: 'info', text: val.stock_warnings.map((warning) => warning.message).join(' ') });
            return;
          }
          if (val.status === 'REQUIRES_OWNER_APPROVAL') {
            setActionMessage({ type: 'info', text: t.review.policyTitle });
            return;
          }
          result = await commitCandidateWorkflow(candidate.candidateId, candidate.revision, requestId);
        } catch (workflowErr) {
          if (workflowErr.status === 503) {
            setActionMessage({ type: 'info', text: t.voice.errors.checkingSaved });
            await reconcileWorkflowState();
            return;
          }
          throw workflowErr;
        }
      } else {
        result = await confirmCandidate(MERCHANT_ID, candidate.candidateId, candidate.revision, requestId);
      }

      finishCandidate(candidate.candidateId, 'POSTED');
      const txnId = result.transaction_id || result.txn_id;
      const isInventory = ['stock_added', 'stock_adjustment'].includes(
        candidate.snapshot?.transaction_type
      ) || result.intent === 'PRODUCTION_LOG';
      setCandidates((prev) =>
        prev.map((c) =>
          c.candidate_id === candidate.candidateId
            ? { ...c, posting_status: 'POSTED' }
            : c
        )
      );
      setSavedReceipt({
        candidateId: candidate.candidateId,
        revision: candidate.revision,
        requestId,
        transactionId: txnId,
        isInventory,
        itemSummary: (candidate.snapshot?.items || [])
          .map((it) => `${it.quantity} ${it.unit || ''} ${it.item_name}`.trim())
          .join(', '),
        totalAmount: isInventory ? null : candidate.snapshot?.total_amount ?? null,
        partyName: candidate.snapshot?.buyer_name || candidate.snapshot?.party_name || '',
        negativeStock: Object.values(result.inventory_balance || {}).filter((quantity) => Number(quantity) < 0),
      });
      setActionMessage({
        type: 'success',
        text: isInventory ? t.activity.statusStockAdded : t.review.statusSaved,
      });
      await fetchDashboardData();
    } catch (e) {
      setActionMessage({ type: 'error', text: e.message });
      await reconcileWorkflowState();
    } finally {
      if (candidateActionsRef.current.get(candidate.candidateId) === 'submitting') finishCandidate(candidate.candidateId);
    }
  };

  const handleApproveException = async (candidateId, revision, policyDigest) => {
    try {
      const updated = await approveOwnerException(candidateId, revision, policyDigest);
      setValidationByCandidate((prev) => ({ ...prev, [candidateId]: updated }));
      setActionMessage({ type: 'success', text: t.review.statusReady });
    } catch (e) {
      setActionMessage({ type: 'error', text: e.message });
      await reconcileWorkflowState();
    }
  };

  const handleCancelDraft = async (candidate) => {
    if (!lockCandidate(candidate.candidateId)) return;
    const revision = candidate.revision || candidate.snapshot_sha256;
    const requestId = getStableRequestId(candidate.candidateId, revision || 'cancel');
    try {
      await cancelCandidate(MERCHANT_ID, candidate.candidateId, revision, requestId);
      finishCandidate(candidate.candidateId, 'CANCELLED');
      setCandidates((prev) => prev.map((c) => c.candidate_id === candidate.candidateId ? { ...c, posting_status: 'CANCELLED' } : c));
      setActionMessage({ type: 'info', text: t.review.statusCancelled });
      await fetchDashboardData();
    } catch (e) {
      setActionMessage({ type: 'error', text: e.message });
      if (e.status === 409) {
        await fetchDashboardData();
      }
    } finally {
      if (candidateActionsRef.current.get(candidate.candidateId) === 'submitting') finishCandidate(candidate.candidateId);
    }
  };

  const handleClarifyCandidate = async (candidateId, answer, revision) => {
    try {
      const data = await clarifyCandidate(candidateId, answer, revision);
      setActionMessage({
        type: 'info',
        text: data.question || t.review.statusReady,
      });
      await fetchDashboardData();
    } catch (e) {
      setActionMessage({ type: 'error', text: e.message });
      if (e.status === 409) {
        await fetchDashboardData();
      }
    }
  };

  const handleReviewCandidate = async (candidateId, candidateFacts, note, revision) => {
    try {
      const data = await reviewCandidate(candidateId, candidateFacts, note, revision);
      setActionMessage({
        type: 'info',
        text: data.review_resolved ? t.review.statusReady : data.detail || t.review.statusNeedsReview,
      });
      await fetchDashboardData();
    } catch (e) {
      setActionMessage({ type: 'error', text: e.message });
      if (e.status === 409) {
        await fetchDashboardData();
      }
    }
  };

  if (loading || (!onboarding && !startupError && (!session || session.needs_onboarding))) {
    return (
      <main className="min-h-screen bg-canvas text-ink grid place-items-center p-6">
        <LoadingSpinner size="lg" text="SpeakSphere…" />
      </main>
    );
  }

  if (startupError) {
    return (
      <main className="min-h-screen bg-canvas text-ink grid place-items-center p-6">
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="min-h-[48px] px-5 py-3 rounded-xl border border-stoneBorder-strong bg-surface hover:bg-surfaceHover text-base font-medium text-ink"
        >
          Could not load SpeakSphere. Try again.
        </button>
      </main>
    );
  }

  if (!session || session.needs_onboarding || onboardingActive) {
    return (
      <OnboardingFlow
        progress={onboarding}
        session={session}
        onSave={handleOnboardingStep}
        onPersistProfile={async (profile) => {
          const updated = await onboardUser(profile);
          setOnboardingActive(true);
          setSession(updated);
          return updated;
        }}
        onComplete={() => {
          setOnboardingActive(false);
          window.history.replaceState(null, '', '/workspace');
          setActiveTab('voice');
        }}
        onCancel={handleLogout}
        onGoogleLogin={handleGoogleLogin}
        googleClientId={googleClientId}
        developmentLoginEnabled={developmentLoginEnabled}
        onDemoLogin={handleDemoLogin}
        loginError={loginError}
      />
    );
  }

  const pendingCount = candidates.filter(
    (c) => ['PENDING_CONFIRMATION', 'NEEDS_REVIEW'].includes(c.posting_status)
  ).length;

  const isVoiceTab = activeTab === 'voice';

  return (
    <div
      className={`${isVoiceTab || mobileNavOpen ? 'h-dvh overflow-hidden' : 'min-h-screen lg:h-dvh lg:overflow-hidden'} bg-canvas text-ink flex flex-row lg:flex-col font-sans`}
      lang={activeLanguage}
    >
      <MobileSidebar
        open={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        session={session}
        activeTab={activeTab}
        onSelectTab={(tabId) => {
          setActiveTab(tabId);
          if (tabId !== 'voice') setMobilePreviewOpen(false);
        }}
        onRefresh={() => fetchDashboardData()}
        refreshing={refreshing}
        onLogout={handleLogout}
        pendingCount={pendingCount}
        inventoryCount={inventory.length}
        latencyMs={live.latency.status === 'measured' ? live.latency.latencyMs : null}
        t={t}
      />

      <div className={`${mobileNavOpen ? 'hidden lg:flex' : 'flex'} flex-1 min-w-0 flex-col h-full overflow-hidden`}>
      <Header
        session={session}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        refreshing={refreshing}
        onRefresh={() => fetchDashboardData()}
        onLogout={handleLogout}
        connectionState={live.connectionState}
        pendingCount={pendingCount}
        mobilePreviewOpen={mobilePreviewOpen}
        onToggleMobilePreview={setMobilePreviewOpen}
        mobileNavOpen={mobileNavOpen}
        onToggleMobileNav={setMobileNavOpen}
        t={t}
      />

      <AlertBanner
        actionMessage={actionMessage}
        onClose={() => setActionMessage(null)}
      />

      <main className={`flex-1 min-h-0 w-full max-w-[1440px] mx-auto px-3 sm:px-6 ${isVoiceTab ? 'py-2 sm:py-3' : 'py-3'} flex flex-col`}>
        <div
          key={activeTab}
          className={`ss-page-transition flex-1 min-h-0 ${
            isVoiceTab ? 'flex flex-col' : 'overflow-y-auto pr-0.5'
          }`}
        >
          {activeTab === 'voice' && (
            <VoiceWorkspace
              candidateActions={candidateActions}
              live={live}
              inventory={inventory}
              candidates={candidates}
              parties={parties}
              transactions={transactions}
              selectedCandidateId={selectedCandidateId}
              onSelectCandidate={setSelectedCandidateId}
              validationByCandidate={validationByCandidate}
              savedReceipt={savedReceipt}
              onClearSavedReceipt={() => setSavedReceipt(null)}
              onInvoiceCreated={() => fetchDashboardData()}
              getRequestId={getStableRequestId}
              onApproveException={handleApproveException}
              onConfirmSale={handleConfirmSale}
              onCancelDraft={handleCancelDraft}
              onClarifyCandidate={handleClarifyCandidate}
              onReviewCandidate={handleReviewCandidate}
              mobilePreviewOpen={mobilePreviewOpen}
              onToggleMobilePreview={setMobilePreviewOpen}
              language={activeLanguage}
              t={t}
            />
          )}

          {activeTab === 'telemetry' && (
            <TelemetryTab
              live={live}
              summary={summary}
              pendingCount={pendingCount}
              language={activeLanguage}
              t={t}
            />
          )}

          {activeTab === 'activity' && (
            <TransactionsTab
              dataVersion={dataVersion}
              transactions={transactions}
              candidates={candidates}
              parties={parties}
              onDataChanged={() => fetchDashboardData()}
              validationByCandidate={validationByCandidate}
              onApproveException={handleApproveException}
              onCancelDraft={handleCancelDraft}
              onOpenVoiceReview={(candId) => {
                if (candId) {
                  setSelectedCandidateId(candId);
                  setSavedReceipt(null);
                }
                setActiveTab('voice');
              }}
              onStageReversal={stageReversal}
              onConfirmReversal={async (cid, rev, reqId) => {
                const res = await confirmReversal(cid, rev, reqId);
                setActionMessage({
                  type: 'success',
                  text: t.activity.statusReversed,
                });
                await fetchDashboardData();
              }}
              onCancelReversal={cancelReversal}
              hasMoreTransactions={txnHasMore}
              loadingMoreTransactions={loadingMoreTxns}
              onLoadMoreTransactions={handleLoadMoreTransactions}
              onSearchTransactions={handleSearchTransactions}
              language={activeLanguage}
              t={t}
            />
          )}

          {activeTab === 'inventory' && (
            <InventoryTab
              inventory={inventory}
              onOpenVoice={() => setActiveTab('voice')}
              onAdjustInventory={async (payload) => {
                await adjustInventory(payload);
                setActionMessage({ type: 'success', text: 'Inventory updated' });
                await fetchDashboardData();
              }}
              onUpdateInventory={async (variantId, payload) => {
                try {
                  const item = await updateInventory(variantId, payload);
                  await fetchDashboardData();
                  setActionMessage({ type: 'success', text: 'Inventory details saved' });
                  return item;
                } catch (error) {
                  if (error.status === 409) await fetchDashboardData();
                  throw error;
                }
              }}
              language={activeLanguage}
              t={t}
            />
          )}

          {activeTab === 'account' && (
            <AccountSettingsView
              session={session}
              onSaveProfile={handleSaveProfile}
              onSavePreferences={handleSavePreferences}
              onLogout={handleLogout}
              t={t}
            />
          )}
        </div>
      </main>

      <div className={isVoiceTab ? 'hidden lg:block' : ''}>
        <Footer t={t} />
      </div>

      {stagingToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 left-3 right-3 lg:bottom-6 lg:left-auto lg:right-6 lg:max-w-md z-50 bg-ink text-white rounded-xl shadow-lg border border-tealBrand/40 px-4 py-3 flex items-center justify-between gap-3"
        >
          <div className="min-w-0">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[#5EEAD4]">
              {t.voice?.stagedToastTitle || 'Staged for review'}
            </div>
            <div className="text-sm font-medium truncate mt-0.5">
              {stagingToast.summary}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setSelectedCandidateId(stagingToast.candidateId);
                setSavedReceipt(null);
                setActiveTab('voice');
                setMobilePreviewOpen(true);
                setStagingToast(null);
              }}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-coralBrand hover:bg-coralBrand-hover text-white text-xs font-semibold transition-colors"
            >
              {t.voice?.toastReviewBtn || 'Review'}
            </button>
            <button
              type="button"
              onClick={() => setStagingToast(null)}
              aria-label={t.voice?.dismissCue || 'Dismiss'}
              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-white/70 hover:text-white hover:bg-white/10"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
