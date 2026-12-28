"""The spoken brief reports ledger totals once and never misses a low item."""
import asyncio
from decimal import Decimal
from uuid import uuid4

from app.schemas.transaction import TransactionCandidate
from app.services import live_tools, postgres_ledger as ledger
from tests.test_identity_postgres import account
from tests.test_risk_analyst import credit_sale, post


def test_brief_totals_and_restock_beyond_first_hundred_items(account, monkeypatch):
    _, db, mid, _ = account
    for _ in range(101):
        ledger.create_inventory_item(mid, f'A{uuid4().hex}', 'pieces', 10, variant_label='Unbranded', reorder_level=0, db=db)
    post(db, mid, credit_sale(total=5000, paid=1000, item='Turmeric'), 'sale')
    post(db, mid, TransactionCandidate(transaction_type='payment_received', validation_status='ACCEPTED', buyer_name='Ravi',
        total_amount=500, amount_paid=500, payments=[dict(method='upi', amount=500)], payment_status='paid'), 'collection')
    monkeypatch.setattr(ledger, 'get_db', lambda: db)
    events = []

    async def emit(event):
        events.append(event)

    brief = asyncio.run(live_tools.LiveTools(mid, 'conversation', emit).business_brief())
    assert brief['sales_count'] == 1
    assert Decimal(brief['sales_total']) == 5000
    assert Decimal(brief['money_received']) == 1500  # 1000 cash with the sale and 500 collected by UPI
    assert Decimal(brief['credit_given']) == 4000
    assert Decimal(brief['total_customers_owe']) == 3500
    assert brief['restock'][0]['item'] == 'Turmeric' and Decimal(brief['restock'][0]['stock']) == -1
    assert [e['phase'] for e in events] == ['started', 'finished']
