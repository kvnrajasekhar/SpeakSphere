"""A sale is saved without an invoice. The owner asks for one, now or later, and checks the printed name."""
from io import BytesIO

from pypdf import PdfReader

from app.api.v1 import dashboard_endpoints, workflow_endpoints
from app.services import invoice_worker, postgres_ledger as ledger, reversal
from config import settings
from pdf_service import generate_transaction_pdf
from tests.test_identity_postgres import account
from tests.test_same_name_customers import ONE, TWO, shop


def test_invoice_is_made_only_when_asked_and_keeps_its_first_name(shop, monkeypatch, tmp_path):
    monkeypatch.setattr(settings, 'INVOICE_LOCAL_ROOT', str(tmp_path))
    shop.client.app.include_router(workflow_endpoints.router, prefix='/api/v1')
    first = shop.confirm(shop.stage('Ravi', 'a', buyer_phone=ONE))
    second = shop.confirm(shop.stage('Ravi', 'b', credit=40, buyer_phone=TWO, new_customer=True))
    assert invoice_worker.claim_and_process_invoices(shop.mid)['processed'] == 0
    assert [t['invoice_number'] for t in ledger.list_transactions(shop.mid)] == [None, None]
    url = f'/api/v1/workflow/invoices/{second.transaction_id}'
    assert shop.client.get(url + '/pdf').status_code == 404
    assert shop.client.post(url + '/retry').status_code == 404
    assert shop.client.post(url, json={'buyer_name': '  '}).status_code == 422

    ledger.set_shop_address(shop.mid, '12 Market Street', db=shop.db)
    made = shop.client.post(url, json={'buyer_name': ' Ravi Kumar Traders '}).json()
    assert (made['invoice_number'], made['status']) == ('INV-000001', 'GENERATED')
    # A double press, or another name later, changes nothing.
    assert shop.client.post(url, json={'buyer_name': 'Somebody Else'}).json()['sha256'] == made['sha256']
    text = PdfReader(BytesIO(shop.client.get(url + '/pdf').content)).pages[0].extract_text()
    for expected in ('INV-000001', 'Ravi Kumar Traders', 'Rice', 'Cash: ₹60.00', 'Credit: ₹40.00', 'PARTLY PAID',
                     'One Hundred Rupees Only', '12 Market Street', 'Phone: +91 91234 56780'):
        assert expected in text
    for private in (second.transaction_id, 'Somebody Else'):
        assert private not in text
    assert shop.customers() == [('Ravi', '3210', 100), ('Ravi', '6780', 40)]  # the credit book keeps its name

    # The older sale can still get the next number.
    older = shop.client.post(f'/api/v1/workflow/invoices/{first.transaction_id}', json={'buyer_name': 'Ravi'}).json()
    assert older['invoice_number'] == 'INV-000002'


def test_only_a_sale_that_stands_can_get_an_invoice(shop):
    shop.client.app.include_router(workflow_endpoints.router, prefix='/api/v1')
    sale = shop.confirm(shop.stage('Ravi', 'a'))
    undo = reversal.stage(shop.mid, sale.transaction_id, 'undo')
    done = reversal.confirm(shop.mid, undo['candidate_id'], undo['revision'], 'undo')
    ask = lambda txn: shop.client.post(f'/api/v1/workflow/invoices/{txn}', json={'buyer_name': 'Ravi'}).status_code
    assert ask(sale.transaction_id) == 409
    assert ask(done['transaction_id']) == 404
    assert ask('00000000-0000-0000-0000-000000000000') == 404
    assert next(t for t in ledger.list_transactions(shop.mid) if t['txn_id'] == sale.transaction_id)['undone']


def test_phone_label_stays_when_no_number_is_saved(shop):
    sale = shop.confirm(shop.stage('Ravi', 'a'))
    ledger.create_invoice(shop.mid, sale.transaction_id, 'Ravi', db=shop.db)
    content, _ = generate_transaction_pdf(shop.mid, sale.transaction_id)
    lines = [line.strip() for line in PdfReader(BytesIO(content)).pages[0].extract_text().splitlines()]
    assert 'Phone:' in lines


def test_shop_address_route(shop):
    shop.client.app.include_router(dashboard_endpoints.router, prefix='/api/v1')
    url = '/api/v1/dashboard/shop-address'
    assert shop.client.get(url).json() == {'address': None}
    assert shop.client.post(url, json={'address': ' 12 Market Street '}).json() == {'address': '12 Market Street'}
    assert shop.client.get(url).json() == {'address': '12 Market Street'}
