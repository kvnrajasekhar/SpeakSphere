"""
Judge & Merchant Dashboard Read-Only and Staging API Endpoints.
Connects directly to the canonical Claude ledger (app/services/ledger.py)
and Codex confirmation service (app/services/confirmation.py)
without duplicating any ledger logic.
"""

from decimal import Decimal
import logging
from typing import Any, Dict, List, Literal, Optional
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field

from app.services.persistence import ledger
from app.core.security import SessionIdentity, dashboard_identity
from app.services.confirmation import AuthenticatedMerchant, ConfirmationError, handle_confirmation
from app.services.posting_flow import generate_posting_document
from uuid import uuid4
from uuid import UUID
from pydantic import model_validator
from app.schemas.inventory import InventoryEdit
from app.services.catalog_resolution import CatalogClarification
from app.services import ledger as ledger_rules
from app.core.observability import unavailable

router = APIRouter(prefix="/dashboard", tags=["Judge & Merchant Dashboard"], dependencies=[Depends(dashboard_identity)])
logger = logging.getLogger(__name__)

def _to_json_compatible(obj: Any) -> Any:
    """Recursively convert Decimals and dataclasses to JSON-serializable primitives."""
    if isinstance(obj, Decimal):
        return float(obj)
    if hasattr(obj, "__dict__"):
        return {k: _to_json_compatible(v) for k, v in obj.__dict__.items() if not k.startswith("_")}
    if isinstance(obj, list):
        return [_to_json_compatible(item) for item in obj]
    if isinstance(obj, dict):
        return {k: _to_json_compatible(v) for k, v in obj.items()}
    return obj


@router.get("/summary", summary="Get Daily Business Pulse")
def get_dashboard_summary(
    merchant_id: Optional[str] = Query(None),
    identity: SessionIdentity = Depends(dashboard_identity),
    business_date: Optional[str] = Query(None, description="Optional ISO date YYYY-MM-DD"),
):
    """
    Returns today's sales, cash, upi, bank receipts, credit issued, and collections.
    """
    merchant_id = identity.merchant_id
    try:
        summary = ledger.get_daily_summary(merchant_id=merchant_id, business_date=business_date)
        return _to_json_compatible(summary)
    except ledger.MerchantNotFoundError:
        raise HTTPException(status_code=404, detail="Merchant not found")
    except Exception as exc:
        raise unavailable(logger, "dashboard.summary", exc, "Dashboard operation failed") from None


@router.get("/inventory", summary="Get Live Inventory Levels")
def get_dashboard_inventory(
    merchant_id: Optional[str] = Query(None),
    identity: SessionIdentity = Depends(dashboard_identity),
    sku_id: Optional[str] = Query(None, description="Optional SKU identifier"),
):
    """
    Returns live inventory stock, default unit price, and reorder levels.
    """
    merchant_id = identity.merchant_id
    try:
        items = ledger.get_inventory(merchant_id=merchant_id, sku_id=sku_id)
        return _to_json_compatible(items)
    except ledger.MerchantNotFoundError:
        raise HTTPException(status_code=404, detail="Merchant not found")
    except Exception as exc:
        raise unavailable(logger, "dashboard.inventory", exc, "Dashboard operation failed") from None


@router.get("/parties", summary="Get Counterparties and Credit Balances")
def get_dashboard_parties(
    merchant_id: Optional[str] = Query(None),
    identity: SessionIdentity = Depends(dashboard_identity),
):
    """
    Returns customer and supplier balances from canonical Firestore state.
    """
    merchant_id = identity.merchant_id
    try:
        return _to_json_compatible(ledger.list_parties(merchant_id))
    except Exception as exc:
        raise unavailable(logger, "dashboard.parties", exc, "Dashboard operation failed") from None


class PartyPhone(BaseModel):
    model_config = {"extra": "forbid"}
    phone: str = Field(min_length=1, max_length=32)


