import { apiFetch, setCsrfToken } from './client';

export async function fetchSession() {
  const res = await fetch('/api/v1/auth/session', { credentials: 'same-origin' });
  if (res.ok) {
    const data = await res.json();
    if (data.csrf_token) setCsrfToken(data.csrf_token);
    return data;
  }
  return null;
}

export async function fetchAuthConfig() {
  const res = await fetch('/api/v1/auth/config', { credentials: 'same-origin' });
  if (res.ok) return await res.json();
  return null;
}

export async function loginWithGoogle(credential) {
  const res = await fetch('/api/v1/auth/google', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || 'Google sign-in failed');
  }
  if (data.csrf_token) setCsrfToken(data.csrf_token);
  return data;
}

export async function loginWithDemo(username, password) {
  const res = await fetch('/api/v1/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: username || 'demo', password: password || '' }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || 'Sign-in failed. Please verify credentials.');
  }
  if (data.csrf_token) setCsrfToken(data.csrf_token);
  return data;
}

export async function onboardUser({ name, phone_number, business_name, preferred_language, script_preference }) {
  const res = await apiFetch('/api/v1/auth/onboard', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, phone_number, business_name, preferred_language, script_preference }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || 'Failed to complete profile onboarding');
  }
  if (data.csrf_token) setCsrfToken(data.csrf_token);
  return data;
}

export async function logoutUser() {
  const res = await apiFetch('/api/v1/auth/logout', { method: 'POST' });
  if (!res.ok && res.status !== 401) throw new Error('Sign-out failed. Please try again.');
  setCsrfToken('');
}

export async function updatePreferences({ preferred_language, script_preference }) {
  const res = await apiFetch('/api/v1/auth/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ preferred_language, script_preference }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || 'Could not save preferences');
  return data;
}

export async function fetchOnboarding() {
  const res = await fetch('/api/v1/auth/onboarding', { credentials: 'same-origin' });
  if (!res.ok) throw new Error('Could not load onboarding');
  const data = await res.json();
  setCsrfToken(data.csrf_token);
  return data;
}

export async function saveOnboardingStep(step, value) {
  const res = await apiFetch('/api/v1/auth/onboarding', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ step, value }),
  });
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(data.detail || 'Could not save onboarding');
    error.status = res.status;
    throw error;
  }
  setCsrfToken(data.csrf_token);
  return data;
}
