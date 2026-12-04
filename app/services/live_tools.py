"""Live-agent tools. Identity is captured by the server, never supplied by Gemini."""
import json
from uuid import UUID
import psycopg
from time import perf_counter
from fastapi.concurrency import run_in_threadpool
from google.adk.tools import ToolContext
from app.schemas.transaction import TransactionCandidate
from app.services.confirmation import AuthenticatedMerchant, get_confirmation_service
from app.services.persistence import ledger
from app.services.validator import BusinessValidator


class LiveTools:
    def __init__(self, merchant_id, conversation_id, emit):
        self.merchant_id, self.conversation_id, self.emit = merchant_id, conversation_id, emit

    async def resolve_or_stage_item(self, candidate_json: str, tool_context: ToolContext) -> dict:
        """Resolve product variants and stage transaction facts for owner read-back; never posts."""
        return await self._stage(candidate_json, tool_context,'resolve_or_stage_item')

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

    async def propose_transaction(self, candidate_json: str, tool_context: ToolContext) -> dict:
        """Validate and stage proposed transaction facts for explicit merchant review. Never posts money or stock.

        Args:
            candidate_json: JSON matching SpeakSphere's transaction candidate schema.
        """
        return await self._stage(candidate_json,tool_context,'propose_transaction')

    async def _stage(self,candidate_json,tool_context,tool_name):
        if len(candidate_json) > 16000 or not tool_context.function_call_id:
            return {'status': 'invalid', 'message': 'Proposal too large or missing call ID'}
        started = perf_counter()
        await self.emit({'type': 'tool_trace', 'tool': tool_name, 'phase': 'started'})
        try:
            candidate = BusinessValidator.validate_candidate(TransactionCandidate.model_validate_json(candidate_json))
            if candidate.transaction_type.value in ('unknown', 'query') or candidate.validation_status == 'REJECTED':
                return {'status': 'invalid', 'message': 'Ask the merchant to clarify the transaction'}
            row = await run_in_threadpool(get_confirmation_service().stage,
                AuthenticatedMerchant(self.merchant_id),
                f'voice:{self.conversation_id}:{tool_context.function_call_id}', 0, candidate)
            result = {'type': 'candidate.updated', 'candidate_id': row.candidate_id,
                'revision': str(row.revision), 'status': row.status,
                'candidate': row.candidate.model_dump(mode='json')}
            await self.emit(result)
            await self.emit({'type': 'tool_trace', 'tool': tool_name, 'phase': 'completed',
                'duration_ms': round((perf_counter() - started) * 1000, 2)})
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