@router.post("/parties/{party_id}/phone", summary="Set a Customer's Phone Number")
def set_party_phone(party_id: UUID, payload: PartyPhone, identity: SessionIdentity = Depends(dashboard_identity)):
    from app.services.customer_identity import CustomerClarification
    try:
        return ledger.set_party_phone(identity.merchant_id, party_id, payload.phone)
    except CustomerClarification as exc:
        raise HTTPException(status_code=409 if exc.status == "CUSTOMER_EXISTS" else 422, detail=str(exc)) from None
    except ledger_rules.PartyNotFoundError:
        raise HTTPException(status_code=404, detail="Customer not found") from None
    except Exception as exc:
        raise unavailable(logger, "dashboard.party_phone", exc, "Unable to save the phone number") from None


class CreditLimits(BaseModel):
    """New credit one customer may take before the owner must approve. None means no limit."""
    model_config = {"extra": "forbid"}
    daily: Optional[Decimal] = Field(ge=0, max_digits=12, decimal_places=2, allow_inf_nan=False)
    monthly: Optional[Decimal] = Field(ge=0, max_digits=12, decimal_places=2, allow_inf_nan=False)


@router.get("/credit-limits", summary="Get the Owner's Credit Limits")
def get_credit_limits(identity: SessionIdentity = Depends(dashboard_identity)):
    try:
        return _to_json_compatible(ledger.get_credit_limits(identity.merchant_id))
    except Exception as exc:
        raise unavailable(logger, "dashboard.credit_limits", exc, "Unable to load credit limits") from None


@router.post("/credit-limits", summary="Set the Owner's Credit Limits")
def set_credit_limits(payload: CreditLimits, identity: SessionIdentity = Depends(dashboard_identity)):
    try:
        return _to_json_compatible(ledger.set_credit_limits(identity.merchant_id, payload.daily, payload.monthly))
    except Exception as exc:
        raise unavailable(logger, "dashboard.credit_limits_save", exc, "Unable to save credit limits") from None


class ShopAddress(BaseModel):
    """Printed on invoices. Empty leaves the line out."""
    model_config = {"extra": "forbid", "str_strip_whitespace": True}
    address: str = Field(max_length=200)


@router.get("/shop-address", summary="Get the Shop Address Printed on Invoices")
def get_shop_address(identity: SessionIdentity = Depends(dashboard_identity)):
    try:
        return ledger.get_shop_address(identity.merchant_id)
    except Exception as exc:
        raise unavailable(logger, "dashboard.shop_address", exc, "Unable to load the shop address") from None


@router.post("/shop-address", summary="Set the Shop Address Printed on Invoices")
def set_shop_address(payload: ShopAddress, identity: SessionIdentity = Depends(dashboard_identity)):
    try:
        return ledger.set_shop_address(identity.merchant_id, payload.address)
    except Exception as exc:
        raise unavailable(logger, "dashboard.shop_address_save", exc, "Unable to save the shop address") from None


class ExplainRiskRequest(BaseModel):
    model_config = {"extra": "forbid"}
    language: Literal["en", "te", "hi"] = "en"


@router.get("/risk-alerts", summary="Credit, Below-Cost and Duplicate Alerts")
def get_risk_alerts(identity: SessionIdentity = Depends(dashboard_identity)):
    """Alerts calculated from the ledger. No model call."""
    from app.services import risk_analyst
    try:
        return _to_json_compatible(risk_analyst.risk_alerts(identity.merchant_id))
    except Exception as exc:
        raise unavailable(logger, "dashboard.risk_alerts", exc, "Unable to load alerts") from None


@router.post("/risk-alerts/explain", summary="Explain Current Alerts with Gemini 4 Carbon")
def explain_risk_alerts(payload: ExplainRiskRequest, identity: SessionIdentity = Depends(dashboard_identity)):
    from app.services import risk_analyst
    try:
        alerts = risk_analyst.risk_alerts(identity.merchant_id)
        if not alerts:
            return {"model": None, "summary": "", "alerts": {}}
        return risk_analyst.explain(alerts, payload.language)
    except Exception as exc:
        raise unavailable(logger, "dashboard.risk_explain", exc, "Explanation unavailable") from None


