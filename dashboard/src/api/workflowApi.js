import { apiClient, toApiError } from './client';

export async function fetchWorkflowRecovery() {
  try {
    const { data } = await apiClient.get('/api/v1/workflow/recovery');
    return data;
  } catch (err) {
    throw toApiError(err, 'Could not recover workflow state');
  }
}

export async function validateCandidateWorkflow(candidateId, revision) {
  try {
    const { data } = await apiClient.post('/api/v1/workflow/validation', {
      candidate_id: candidateId,
      revision,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Candidate changed, expired or requires review');
  }
}

export async function approveOwnerException(candidateId, revision, policyDigest) {
  try {
    const { data } = await apiClient.post('/api/v1/workflow/owner-approvals', {
      candidate_id: candidateId,
      revision,
      policy_digest: policyDigest,
      acknowledge_exception: true,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Approval failed; refresh and review details');
  }
}

export async function commitCandidateWorkflow(candidateId, revision, requestId) {
  try {
    const { data } = await apiClient.post('/api/v1/workflow/commits', {
      candidate_id: candidateId,
      revision,
      request_id: requestId,
      confirm_read_back: true,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Candidate changed, requires approval or is no longer confirmable');
  }
}

export async function stageReversal(transactionId, requestId) {
  try {
    const { data } = await apiClient.post('/api/v1/workflow/reversals', {
      transaction_id: transactionId,
      request_id: requestId,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Undo is unavailable for this transaction');
  }
}

export async function confirmReversal(candidateId, revision, requestId) {
  try {
    const { data } = await apiClient.post('/api/v1/workflow/reversals/confirmations', {
      candidate_id: candidateId,
      revision,
      request_id: requestId,
      confirm_read_back: true,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Undo changed, expired or is no longer confirmable');
  }
}

export async function cancelReversal(candidateId, revision, requestId) {
  try {
    const { data } = await apiClient.post('/api/v1/workflow/reversals/cancellations', {
      candidate_id: candidateId,
      revision,
      request_id: requestId,
    });
    return data;
  } catch (err) {
    throw toApiError(err, 'Undo changed or is no longer cancellable');
  }
}
