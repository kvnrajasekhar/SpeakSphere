"""Live-agent tools. Identity is captured by the server, never supplied by Gemini."""
import json
from uuid import UUID
import psycopg
from time import perf_counter
from fastapi.concurrency import run_in_threadpool
from google.adk.tools import ToolContext
from app.schemas.transaction import TransactionCandidate, TransactionType
from app.services.confirmation import AuthenticatedMerchant, ConfirmationError, get_confirmation_service
from app.services.persistence import ledger
from app.services.validator import BusinessValidator


_INVENTORY_TYPES = (TransactionType.STOCK_ADDED, TransactionType.STOCK_ADJUSTMENT)


class LiveTools:
    def __init__(self, merchant_id, conversation_id, emit):
        self.merchant_id, self.conversation_id, self.emit = merchant_id, conversation_id, emit
        self._inventory_op_seq = 0
        self._current_inventory_op_key: str | None = None
        self._active_inventory_op: dict[str, str] = {}

    async def resolve_or_stage_item(
        self,
        candidate_json: str,
        tool_context: ToolContext,
        operation_id: str | None = None,
    ) -> dict:
        """Resolve product variants and stage transaction facts for owner read-back; never posts."""
        return await self._stage(candidate_json, tool_context, 'resolve_or_stage_item', operation_id=operation_id)

    async def validate_split_payment_and_credit(self, candidate_id: str, revision: str) -> dict:
        """Validate a staged candidate's payment split and credit/cost policy. Cannot approve exceptions."""
        from app.services.owner_approval import check
        started = perf_counter()
        await self.emit({'type':'tool_trace','tool':'validate_split_payment_and_credit','phase':'started'})
        try:
            UUID(candidate_id)
            result = await run_in_threadpool(check,self.merchant_id,candidate_id,revision)
            await self.emit({'type':'candidate.validation',**result})
            return result
        except (ValueError,ledger.LedgerError,psycopg.Error):
            return {'status':'CANDIDATE_CONFLICT','message':'Review the current candidate again'}
        finally:
            await self.emit({'type':'tool_trace','tool':'validate_split_payment_and_credit','phase':'finished',
                             'duration_ms':round((perf_counter()-started)*1000,2)})

    async def commit_transaction(self, candidate_id: str, revision: str) -> dict:
        """Request explicit authenticated client confirmation after exact read-back. This model tool cannot post."""
        await self.emit({'type':'tool_trace','tool':'commit_transaction','phase':'confirmation_required'})
        return {'status':'CONFIRMATION_REQUIRED','candidate_id':candidate_id,'revision':revision,
                'message':'Read back the candidate; the owner must confirm through the application.'}

    async def revert_transaction(self, tx_id: str, tool_context: ToolContext) -> dict:
        """Stage undo of the latest transaction for read-back. Explicit client reversal confirmation is required."""
        from app.services.reversal import stage
        started = perf_counter()
        await self.emit({'type':'tool_trace','tool':'revert_transaction','phase':'started'})
        try:
            UUID(tx_id)
            if not tool_context.function_call_id:
                raise ValueError('Missing call ID')
            result = await run_in_threadpool(stage,self.merchant_id,tx_id,
                f'{self.conversation_id}:{tool_context.function_call_id}')
            await self.emit(result)
            return result
        except (ValueError,ledger.LedgerError,psycopg.Error):
            return {'status':'UNDO_UNAVAILABLE','message':'Only the latest unreversed transaction can be undone'}
        finally:
            await self.emit({'type':'tool_trace','tool':'revert_transaction','phase':'finished',
                             'duration_ms':round((perf_counter()-started)*1000,2)})

    async def propose_transaction(
        self,
        candidate_json: str,
        tool_context: ToolContext,
        operation_id: str | None = None,
    ) -> dict:
        """Validate and stage proposed transaction facts for explicit merchant review. Never posts money or stock.

        Args:
            candidate_json: JSON matching SpeakSphere's transaction candidate schema.
            operation_id: Optional stable operation ID to revise an in-progress inventory adjustment.
        """
        return await self._stage(candidate_json, tool_context, 'propose_transaction', operation_id=operation_id)

    def _next_inventory_op_key(self) -> str:
        self._inventory_op_seq += 1
        return f'inv:{self._inventory_op_seq}'

    def _conversation_inventory_op_key(self) -> str:
        """Stable default key so repeated tool calls in one live session revise one draft."""
        return f'inv:conversation:{self.conversation_id}'

    def _stage_or_revise_sync(self, candidate: TransactionCandidate, op_key: str | None, fallback_source_id: str):
        svc = get_confirmation_service()
        merchant = AuthenticatedMerchant(self.merchant_id)
        if op_key and op_key in self._active_inventory_op:
            existing_cid = self._active_inventory_op[op_key]
            try:
                existing = svc._owned(merchant, existing_cid)
                if existing.status == 'AWAITING_CONFIRMATION':
                    tx = candidate.model_copy(deep=True)
                    tx.needs_clarification = False
                    tx.requires_review = False
                    tx.clarification_question = None
                    tx = BusinessValidator.validate_candidate(tx)
                    return svc.ledger.replace_reviewed_candidate(
                        self.merchant_id,
                        existing_cid,
                        existing.revision,
                        tx,
                        'Voice inventory revision',
                        svc.clock(),
                    ), op_key
            except (ConfirmationError, ValueError, ledger.LedgerError, psycopg.Error):
                pass
            op_key = self._next_inventory_op_key()

        source_id = f'voice:{self.conversation_id}:{op_key}' if op_key else fallback_source_id
        row = svc.stage(merchant, source_id, 0, candidate)
        if op_key:
            self._active_inventory_op[op_key] = row.candidate_id
            self._current_inventory_op_key = op_key
        return row, op_key

    async def _stage(self, candidate_json, tool_context, tool_name, operation_id: str | None = None):
        if len(candidate_json) > 16000 or not tool_context.function_call_id:
            return {'status': 'invalid', 'message': 'Proposal too large or missing call ID'}
        started = perf_counter()
        await self.emit({'type': 'tool_trace', 'tool': tool_name, 'phase': 'started'})
        try:
            candidate = BusinessValidator.validate_candidate(TransactionCandidate.model_validate_json(candidate_json))
            if candidate.transaction_type.value in ('unknown', 'query') or candidate.validation_status == 'REJECTED':
                return {'status': 'invalid', 'message': 'Ask the merchant to clarify the transaction'}

            is_inventory = candidate.transaction_type in _INVENTORY_TYPES
            if is_inventory:
                # Enforce inventory-adjustment boundary: no customer, payment, credit, or sale totals.
                candidate.buyer_name = None
                candidate.payments = []
                candidate.amount_paid = None
                candidate.cash_amount = None
                candidate.online_amount = None
                candidate.credit_amount = None
                candidate.total_amount = None
                candidate.subtotal = None
                candidate.tax_amount = None
                candidate.discount_amount = None
                if operation_id and operation_id.strip():
                    op_key = f'inv:{operation_id.strip()}'
                elif self._current_inventory_op_key:
                    op_key = self._current_inventory_op_key
                else:
                    op_key = self._conversation_inventory_op_key()
            else:
                op_key = None

            fallback_source_id = f'voice:{self.conversation_id}:{tool_context.function_call_id}'
            row, used_op_key = await run_in_threadpool(
                self._stage_or_revise_sync, candidate, op_key, fallback_source_id
            )
            result = {
                'type': 'candidate.updated',
                'candidate_id': row.candidate_id,
                'revision': str(row.revision),
                'status': row.status,
                'operation_id': used_op_key,
                'candidate': row.candidate.model_dump(mode='json'),
            }
            await self.emit(result)
            await self.emit({
                'type': 'tool_trace',
                'tool': tool_name,
                'phase': 'completed',
                'operation_id': used_op_key,
                'raw_transcript': row.candidate.raw_transcript,
                'quantities': [
                    {'item': it.item_name, 'quantity': it.quantity, 'unit': it.unit}
                    for it in row.candidate.items
                ],
                'duration_ms': round((perf_counter() - started) * 1000, 2),
            })
            return result
        except (ValueError, ledger.LedgerError, psycopg.Error):
            await self.emit({'type': 'tool_trace', 'tool': tool_name, 'phase': 'rejected'})
            return {'status': 'invalid', 'message': 'Proposal needs clarification or review'}

    async def inventory(self) -> dict:
        """Read this authenticated merchant's current inventory; never modifies it."""
        started = perf_counter()
        await self.emit({'type': 'tool_trace', 'tool': 'inventory', 'phase': 'started'})
        try:
            rows = await run_in_threadpool(ledger.get_inventory, self.merchant_id)
            return {'items': json.loads(json.dumps([vars(r) for r in rows[:100]], default=str))}
        finally:
            await self.emit({'type': 'tool_trace', 'tool': 'inventory', 'phase': 'finished',
                'duration_ms': round((perf_counter() - started) * 1000, 2)})
