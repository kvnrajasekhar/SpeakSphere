import { apiClient, setCsrfToken, toApiError } from './client';

export async function fetchSession() {
  try {
    const { data } = await apiClient.get('/api/v1/auth/session', {
      skipUnauthorizedHandler: true,
    });
    if (data?.csrf_token) setCsrfToken(data.csrf_token);
    return data;
  } catch (err) {
    if (err?.response?.status === 401) return null;
    throw toApiError(err, 'Could not verify session');
  }
}

export async function fetchAuthConfig() {
  try {
    const { data } = await apiClient.get('/api/v1/auth/config', {
      skipUnauthorizedHandler: true,
    });
    return data;
  } catch {
    return null;
  }
}

export async function loginWithGoogle(credential) {
  try {
    const { data } = await apiClient.post('/api/v1/auth/google', { credential });
    if (data?.csrf_token) setCsrfToken(data.csrf_token);
    return data;
  } catch (err) {
    throw toApiError(err, 'Google sign-in failed');
  }
}

export async function loginWithDemo(username, password) {
  try {
    const { data } = await apiClient.post('/api/v1/auth/login', {
      username: username || 'demo',
      password: password || '',
    });
    if (data?.csrf_token) setCsrfToken(data.csrf_token);
    return data;
  } catch (err) {
    throw toApiError(err, 'Sign-in failed. Please verify credentials.');
  }
}

export async function onboardUser({ name, phone_number, business_name, preferred_language, script_preference }) {
  try {
    const { data } = await apiClient.post('/api/v1/auth/onboard', {
      name,
      phone_number,
      business_name,
      preferred_language,
      script_preference,
    });
    if (data?.csrf_token) setCsrfToken(data.csrf_token);
    return data;
  } catch (err) {
    throw toApiError(err, 'Failed to save merchant details');
  }
}

export async function logoutUser() {
  try {
    await apiClient.post('/api/v1/auth/logout', undefined, {
      skipUnauthorizedHandler: true,
    });
    setCsrfToken('');
  } catch (err) {
    if (err?.response?.status === 401) {
      setCsrfToken('');
      return;
    }
    throw toApiError(err, 'Sign-out failed. Please try again.');
  }
}

export async function updatePreferences({ preferred_language, script_preference }) {
  try {
    const { data } = await apiClient.post('/api/v1/auth/settings', {
      preferred_language,
      script_preference,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Could not save preferences');
  }
}

export async function fetchOnboarding() {
  try {
    const { data } = await apiClient.get('/api/v1/auth/onboarding', {
      skipUnauthorizedHandler: true,
    });
    if (data?.csrf_token) setCsrfToken(data.csrf_token);
    return data;
  } catch (err) {
    throw toApiError(err, 'Could not load onboarding');
  }
}

export async function saveOnboardingStep(step, value) {
  try {
    const { data } = await apiClient.post('/api/v1/auth/onboarding', { step, value });
    if (data?.csrf_token) setCsrfToken(data.csrf_token);
    return data;
  } catch (err) {
    throw toApiError(err, 'Could not save onboarding');
  }
}
