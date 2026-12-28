import { apiClient, toApiError } from './client';

export async function fetchSummary(merchantId) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/summary', {
      params: { merchant_id: merchantId },
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Unable to load business summary.');
  }
}

export async function fetchInventory(merchantId) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/inventory', {
      params: { merchant_id: merchantId },
    });
    return Array.isArray(data) ? data : [];
  } catch (err) {
    throw toApiError(err, 'Unable to load inventory.');
  }
}

export async function fetchParties(merchantId) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/parties', {
      params: { merchant_id: merchantId },
    });
    return Array.isArray(data) ? data : [];
  } catch (err) {
    throw toApiError(err, 'Unable to load customers.');
  }
}

export async function savePartyPhone(partyId, phone) {
  try {
    const { data } = await apiClient.post(`/api/v1/dashboard/parties/${encodeURIComponent(partyId)}/phone`, { phone });
    return data;
  } catch (err) {
    throw toApiError(err, 'Unable to save the phone number.');
  }
}

export async function fetchCreditLimits() {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/credit-limits');
    return data;
  } catch (err) {
    throw toApiError(err, 'Unable to load credit limits.');
  }
}

export async function saveCreditLimits({ daily, monthly }) {
  try {
    const { data } = await apiClient.post('/api/v1/dashboard/credit-limits', { daily, monthly });
    return data;
  } catch (err) {
    throw toApiError(err, 'Unable to save credit limits.');
  }
}

export async function fetchShopAddress() {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/shop-address');
    return data.address || '';
  } catch (err) {
    throw toApiError(err, 'Unable to load the shop address.');
  }
}

export async function saveShopAddress(address) {
  try {
    const { data } = await apiClient.post('/api/v1/dashboard/shop-address', { address });
    return data.address;
  } catch (err) {
    throw toApiError(err, 'Unable to save the shop address.');
  }
}

export async function fetchRiskAlerts() {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/risk-alerts');
    return Array.isArray(data) ? data : [];
  } catch (err) {
    throw toApiError(err, 'Unable to load alerts.');
  }
}

export async function explainRiskAlerts(language) {
  try {
    const { data } = await apiClient.post(
      '/api/v1/dashboard/risk-alerts/explain',
      { language },
      { timeout: 65000 }
    );
    return data;
  } catch (err) {
    throw toApiError(err, 'Explanation unavailable.');
  }
}

export async function fetchTransactions(merchantId, opts = 50) {
  const { limit = 50, offset = 0, search = '' } =
    typeof opts === 'number' ? { limit: opts } : opts || {};
  try {
    const params = { merchant_id: merchantId, limit };
    if (offset > 0) params.offset = offset;
    if (search && search.trim()) params.search = search.trim();
    const { data } = await apiClient.get('/api/v1/dashboard/transactions', { params });
    return Array.isArray(data) ? data : [];
  } catch (err) {
    throw toApiError(err, 'Unable to load transactions.');
  }
}

export async function fetchCandidates(merchantId) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/candidates', {
      params: { merchant_id: merchantId },
    });
    return Array.isArray(data) ? data : [];
  } catch (err) {
    throw toApiError(err, 'Unable to load pending drafts.');
  }
}

export async function adjustInventory(payload) {
  try {
    const { data } = await apiClient.post('/api/v1/dashboard/inventory/adjust', payload);
    return data;
  } catch (err) {
    throw toApiError(err, 'Unable to update inventory.');
  }
}

export async function updateInventory(variantId, payload) {
  try {
    const { data } = await apiClient.patch(`/api/v1/dashboard/inventory/${variantId}`, payload);
    return data;
  } catch (err) {
    throw toApiError(err, 'Unable to save inventory details.');
  }
}

export async function confirmCandidate(merchantId, candidateId, revision, requestId) {
  try {
    const { data } = await apiClient.post('/api/v1/dashboard/candidates/confirm', {
      merchant_id: merchantId,
      candidate_id: candidateId,
      revision: String(revision || ''),
      confirmed_by: merchantId,
      source_event_id: requestId || `dashboard:confirm:${candidateId}:${revision}`,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Held for review');
  }
}

export async function cancelCandidate(merchantId, candidateId, revision, requestId) {
  try {
    const { data } = await apiClient.post('/api/v1/dashboard/candidates/cancel', {
      merchant_id: merchantId,
      candidate_id: candidateId,
      revision: String(revision || ''),
      confirmed_by: merchantId,
      source_event_id: requestId || `dashboard:cancel:${candidateId}:${revision}`,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Unable to cancel candidate');
  }
}

export async function clarifyCandidate(candidateId, answer, revision) {
  try {
    const { data } = await apiClient.post(`/api/v1/dashboard/candidates/${encodeURIComponent(candidateId)}/clarify`, {
      answer,
      revision,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Unable to save clarification reply.');
  }
}

export async function reviewCandidate(candidateId, candidateFacts, note, revision) {
  try {
    const { data } = await apiClient.post(`/api/v1/dashboard/candidates/${encodeURIComponent(candidateId)}/review`, {
      candidate: candidateFacts,
      note,
      revision: String(revision || ''),
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Still requires review.');
  }
}

export async function createInvoice(txnId, buyerName) {
  try {
    const { data } = await apiClient.post(`/api/v1/workflow/invoices/${encodeURIComponent(txnId)}`, { buyer_name: buyerName });
    return data;
  } catch (err) {
    throw toApiError(err, 'Invoice could not be created');
  }
}

export async function fetchInvoicePdfBlob(txnId) {
  const encodedId = encodeURIComponent(txnId);
  const fetchArtifact = () =>
    apiClient.get(`/api/v1/workflow/invoices/${encodedId}/pdf`, {
      responseType: 'blob',
    });
  try {
    let response;
    try {
      response = await fetchArtifact();
    } catch (err) {
      const status = err?.response?.status;
      if (status !== 404 && status !== 409) throw err;
      await apiClient.post(`/api/v1/workflow/invoices/${encodedId}/retry`);
      response = await fetchArtifact();
    }
    const disposition = response.headers?.['content-disposition'] || '';
    const match = disposition.match(/filename="?([^";]+)"?/i);
    return {
      blob: response.data,
      filename: match?.[1] || `invoice-${txnId}.pdf`,
    };
  } catch (err) {
    throw toApiError(err, 'Invoice unavailable');
  }
}
