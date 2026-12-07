import { apiClient, toApiError } from './client';

export async function fetchSummary(merchantId) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/summary', {
      params: { merchant_id: merchantId },
    });
    return data;
  } catch {
    return null;
  }
}

export async function fetchInventory(merchantId) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/inventory', {
      params: { merchant_id: merchantId },
    });
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function fetchParties(merchantId) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/parties', {
      params: { merchant_id: merchantId },
    });
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function fetchTransactions(merchantId, limit = 50) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/transactions', {
      params: { merchant_id: merchantId, limit },
    });
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function fetchCandidates(merchantId) {
  try {
    const { data } = await apiClient.get('/api/v1/dashboard/candidates', {
      params: { merchant_id: merchantId },
    });
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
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

export async function confirmCandidate(merchantId, candidateId) {
  try {
    const { data } = await apiClient.post('/api/v1/dashboard/candidates/confirm', {
      merchant_id: merchantId,
      candidate_id: candidateId,
      confirmed_by: merchantId,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Held for review');
  }
}

export async function cancelCandidate(merchantId, candidateId) {
  try {
    const { data } = await apiClient.post('/api/v1/dashboard/candidates/cancel', {
      merchant_id: merchantId,
      candidate_id: candidateId,
      confirmed_by: merchantId,
      source_event_id: `dashboard:cancel:${candidateId}`,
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

export async function reviewCandidate(candidateId, candidateFacts, note) {
  try {
    const { data } = await apiClient.post(`/api/v1/dashboard/candidates/${encodeURIComponent(candidateId)}/review`, {
      candidate: candidateFacts,
      note,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Still requires review.');
  }
}

export async function fetchInvoicePdfBlob(txnId) {
  try {
    const response = await apiClient.get(`/api/v1/dashboard/transactions/${encodeURIComponent(txnId)}/invoice`, {
      responseType: 'blob',
    });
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

export async function extractTransaction({ merchantId, businessName, audioFile, demoText }) {
  const fields = {
    merchant_id: merchantId,
    message_id: crypto.randomUUID(),
    merchant_business_name: businessName || 'My Business',
    stage: true,
  };

  try {
    if (audioFile) {
      const form = new FormData();
      Object.entries(fields).forEach(([k, v]) => form.append(k, String(v)));
      form.append('file', audioFile);
      const { data } = await apiClient.post('/api/v1/extract/media', form);
      return data;
    }
    const { data } = await apiClient.post('/api/v1/extract/text', {
      ...fields,
      raw_text: demoText,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Extraction failed');
  }
}