@router.get("/transactions", summary="List Committed Transactions")
def get_dashboard_transactions(
    merchant_id: Optional[str] = Query(None),
    identity: SessionIdentity = Depends(dashboard_identity),
    limit: int = Query(25, ge=1, le=100),
    offset: int = Query(0, ge=0),
    search: Optional[str] = Query(None, max_length=120),
):
    """
    Lists committed transactions from canonical ledger.
    """
    merchant_id = identity.merchant_id
    try:
        kwargs = {}
        if offset:
            kwargs["offset"] = offset
        if search and search.strip():
            kwargs["search"] = search.strip()
        txns = ledger.list_transactions(merchant_id=merchant_id, limit=limit, **kwargs)
        return _to_json_compatible(txns)
    except Exception as exc:
        raise unavailable(logger, "dashboard.transactions", exc, "Dashboard operation failed") from None


@router.get("/candidates", summary="List Staged Candidates for Review")
def get_dashboard_candidates(
    merchant_id: Optional[str] = Query(None),
    identity: SessionIdentity = Depends(dashboard_identity),
):
    """
    Lists transaction candidates awaiting confirmation or held in review.
    """
    merchant_id = identity.merchant_id
    try:
        candidates = ledger.list_candidates(merchant_id)
        for row in candidates:
            row["revision"] = row.get("snapshot_sha256")
            for key in ("created_at", "expires_at"):
                if row.get(key):
                    row[key] = row[key].isoformat()
        return _to_json_compatible(candidates)
    except Exception as exc:
        raise unavailable(logger, "dashboard.candidates", exc, "Dashboard operation failed") from None


class ActionCandidateRequest(BaseModel):
    merchant_id: Optional[str] = None  # Compatibility check only; never authorizes.
    candidate_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    revision: str = Field(min_length=1, max_length=128)
    confirmed_by: Optional[str] = None  # Deprecated; identity comes from session.
    source_event_id: str = Field(min_length=1, max_length=256, pattern=r".*\S.*")
    reason: Optional[str] = None


def _action(payload, identity, action):
    if ((payload.merchant_id is not None and payload.merchant_id != identity.merchant_id)
            or (payload.confirmed_by is not None and payload.confirmed_by != identity.merchant_id)):
        raise HTTPException(403, "Merchant access denied")
    merchant = AuthenticatedMerchant(identity.merchant_id)
    try:
        result = handle_confirmation(merchant, payload.candidate_id, action,
            payload.source_event_id, expected_revision=payload.revision)
        if action == "cancel":
            return {"posting_status": result}
        response = _to_json_compatible(result)
        response["txn_id"] = result.transaction_id  # Existing dashboard display contract.
        response["invoice"] = generate_posting_document(merchant, result)
        return response
    except ConfirmationError:
        raise HTTPException(409, "Candidate unavailable, expired or requires review")
    except Exception as exc:
        raise unavailable(logger, f"dashboard.candidate_{action}", exc,
                          "Dashboard operation failed") from None


@router.post("/candidates/confirm", summary="Authorize & Commit a Staged Candidate")
def confirm_dashboard_candidate(payload: ActionCandidateRequest,
                                identity: SessionIdentity = Depends(dashboard_identity)):
    return _action(payload, identity, "confirm")


@router.post("/candidates/cancel", summary="Cancel a Staged Candidate")
def cancel_dashboard_candidate(payload: ActionCandidateRequest,
                               identity: SessionIdentity = Depends(dashboard_identity)):
    return _action(payload, identity, "cancel")

from app.schemas.transaction import LineItem, TransactionCandidate, TransactionType
from app.services.confirmation import get_confirmation_service
from fastapi.responses import FileResponse, RedirectResponse
from pathlib import Path
from config import settings
from pdf_service import InvoiceArtifact
from pdf_service.gcs_store import GCSArtifactStore


class ReviewRequest(BaseModel):
    candidate: TransactionCandidate
    note: str = Field(min_length=1)
    revision: str = Field(min_length=1, max_length=128)


class ClarificationReply(BaseModel):
    answer: str = Field(min_length=1, max_length=1000)
    revision: str = Field(min_length=1)


