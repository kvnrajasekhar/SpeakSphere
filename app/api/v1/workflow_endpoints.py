"""Owner-only approval and recovery APIs; no model-supplied actor identity."""
from typing import Literal, Any
from uuid import UUID
from datetime import datetime, timezone
import psycopg
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from app.core.security import SessionIdentity, dashboard_identity
from app.services.owner_approval import check
from app.services.firestore_projection import retry
from app.services import ledger as rules
from app.services import reversal, postgres_ledger
from app.services.confirmation import AuthenticatedMerchant, ConfirmationError, PostingResult, get_confirmation_service

router=APIRouter(prefix='/workflow',dependencies=[Depends(dashboard_identity)])

class CandidateRevision(BaseModel):
    model_config = {'extra':'forbid'}
    candidate_id: UUID
    revision: str = Field(pattern=r'^[a-f0-9]{64}$')

class OwnerApproval(CandidateRevision):
    acknowledge_exception: Literal[True]
    policy_digest: str = Field(pattern=r'^[a-f0-9]{64}$')

class CandidateDecision(CandidateRevision):
    request_id: str = Field(min_length=1,max_length=128,pattern=r'.*\S.*')

class ConfirmedCandidate(CandidateDecision):
    confirm_read_back: Literal[True]

class ReversalRequest(BaseModel):
    model_config = {'extra':'forbid'}
    transaction_id: UUID
    request_id: str = Field(min_length=1,max_length=128,pattern=r'.*\S.*')

class ValidationResult(BaseModel):
    candidate_id: str
    revision: str
    reasons: list[str]
    status: Literal['VALIDATED','REQUIRES_OWNER_APPROVAL','OWNER_APPROVED']
    policy_digest: str
    expires_at: datetime

class ReversalPreview(BaseModel):
    type: Literal['reversal.updated']
    candidate_id: str
    revision: str
    status: str
    candidate: dict[str,Any]

class ReversalResult(BaseModel):
    status: Literal['COMMITTED']
    intent: Literal['REVERSAL']
    transaction_id: str
    reversal_of_id: str
    idempotent_replay: bool

class ProjectionResult(BaseModel):
    delivered: int
    pending: bool

class CancelResult(BaseModel):
    status: Literal['CANCELLED']
    candidate_id: str

class RecoveryCandidate(BaseModel):
    candidate_id: str
    revision: str
    status: str
    candidate: dict[str,Any]
    expires_at: datetime

class RecoveryResult(BaseModel):
    candidates: list[RecoveryCandidate]
    transactions: list[dict[str,Any]]
    audio_recovery: Literal['new_session']

def conflict(exc,message):
    if isinstance(exc,psycopg.OperationalError):
        return HTTPException(503,'Storage unavailable; recover the current state before retrying the same request ID')
    return HTTPException(409,message)

def recover(merchant_id):
    now = datetime.now(timezone.utc)
    candidates = postgres_ledger.list_candidates(merchant_id)
    return {'candidates':[{'candidate_id':r['candidate_id'],'revision':r['snapshot_sha256'],
        'status':r['posting_status'],'candidate':r['extracted_snapshot'],'expires_at':r['expires_at']}
        for r in candidates if r['posting_status'] in ('PENDING_CONFIRMATION','NEEDS_REVIEW') and r['expires_at']>now],
        'transactions':postgres_ledger.list_transactions(merchant_id,limit=25),
        'audio_recovery':'new_session'}

@router.get('/recovery',response_model=RecoveryResult)
def recovery(identity:SessionIdentity=Depends(dashboard_identity)):
    return recover(identity.merchant_id)

@router.post('/validation',response_model=ValidationResult)
def validate(payload:CandidateRevision,identity:SessionIdentity=Depends(dashboard_identity)):
    try:
        return check(identity.merchant_id,str(payload.candidate_id),payload.revision)
    except (rules.LedgerError,ValueError,psycopg.Error) as exc:
        raise conflict(exc,'Candidate changed, expired or requires review') from None

@router.post('/owner-approvals',response_model=ValidationResult)
def approve(payload:OwnerApproval,identity:SessionIdentity=Depends(dashboard_identity)):
    try:
        return check(identity.merchant_id,str(payload.candidate_id),payload.revision,approve=True,
                     expected_policy_digest=payload.policy_digest)
    except (rules.LedgerError,ValueError,psycopg.Error) as exc:
        raise conflict(exc,'Candidate changed, expired or requires review') from None

@router.post('/projections/retry',response_model=ProjectionResult)
def retry_projection(identity:SessionIdentity=Depends(dashboard_identity)):
    return retry(identity.merchant_id)

@router.post('/commits',response_model=PostingResult)
def commit(payload:ConfirmedCandidate,identity:SessionIdentity=Depends(dashboard_identity)):
    try:
        return get_confirmation_service().handle_confirmation(AuthenticatedMerchant(identity.merchant_id),
            str(payload.candidate_id),'confirm',f'http:{payload.request_id}',expected_revision=payload.revision)
    except (ConfirmationError,ValueError,psycopg.Error,rules.LedgerError) as exc:
        raise conflict(exc,'Candidate changed, requires approval or is no longer confirmable') from None

@router.post('/reversals',response_model=ReversalPreview)
def stage_reversal(payload:ReversalRequest,identity:SessionIdentity=Depends(dashboard_identity)):
    try:
        return reversal.stage(identity.merchant_id,str(payload.transaction_id),payload.request_id)
    except (rules.LedgerError,ValueError,psycopg.Error) as exc:
        raise conflict(exc,'Undo is unavailable for this transaction') from None

@router.post('/reversals/confirmations',response_model=ReversalResult)
def confirm_reversal(payload:ConfirmedCandidate,identity:SessionIdentity=Depends(dashboard_identity)):
    try:
        return reversal.confirm(identity.merchant_id,str(payload.candidate_id),payload.revision,payload.request_id)
    except (rules.LedgerError,ValueError,psycopg.Error) as exc:
        raise conflict(exc,'Undo changed, expired or is no longer confirmable') from None

@router.post('/reversals/cancellations',response_model=CancelResult)
def cancel_reversal(payload:CandidateDecision,identity:SessionIdentity=Depends(dashboard_identity)):
    try:
        return reversal.cancel(identity.merchant_id,str(payload.candidate_id),payload.revision,payload.request_id)
    except (rules.LedgerError,ValueError,psycopg.Error) as exc:
        raise conflict(exc,'Undo changed or is no longer cancellable') from None
