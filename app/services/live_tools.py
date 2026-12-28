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
from app.services.catalog_resolution import CatalogClarification, combine_lines, draft_matches, normalize_bill
from app.services.customer_identity import keep_same_customer


_INVENTORY_TYPES = (TransactionType.STOCK_ADDED, TransactionType.STOCK_ADJUSTMENT)


def _item_merge_key(item):
    if item.variant_id:
        return ('vid', str(item.variant_id))
    return ('name', item.item_name.casefold(), (item.variant_label or '').strip().casefold())


class LiveTools:
    def __init__(self, merchant_id, conversation_id, emit):
        self.merchant_id, self.conversation_id, self.emit = merchant_id, conversation_id, emit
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
        await self.emit({'type':'tool_trace','tool':'commit_transaction','phase':'confirmation_required',
                         'candidate_id':candidate_id})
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
            operation_id: Stable ID for this transaction across clarification turns; use a new ID for an unrelated transaction.
        """
        return await self._stage(candidate_json, tool_context, 'propose_transaction', operation_id=operation_id)

    def _conversation_inventory_op_key(self) -> str:
        """Stable default key so repeated tool calls in one live session revise one draft."""
        return f'inv:conversation:{self.conversation_id}'

    def _draft(self, op_key):
        if op_key not in self._active_inventory_op:
            return None
        return get_confirmation_service()._owned(AuthenticatedMerchant(self.merchant_id), self._active_inventory_op[op_key])

    def _prepare_bill_sync(self, candidate: TransactionCandidate, op_key: str):
        """Check a supplier bill, pick its draft and fill in what that draft already knows.

        Returns the operation key, the variants to remove and an early answer when the bill cannot be drafted.
        """
        from app.services.postgres_ledger import _bill_number, check_supplier_bill
        svc = get_confirmation_service()
        draft = self._draft(op_key)
        waiting = draft and draft.status == 'AWAITING_CONFIRMATION' and draft.expires_at > svc.clock()
        number = _bill_number(candidate.invoice_number)
        if draft and (draft.status == 'COMMITTED' or draft.candidate.catalog_kind != 'supplier_bill' or
                      (waiting and candidate.items and number and draft.candidate.invoice_number
                       and number != _bill_number(draft.candidate.invoice_number))):
            # A saved draft, a sale or another bill must never absorb these items. A number sent alone is a correction.
            op_key = f'{op_key}:bill:{number[:40]}:{draft.candidate_id}'
            draft = self._draft(op_key)
            waiting = draft and draft.status == 'AWAITING_CONFIRMATION' and draft.expires_at > svc.clock()
        facts = candidate
        if waiting:
            facts = candidate.model_copy(update={name: getattr(candidate, name) or getattr(draft.candidate, name)
                                                 for name in ('supplier_name', 'invoice_number', 'transaction_date')})
        check = check_supplier_bill(self.merchant_id, facts)
        if check['status'] != 'OK':
            return op_key, set(), check
        if not waiting and check['waiting_candidate_id']:
            self._active_inventory_op[op_key] = check['waiting_candidate_id']
            draft, waiting = self._draft(op_key), True
        normalize_bill(candidate)
        known = draft.candidate.items if waiting else []
        removed, items = set(), []
        for item in candidate.items:
            matches = draft_matches(known, item)
            if item.quantity == 0:
                if len(matches) != 1:
                    return op_key, set(), {'status': 'ITEM_NOT_IN_DRAFT' if not matches else 'VARIANT_REQUIRED',
                        'message': f'Ask which item to remove: {item.item_name}',
                        'choices': [{'item_name': d.item_name, 'variant_label': d.variant_label} for d in matches or known]}
                removed.add(_item_merge_key(matches[0]))
                continue
            if len(matches) == 1:
                for name in ('quantity', 'unit', 'unit_cost', 'default_unit_price', 'reorder_level', 'variant_label', 'variant_id'):
                    if getattr(item, name) is None:
                        setattr(item, name, getattr(matches[0], name))
            items.append(item)
        candidate.items = items
        if not items and len(removed) == len(known):
            return op_key, set(), {'status': 'EMPTY_BILL', 'message': 'No items are left. Ask for the items to add, '
                                   'or ask the merchant to press Cancel draft on the screen.'}
        return op_key, removed, None

    def _bind_customer(self, candidate):
        if not (candidate.buyer_name or candidate.buyer_phone or candidate.customer_id):
            return candidate
        from app.services.postgres_ledger import customer_preflight
        return customer_preflight(self.merchant_id, candidate)

    def _stage_or_revise_sync(self, candidate: TransactionCandidate, op_key: str | None, fallback_source_id: str,
                              removed=frozenset()):
        svc = get_confirmation_service()
        merchant = AuthenticatedMerchant(self.merchant_id)
        if op_key and op_key in self._active_inventory_op:
            existing_cid = self._active_inventory_op[op_key]
            existing = svc._owned(merchant, existing_cid)
            if (existing.candidate.transaction_type in _INVENTORY_TYPES) != (candidate.transaction_type in _INVENTORY_TYPES):
                # A sale and a stock entry never share a draft, even when the agent repeats the operation ID.
                return self._stage_or_revise_sync(candidate, f'{op_key}:{candidate.transaction_type.value}', fallback_source_id)
            if existing.status == 'AWAITING_CONFIRMATION' and existing.expires_at > svc.clock():
                self._current_inventory_op_key = op_key
                facts = existing.candidate.model_dump()
                facts.update(candidate.model_dump(exclude_unset=True, exclude_none=True))
                old_items = {_item_merge_key(item): item for item in existing.candidate.items}
                if candidate.items or removed:
                    merged = {key: item.model_dump() for key, item in old_items.items() if key not in removed}
                    for item in candidate.items:
                        key = _item_merge_key(item)
                        merged[key] = {**merged.get(key, {}), **item.model_dump(exclude_unset=True, exclude_none=True)}
                    facts['items'] = list(merged.values())
                else:
                    facts['items'] = [item.model_dump() for item in existing.candidate.items]
                facts.update(validation_status='ACCEPTED', requires_review=False, validation_warnings=[],
                             missing_fields=[], needs_clarification=candidate.needs_clarification,
                             clarification_question=candidate.clarification_question)
                facts.update(keep_same_customer(existing.candidate, candidate))
                tx = BusinessValidator.validate_candidate(TransactionCandidate.model_validate(facts))
                tx = self._bind_customer(tx)
                return svc.ledger.replace_reviewed_candidate(
                    self.merchant_id, existing_cid, existing.revision, tx,
                    'Voice transaction clarification', svc.clock(),
                ), op_key
            if existing.status == 'COMMITTED':
                return existing, op_key
            # A cancelled or expired draft is finished, so the same operation starts a new one.
            source_id = f'voice:{self.conversation_id}:{op_key}:after:{existing_cid}'
        else:
            source_id = f'voice:{self.conversation_id}:{op_key}' if op_key else fallback_source_id
        candidate = self._bind_customer(BusinessValidator.validate_candidate(candidate))
        row = svc.stage(merchant, source_id, 0, candidate)
        if op_key:
            self._active_inventory_op[op_key] = row.candidate_id
            self._current_inventory_op_key = op_key
        return row, op_key

    async def _stage(self, candidate_json, tool_context, tool_name, operation_id: str | None = None):
        if len(candidate_json) > 32000 or not tool_context.function_call_id:
            return {'status': 'invalid', 'message': 'Proposal too large or missing call ID'}
        started = perf_counter()
        await self.emit({'type': 'tool_trace', 'tool': tool_name, 'phase': 'started'})
        try:
            candidate = TransactionCandidate.model_validate_json(candidate_json)
            if candidate.transaction_type.value in ('unknown', 'query') or candidate.validation_status == 'REJECTED':
                return {'status': 'invalid', 'message': 'Ask the merchant to clarify the transaction'}

            if candidate.supplier_bill and candidate.transaction_type == TransactionType.PURCHASE:
                candidate.transaction_type = TransactionType.STOCK_ADDED
            is_inventory = candidate.transaction_type in _INVENTORY_TYPES
            if candidate.transaction_type == TransactionType.STOCK_ADDED and candidate.invoice_number:
                candidate.supplier_bill = True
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
            op_key = (operation_id.strip()
                      if operation_id and operation_id.strip() else
                      self._current_inventory_op_key or self._conversation_inventory_op_key())
            if candidate.transaction_type == TransactionType.SALE:
                from app.services.postgres_ledger import missing_sale_items
                missing = await run_in_threadpool(missing_sale_items, self.merchant_id, candidate)
                if missing:
                    return {'status': 'NEW_ITEM_REQUIRED', 'items': missing,
                            'message': 'This item is not in your inventory yet. I am creating a new inventory item for it. Ask for canonical name, unit and standard selling price first, then call create_inventory_item. Do not ask sale or payment details yet.'}
            removed, is_bill = frozenset(), candidate.catalog_kind == 'supplier_bill'
            if is_bill:
                op_key, removed, answer = await run_in_threadpool(
                    self._prepare_bill_sync, candidate, op_key)
                if answer:
                    return answer
            from app.services.postgres_ledger import catalog_preflight
            candidate, _ = await run_in_threadpool(catalog_preflight, self.merchant_id, candidate)
            if is_bill:
                candidate.items = combine_lines(candidate.items)
            fallback_source_id = f'voice:{self.conversation_id}:{tool_context.function_call_id}'
            row, used_op_key = await run_in_threadpool(
                self._stage_or_revise_sync, candidate, op_key, fallback_source_id, removed
            )
            _, warnings = await run_in_threadpool(catalog_preflight, self.merchant_id, row.candidate)
            pending = row.status == 'AWAITING_CONFIRMATION'
            tool_context.state['active_candidate_id'] = row.candidate_id if pending else None
            tool_context.state['active_operation_id'] = used_op_key if pending else None
            result = {
                'type': 'candidate.updated',
                'candidate_id': row.candidate_id,
                'revision': str(row.revision),
                'status': ({'COMMITTED': 'POSTED'}.get(row.status, row.status) if not pending else
                           'NEEDS_REVIEW' if row.candidate.requires_review or row.candidate.needs_clarification
                           or row.candidate.validation_status != 'ACCEPTED' else 'PENDING_CONFIRMATION'),
                'operation_id': used_op_key,
                'candidate': row.candidate.model_dump(mode='json'),
                'stock_warnings': json.loads(json.dumps(warnings, default=str)),
            }
            if is_bill and not (row.candidate.invoice_number and row.candidate.supplier_name):
                result['notice'] = ('The supplier name or bill number is missing, so a repeat of this bill cannot be detected. '
                                    'Ask for it once, and tell the merchant if the bill has none.')
            if row.candidate.credit_amount and not row.candidate.customer_id and row.candidate.buyer_name:
                result['notice'] = ('This is a new customer. ' + ('' if row.candidate.buyer_phone else
                    'Ask for their phone number once, so another customer with this name is not mixed up. The merchant may skip it.'))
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
        except CatalogClarification as exc:
            return {'status': exc.status, 'message': str(exc), 'choices': exc.choices}
        except (ConfirmationError, ValueError, ledger.LedgerError, psycopg.Error):
            await self.emit({'type': 'tool_trace', 'tool': tool_name, 'phase': 'rejected'})
            return {'status': 'invalid', 'message': 'Proposal needs clarification or review'}

    async def create_inventory_item(self, item_name: str, unit: str, standard_selling_price: float,
                                    variant_label: str | None = None, unit_cost: float | None = None,
                                    reorder_level: float = 0) -> dict:
        """Create an unlisted inventory item at zero stock using merchant-supplied name, unit and standard selling price. Never records a sale or stock movement."""
        from app.services.postgres_ledger import create_inventory_item
        try:
            result = await run_in_threadpool(create_inventory_item, self.merchant_id, item_name, unit, standard_selling_price,
                                            variant_label=variant_label, unit_cost=unit_cost, reorder_level=reorder_level)
            return {'status': 'ITEM_READY', **result}
        except CatalogClarification as exc:
            return {'status': exc.status, 'message': str(exc), 'choices': exc.choices}
        except (ValueError, ledger.LedgerError, psycopg.Error):
            return {'status': 'invalid', 'message': 'Ask for a valid item name, unit and nonnegative standard selling price'}

    async def inventory(self) -> dict:
        """Read this authenticated merchant's current inventory; never modifies it."""
        started = perf_counter()
        await self.emit({'type': 'tool_trace', 'tool': 'inventory', 'phase': 'started'})
        try:
            rows = await run_in_threadpool(ledger.get_inventory, self.merchant_id)
            return {'items': json.loads(json.dumps([vars(r) for r in rows[:100]], default=str)),
                    'low_stock': json.loads(json.dumps([vars(r) for r in rows if r.below_reorder_level][:100], default=str))}
        finally:
            await self.emit({'type': 'tool_trace', 'tool': 'inventory', 'phase': 'finished',
                'duration_ms': round((perf_counter() - started) * 1000, 2)})

    async def business_brief(self) -> dict:
        """Read today's business totals and the items to restock for a spoken summary. Never modifies anything."""
        started = perf_counter()
        await self.emit({'type': 'tool_trace', 'tool': 'business_brief', 'phase': 'started'})
        try:
            day = await run_in_threadpool(ledger.get_daily_summary, self.merchant_id)
            rows = await run_in_threadpool(ledger.get_inventory, self.merchant_id)
            restock = sorted((r for r in rows if r.below_reorder_level or r.current_stock < 0),
                             key=lambda r: r.current_stock - r.reorder_level)
            return {
                'sales_count': day.sales_count, 'sales_total': str(day.sales_total),
                # Collections are already inside the cash, UPI and bank totals.
                'money_received': str(day.cash_received + day.upi_received + day.bank_received),
                'cash': str(day.cash_received), 'upi': str(day.upi_received), 'bank': str(day.bank_received),
                'credit_given': str(day.credit_extended),
                'total_customers_owe': str(day.total_receivables_outstanding),
                'restock_count': len(restock),
                'restock': [{'item': r.item_name, 'brand': r.variant_label, 'unit': r.unit,
                             'stock': str(r.current_stock), 'reorder_level': str(r.reorder_level)} for r in restock[:5]],
            }
        finally:
            await self.emit({'type': 'tool_trace', 'tool': 'business_brief', 'phase': 'finished',
                'duration_ms': round((perf_counter() - started) * 1000, 2)})

    async def recent_drafts(self) -> dict:
        """Read the merchant's latest drafts, newest first, with status WAITING, SAVED, CANCELLED, EXPIRED or UNDONE. A WAITING draft has the operation_id that changes it. Never modifies anything."""
        from app.services.postgres_ledger import recent_drafts
        started = perf_counter()
        await self.emit({'type': 'tool_trace', 'tool': 'recent_drafts', 'phase': 'started'})
        try:
            drafts = await run_in_threadpool(recent_drafts, self.merchant_id)
            for draft in drafts:
                candidate_id = draft.pop('candidate_id')
                if draft['status'] == 'WAITING':
                    # Lets this connection change a draft that an earlier connection made.
                    self._active_inventory_op[candidate_id] = draft['operation_id'] = candidate_id
            return {'drafts': json.loads(json.dumps(drafts, default=str))}
        finally:
            await self.emit({'type': 'tool_trace', 'tool': 'recent_drafts', 'phase': 'finished',
                'duration_ms': round((perf_counter() - started) * 1000, 2)})

    async def edit_inventory_item(self, variant_id: str, revision: str, request_id: str, changes_json: str) -> dict:
        """Update an explicitly requested inventory name, brand, default selling price, cost or reorder level. Read variant_id and revision from inventory first. Stock changes must be staged with stock_adjustment for owner confirmation."""
        from app.schemas.inventory import InventoryEdit
        from app.services.inventory_edit import update_inventory_item
        try:
            changes = json.loads(changes_json)
            if 'current_stock' in changes or len(changes_json) > 4000:
                raise ValueError('Stage stock corrections for confirmation')
            payload = InventoryEdit.model_validate({**changes, 'revision': revision, 'request_id': request_id})
            result = await run_in_threadpool(update_inventory_item, self.merchant_id, variant_id, payload)
            await self.emit({'type': 'inventory.updated', 'item': result.model_dump(mode='json')})
            return {'status': 'ITEM_UPDATED', 'item': result.model_dump(mode='json')}
        except CatalogClarification as exc:
            return {'status': exc.status, 'message': str(exc), 'choices': exc.choices}
        except (ValueError, ledger.LedgerError, psycopg.Error):
            return {'status': 'ITEM_CONFLICT', 'message': 'Refresh inventory and check the item, brand and requested changes.'}