class ManualInventoryAdjustmentRequest(BaseModel):
    model_config = {'extra': 'forbid', 'str_strip_whitespace': True}
    item_name: str = Field(min_length=1, max_length=150)
    quantity: float = Field(allow_inf_nan=False)
    unit: str = Field(min_length=1, max_length=32)
    variant_label: Optional[str] = Field(default=None, max_length=150)
    variant_id: Optional[UUID] = None
    default_unit_price: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    reorder_level: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    unit_cost: Optional[float] = Field(default=None, ge=0, allow_inf_nan=False)
    source: Optional[str] = Field(default=None, max_length=120)
    adjustment_type: Literal["stock_added", "stock_adjustment"] = "stock_added"
    request_id: Optional[str] = Field(default=None, min_length=1, max_length=128)

    @model_validator(mode='after')
    def quantity_direction(self):
        if self.quantity == 0 or (self.quantity < 0 and self.adjustment_type != 'stock_adjustment'):
            raise ValueError('Use stock_adjustment for a non-zero negative correction')
        return self


@router.patch('/inventory/{variant_id}', response_model=ledger_rules.InventoryStock)
def edit_dashboard_inventory(variant_id: UUID, payload: InventoryEdit,
                             identity: SessionIdentity = Depends(dashboard_identity)):
    from app.services.inventory_edit import update_inventory_item
    try:
        return update_inventory_item(identity.merchant_id, str(variant_id), payload)
    except CatalogClarification as exc:
        raise HTTPException(422, {'message': str(exc), 'code': exc.status, 'choices': exc.choices}) from None
    except ledger_rules.InventoryNotFoundError as exc:
        raise HTTPException(404, str(exc)) from None
    except (ledger.LedgerError, ValueError) as exc:
        raise HTTPException(409, str(exc)) from None
    except Exception as exc:
        raise unavailable(logger, 'dashboard.inventory_edit', exc, 'Inventory update failed') from None


@router.post("/inventory/adjust", summary="Manually Add or Adjust Inventory Stock")
def adjust_dashboard_inventory(
    payload: ManualInventoryAdjustmentRequest,
    identity: SessionIdentity = Depends(dashboard_identity),
):
    """Stage and commit a manual inventory restock/adjustment without creating an invoice."""
    merchant = AuthenticatedMerchant(identity.merchant_id)
    req_id = payload.request_id or f"manual-inv:{uuid4().hex}"
    candidate = TransactionCandidate(
        schema_version="1.1",
        transaction_type=TransactionType(payload.adjustment_type),
        supplier_name=payload.source.strip() if payload.source and payload.source.strip() else None,
        items=[
            LineItem(
                item_name=payload.item_name.strip(),
                variant_label=payload.variant_label.strip() if payload.variant_label and payload.variant_label.strip() else None,
                variant_id=str(payload.variant_id) if payload.variant_id else None,
                quantity=payload.quantity,
                unit=payload.unit.strip(),
                unit_price=0,
                unit_cost=payload.unit_cost,
                default_unit_price=payload.default_unit_price,
                reorder_level=payload.reorder_level,
            )
        ],
        validation_status="ACCEPTED",
    )
    try:
        candidate, _ = ledger.catalog_preflight(identity.merchant_id, candidate)
        svc = get_confirmation_service()
        staged = svc.stage(merchant, req_id, 0, candidate)
        result = svc.handle_confirmation(
            merchant,
            staged.candidate_id,
            "confirm",
            f"manual-confirm:{req_id}",
            expected_revision=staged.revision,
        )
        return _to_json_compatible(result)
    except CatalogClarification as exc:
        raise HTTPException(422, {'message': str(exc), 'code': exc.status, 'choices': exc.choices}) from None
    except ConfirmationError as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:
        raise unavailable(logger, "dashboard.inventory_adjust", exc, "Inventory adjustment failed") from None


