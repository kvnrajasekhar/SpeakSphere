"""Live-agent tools. Identity is captured by the server, never supplied by Gemini."""
import json
from fastapi.concurrency import run_in_threadpool
from google.adk.tools import ToolContext
from app.schemas.transaction import TransactionCandidate
from app.services.confirmation import AuthenticatedMerchant, get_confirmation_service
from app.services.persistence import ledger
from app.services.validator import BusinessValidator


class LiveTools:
    def __init__(self, merchant_id, conversation_id, emit):
        self.merchant_id, self.conversation_id, self.emit = merchant_id, conversation_id, emit

    async def propose_transaction(self, candidate_json: str, tool_context: ToolContext) -> dict:
        """Validate and stage proposed transaction facts for explicit merchant review. Never posts money or stock.

        Args:
            candidate_json: JSON matching SpeakSphere's transaction candidate schema.
        """
        if len(candidate_json) > 16000 or not tool_context.function_call_id:
            return {'status': 'invalid', 'message': 'Proposal too large or missing call ID'}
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
            return result
        except (ValueError, ledger.LedgerError):
            return {'status': 'invalid', 'message': 'Proposal needs clarification or review'}

    async def inventory(self) -> dict:
        """Read this authenticated merchant's current inventory; never modifies it."""
        rows = await run_in_threadpool(ledger.get_inventory, self.merchant_id)
        return {'items': json.loads(json.dumps([vars(r) for r in rows[:100]], default=str))}
