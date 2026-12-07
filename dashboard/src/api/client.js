import axios from 'axios';

let activeCsrfToken = '';
let onUnauthorizedCallback = null;

export function setCsrfToken(token) {
  activeCsrfToken = token || '';
}

export function getCsrfToken() {
  return activeCsrfToken;
}

export function setOnUnauthorized(callback) {
  onUnauthorizedCallback = callback;
}

export const apiClient = axios.create({
  withCredentials: true,
  timeout: 30000,
  headers: {
    Accept: 'application/json',
  },
});

apiClient.interceptors.request.use((config) => {
  if (activeCsrfToken) {
    config.headers = config.headers || {};
    config.headers['X-CSRF-Token'] = activeCsrfToken;
  }
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    if (status === 401 && !error?.config?.skipUnauthorizedHandler && onUnauthorizedCallback) {
      onUnauthorizedCallback();
    }
    return Promise.reject(error);
  }
);

export function toApiError(error, fallbackMessage = 'Request failed') {
  const detail = error?.response?.data?.detail;
  const message = detail?.message || (typeof detail === 'string' && detail.trim()
    ? detail
    : error?.message || fallbackMessage);
  const wrapped = new Error(message);
  wrapped.code = detail?.code;
  wrapped.choices = detail?.choices;
  if (error?.response?.status) {
    wrapped.status = error.response.status;
  }
  return wrapped;
}