@router.post("/candidates/{candidate_id}/clarify")
def clarify_candidate(candidate_id: str, reply: ClarificationReply,
                      identity: SessionIdentity = Depends(dashboard_identity)):
    from app.services.interpreter import InterpreterService
    from app.services.validator import BusinessValidator

    merchant_id = identity.merchant_id
    try:
        document = ledger.get_candidate_record(merchant_id, candidate_id)
    except (ledger.LedgerError, ValueError, psycopg.Error):
        raise HTTPException(404, "Candidate unavailable")
    if not document or document.get("merchant_id") != merchant_id:
        raise HTTPException(404, "Candidate unavailable")
    if document["posting_status"] in ("POSTED", "CANCELLED"):
        raise HTTPException(409, f"Candidate is already {document['posting_status'].lower()}.")
    if document["posting_status"] != "NEEDS_REVIEW":
        raise HTTPException(409, "Candidate does not require clarification. Refresh before continuing.")
    if document["snapshot_sha256"] != reply.revision:
        raise HTTPException(409, "Candidate revision changed. Refresh before replying.")
    current = TransactionCandidate.model_validate(document["extracted_snapshot"])
    facts = current.model_dump_json(exclude={"validation_status", "validation_warnings", "requires_review",
                                           "missing_fields", "needs_clarification", "clarification_question"})
    prompt = (f"Update the same transaction with the merchant's reply. Retain known facts. "
              f"Ask for any remaining missing price or payment details in the merchant's language and script. "
              f"Use Latin transcription for party names and English product names for catalog lookup. "
              f"Only derive amounts from stated facts. Leave missing prices and payments null. "
              f"Current facts: {facts}\nMerchant reply: {reply.answer}")
    try:
        candidates = InterpreterService().interpret(raw_text=prompt).transactions
    except Exception as exc:
        raise unavailable(logger, "dashboard.candidate_clarify", exc,
                          "Unable to process reply right now. Please try again.") from None
    if len(candidates) != 1 or candidates[0].transaction_type != current.transaction_type:
        raise HTTPException(422, "Reply must clarify this transaction.")
    corrected = BusinessValidator.validate_candidate(candidates[0])
    try:
        result = ledger.review_candidate(merchant_id, candidate_id, reviewed_by=merchant_id,
            corrected_candidate=corrected, review_note=reply.answer, expected_snapshot_sha256=reply.revision)
        updated = ledger.get_candidate_record(merchant_id, candidate_id)
    except (ledger.LedgerError, ValueError, psycopg.Error) as exc:
        raise HTTPException(409, "Candidate unavailable or details inconsistent. Refresh and check the amounts.") from exc
    return {
        "candidate_id": result.candidate_id,
        "posting_status": result.posting_status,
        "revision": updated.get("snapshot_sha256"),
        "question": corrected.clarification_question,
        "candidate": updated["extracted_snapshot"],
    }


@router.post("/candidates/{candidate_id}/review")
def review_candidate(candidate_id: str, payload: ReviewRequest,
                     identity: SessionIdentity = Depends(dashboard_identity)):
    try:
        row = get_confirmation_service().resolve_review(AuthenticatedMerchant(identity.merchant_id),
            candidate_id, payload.candidate, payload.note, expected_revision=payload.revision)
    except ConfirmationError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"candidate_id": row.candidate_id, "review_resolved": row.review_resolved}


@router.get("/transactions/{txn_id}/invoice")
def download_invoice(txn_id: str, identity: SessionIdentity = Depends(dashboard_identity)):
    from app.services.persistence import get_invoice_artifact
    try:
        tx = ledger.get_transaction(identity.merchant_id, txn_id)
        if tx.get("intent") != "SALE_INVOICE":
            raise ValueError("Invoice requires sale")
        if settings.DATABASE_BACKEND == "postgres":
            from pdf_service import generate_transaction_pdf
            content, filename = generate_transaction_pdf(identity.merchant_id, txn_id)
            return Response(content, media_type="application/pdf", headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
            })
        artifact = get_invoice_artifact(identity.merchant_id, txn_id)
        if artifact is None:
            raise ValueError("Invoice unavailable")
    except (ledger.LedgerError, ValueError):
        raise HTTPException(404, "Invoice unavailable")
    if artifact.merchant_id != identity.merchant_id or artifact.transaction_id != txn_id:
        raise HTTPException(404, "Invoice unavailable")
    if settings.INVOICE_LOCAL_ROOT:
        root = Path(settings.INVOICE_LOCAL_ROOT).resolve()
        path = (root / artifact.storage_key).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            raise HTTPException(404, "Invoice unavailable")
        return FileResponse(path, media_type="application/pdf", filename=artifact.filename)
    return RedirectResponse(GCSArtifactStore(settings.GCS_BUCKET_NAME).document_url(artifact))
