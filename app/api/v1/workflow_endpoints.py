"""Owner-only approval and recovery APIs; no model-supplied actor identity."""
import logging
from typing import Literal, Any
from uuid import UUID
from datetime import datetime, timezone
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from pydantic import BaseModel, Field
from app.core.security import SessionIdentity, dashboard_identity
from app.services.owner_approval import check
from app.services.firestore_projection import retry
from app.services import ledger as rules
from app.services import reversal, postgres_ledger, invoice_worker
from app.services.confirmation import AuthenticatedMerchant, ConfirmationError, PostingResult, get_confirmation_service

logger=logging.getLogger(__name__)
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
    stock_warnings: list[dict[str,Any]] = Field(default_factory=list)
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

def recover(merchant_id, page: int = 1, page_size: int = 25):
    now = datetime.now(timezone.utc)
    candidates = postgres_ledger.list_candidates(merchant_id)
    txns = postgres_ledger.list_transactions(merchant_id, limit=page * page_size)
    offset = (page - 1) * page_size
    return {'candidates':[{'candidate_id':r['candidate_id'],'revision':r['snapshot_sha256'],
        'status':r['posting_status'],'candidate':r['extracted_snapshot'],'expires_at':r['expires_at']}
        for r in candidates if r['posting_status'] in ('PENDING_CONFIRMATION','NEEDS_REVIEW') and r['expires_at']>now],
        'transactions':txns[offset:offset + page_size],
        'audio_recovery':'new_session'}

@router.get('/recovery',response_model=RecoveryResult)
def recovery(
    page: int = Query(1, ge=1),
    page_size: int = Query(25, ge=1, le=100),
    identity:SessionIdentity=Depends(dashboard_identity),
):
    return recover(identity.merchant_id, page=page, page_size=page_size)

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


@router.get('/invoices')
def list_invoices(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    identity: SessionIdentity = Depends(dashboard_identity),
):
    try:
        return invoice_worker.list_invoice_artifacts(
            identity.merchant_id, page=page, page_size=page_size
        )
    except psycopg.OperationalError as exc:
        raise conflict(exc, 'Invoice storage unavailable') from None


@router.get('/invoices/{transaction_id}')
def get_invoice_status(
    transaction_id: UUID,
    identity: SessionIdentity = Depends(dashboard_identity),
):
    try:
        status = invoice_worker.get_invoice_artifact_status(
            identity.merchant_id, str(transaction_id)
        )
    except psycopg.OperationalError as exc:
        raise conflict(exc, 'Invoice storage unavailable') from None
    if not status:
        raise HTTPException(404, 'Invoice not found')
    return status


@router.get('/invoices/{transaction_id}/pdf')
def download_invoice_pdf(
    transaction_id: UUID,
    identity: SessionIdentity = Depends(dashboard_identity),
):
    try:
        status = invoice_worker.get_invoice_artifact_status(
            identity.merchant_id, str(transaction_id)
        )
    except psycopg.OperationalError as exc:
        raise conflict(exc, 'Invoice storage unavailable') from None
    if not status:
        raise HTTPException(404, 'Invoice not found')
    if status['status'] != 'GENERATED' or not status.get('storage_key'):
        raise HTTPException(409, f"Invoice PDF is {status['status']}")
    try:
        content = invoice_worker.read_artifact_bytes(status['storage_key'])
    except FileNotFoundError:
        raise HTTPException(404, 'Invoice PDF file missing') from None
    filename = f"invoice-{transaction_id}.pdf"
    return Response(
        content=content,
        media_type='application/pdf',
        headers={'Content-Disposition': f'inline; filename="{filename}"'},
    )


class InvoiceRequest(BaseModel):
    model_config = {'extra':'forbid'}
    buyer_name: str = Field(min_length=1,max_length=150,pattern=r'.*\S.*')


@router.post('/invoices/{transaction_id}')
def create_invoice(
    transaction_id: UUID,
    payload: InvoiceRequest,
    identity: SessionIdentity = Depends(dashboard_identity),
):
    try:
        postgres_ledger.create_invoice(identity.merchant_id, transaction_id, payload.buyer_name.strip())
    except rules.LedgerError as exc:
        missing = isinstance(exc, postgres_ledger.TransactionNotFoundError)
        raise HTTPException(404 if missing else 409, str(exc)) from None
    except psycopg.Error as exc:
        raise conflict(exc, 'Invoice could not be created') from None
    try:
        invoice_worker.claim_and_process_invoices(identity.merchant_id, limit=10)
    except Exception as exc:  # The number is saved; the PDF is retried on download.
        logger.warning('Invoice PDF requires retry (%s)', type(exc).__name__)
    return invoice_worker.get_invoice_artifact_status(identity.merchant_id, str(transaction_id))


@router.post('/invoices/{transaction_id}/retry')
def retry_invoice_generation(
    transaction_id: UUID,
    identity: SessionIdentity = Depends(dashboard_identity),
):
    try:
        status = invoice_worker.get_invoice_artifact_status(
            identity.merchant_id, str(transaction_id)
        )
        if not status:
            raise HTTPException(404, 'Invoice not found')
        result = invoice_worker.claim_and_process_invoices(identity.merchant_id, limit=10)
        status = invoice_worker.get_invoice_artifact_status(
            identity.merchant_id, str(transaction_id)
        )
        return {'worker': result, 'invoice': status}
    except psycopg.OperationalError as exc:
        raise conflict(exc, 'Invoice storage unavailable') from None
