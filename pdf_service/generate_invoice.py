"""Committed-sale PDF generation, independent of ledger writes and Meta delivery."""
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
from itertools import groupby
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from typing import Literal, Protocol
from unicodedata import normalize
from xml.sax.saxutils import escape

from pydantic import BaseModel, ConfigDict, Field, model_validator
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER, TA_RIGHT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, KeepTogether

from app.services.confirmation import AuthenticatedMerchant


class InvoiceItem(BaseModel):
    model_config = ConfigDict(frozen=True, allow_inf_nan=False)
    name: str = Field(min_length=1)
    quantity: Decimal = Field(gt=0)
    unit: str = "pieces"
    unit_price: Decimal = Field(ge=0, decimal_places=2)
    discount: Decimal = Field(default=Decimal("0"), ge=0, decimal_places=2)
    line_total: Decimal = Field(ge=0, decimal_places=2)

    @model_validator(mode="after")
    def reconcile(self):
        expected = (self.quantity * self.unit_price).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) - self.discount
        if expected != self.line_total:
            raise ValueError("Committed item amounts do not reconcile")
        return self


class CommittedSale(BaseModel):
    """Read model supplied from persisted data, never from extractor output.

    These invoice fields are deliberately separate from the existing database
    schema. The ledger adapter must join the committed sale and party snapshots.
    """
    model_config = ConfigDict(frozen=True, allow_inf_nan=False)
    merchant_id: str = Field(min_length=1)
    transaction_id: str = Field(min_length=1)
    status: Literal["COMMITTED"]
    intent: Literal["SALE_INVOICE"]
    merchant_name: str = Field(min_length=1)
    merchant_address: str = ""
    merchant_phone: str = ""
    buyer_name: str = Field(min_length=1)
    buyer_address: str = ""
    buyer_phone: str = ""
    invoice_number: str = Field(min_length=1)
    invoice_date: date
    currency: str = Field(pattern=r"^[A-Z]{3}$")
    items: tuple[InvoiceItem, ...] = Field(min_length=1)
    subtotal: Decimal = Field(ge=0, decimal_places=2)
    discount: Decimal = Field(default=Decimal("0"), ge=0, decimal_places=2)
    tax: Decimal = Field(default=Decimal("0"), ge=0, decimal_places=2)
    total: Decimal = Field(ge=0, decimal_places=2)
    paid: Decimal = Field(ge=0, decimal_places=2)
    due: Decimal = Field(ge=0, decimal_places=2)
    payments: tuple[tuple[str, Decimal], ...] = ()

    @model_validator(mode="after")
    def reconcile(self):
        if sum((i.line_total for i in self.items), Decimal(0)) != self.subtotal:
            raise ValueError("Committed invoice subtotal differs from line totals")
        if self.subtotal - self.discount + self.tax != self.total:
            raise ValueError("Committed invoice total does not reconcile")
        if self.paid + self.due != self.total:
            raise ValueError("Committed paid and due differ from total")
        return self


class InvoiceArtifact(BaseModel):
    model_config = ConfigDict(frozen=True)
    merchant_id: str
    transaction_id: str
    storage_key: str
    sha256: str
    filename: str
    content_type: Literal["application/pdf"] = "application/pdf"


class InvoiceRepository(Protocol):
    def get_committed_sale(self, merchant_id: str, transaction_id: str) -> CommittedSale: ...
    def associate_invoice(self, merchant_id: str, transaction_id: str,
                          artifact: InvoiceArtifact) -> InvoiceArtifact:
        """Atomically attach once to a COMMITTED sale; return existing artifact on retry."""
        ...


class ArtifactStore(Protocol):
    def put_if_absent(self, key: str, content: bytes) -> None: ...


class LocalArtifactStore:
    """Atomic, immutable local storage for development or a shared durable volume.

    Production deployments should inject a durable object-store implementation.
    This is storage only; it does not implement ledger or database behavior.
    """
    def __init__(self, root: str | Path):
        self.root = Path(root)

    def put_if_absent(self, key: str, content: bytes) -> None:
        if not re.fullmatch(r"[a-f0-9]{64}/[a-f0-9]{64}\.pdf", key):
            raise ValueError("Invalid artifact key")
        target = self.root / key
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = None
        try:
            with NamedTemporaryFile(dir=target.parent, delete=False) as stream:
                temp = Path(stream.name)
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            try:
                os.link(temp, target)  # Atomic publish; readers never see partial PDFs.
            except FileExistsError:
                if target.read_bytes() != content:
                    raise ValueError("Existing artifact content differs")
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)


_PDF_FONTS = ("NotoSans", "NotoSansDevanagari", "NotoSansTelugu", "NotoSansTamil")


@lru_cache(maxsize=1)
def _register_pdf_fonts():
    for name in _PDF_FONTS:
        pdfmetrics.registerFont(
            TTFont(name, Path(__file__).with_name("fonts") / f"{name}-Regular.ttf")
        )


class _DocumentParagraph(Paragraph):
    actual_text = None
    bold = False

    def split(self, availWidth, availHeight):
        parts = super().split(availWidth, availHeight)
        if self.actual_text is not None and len(parts) > 1:
            parts[0].actual_text = self.actual_text
            for continuation in parts[1:]:
                continuation.actual_text = ""
        return parts

    def draw(self):
        if not self.bold:
            return self._draw_text()
        # Only regular fonts are bundled, so a thin outline makes the text bold in every script.
        self.canv.saveState()
        self.canv.setStrokeColor(self.style.textColor)
        self.canv.setLineWidth(self.style.fontSize * .035)
        self.canv.addLiteral("2 Tr")
        self._draw_text()
        self.canv.restoreState()

    def _draw_text(self):
        if self.actual_text is None:
            return super().draw()
        # HarfBuzz output can contain private glyph codes. Preserve the source for PDF search and copy.
        unicode_hex = self.actual_text.encode("utf-16-be").hex()
        self.canv.addLiteral(f"/Span << /ActualText <FEFF{unicode_hex}> >> BDC")
        super().draw()
        self.canv.addLiteral("EMC")


def _paragraph(value, style):
    text = normalize("NFC", str(value)).replace("\r\n", "\n").replace("\r", "\n")
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]", "", text)

    def script_font(char):
        code = ord(char)
        if 0x0900 <= code <= 0x097F or 0xA8E0 <= code <= 0xA8FF:
            return "NotoSansDevanagari"
        if 0x0C00 <= code <= 0x0C7F:
            return "NotoSansTelugu"
        if 0x0B80 <= code <= 0x0BFF:
            return "NotoSansTamil"
        return None

    runs = []
    has_indic_text = False
    # ReportLab garbles a word that changes font inside it, such as a comma or bracket next to Telugu,
    # so the whole word uses the Indic font where it can, and a space is printed where the font must change.
    for word in re.split(r"(\s+)", text):
        indic = next(filter(None, map(script_font, word)), None)

        def font_for(char):
            own = script_font(char)
            if own or not indic:
                return own or _PDF_FONTS[0]
            joiner = char in "\u200c\u200d"
            return indic if joiner or ord(char) in pdfmetrics.getFont(indic).face.charToGlyph else _PDF_FONTS[0]

        has_indic_text |= indic is not None
        parts = []
        for name, chars in groupby(word, font_for):
            content = escape("".join(chars)).replace("\n", "<br/>")
            parts.append(content if name == _PDF_FONTS[0] else f'<font name="{name}">{content}</font>')
        runs.append(" ".join(parts))
    paragraph = _DocumentParagraph("".join(runs), style)
    if has_indic_text:
        paragraph.actual_text = text
    return paragraph


_TEAL, _INK, _GREY, _LINE = (colors.HexColor(c) for c in ("#17625A", "#1F2A29", "#5F6B69", "#D5DCDA"))
_AMBER, _AMBER_TINT, _TEAL_TINT = (colors.HexColor(c) for c in ("#92400E", "#FEF3C7", "#EEF5F3"))
_ONES = ("Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen Fifteen "
         "Sixteen Seventeen Eighteen Nineteen").split()
_TENS = "Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety".split()


def _words(n):
    """A whole number in Indian English, with lakh and crore."""
    if n < 20:
        return _ONES[n]
    if n < 100:
        return _TENS[n // 10 - 2] + (f" {_ONES[n % 10]}" if n % 10 else "")
    size, name = next(x for x in ((10**7, "Crore"), (10**5, "Lakh"), (1000, "Thousand"), (100, "Hundred")) if n >= x[0])
    return f"{_words(n // size)} {name}" + (f" {_words(n % size)}" if n % size else "")


def _rupees_in_words(amount):
    rupees, paise = divmod(int(amount * 100), 100)
    return (f"{_words(rupees)} {'Rupee' if rupees == 1 else 'Rupees'}"
            + (f" and {_words(paise)} Paise" if paise else "") + " Only")


def _money(amount, currency):
    if currency != "INR":
        return f"{currency} {amount:,.2f}"
    whole, paise = f"{amount:.2f}".split(".")
    return f"₹{re.sub(r'(?<=[0-9])(?=(?:[0-9]{2})*[0-9]{3}$)', ',', whole)}.{paise}"


def _phone(number):
    return re.sub(r"^\+91(\d{5})(\d{5})$", r"+91 \1 \2", number)


def _text(value, size=9.5, color=_INK, align=0, bold=False):
    _register_pdf_fonts()
    paragraph = _paragraph(value, ParagraphStyle(
        "Invoice", fontName=_PDF_FONTS[0], fontSize=size, leading=size * 1.45, textColor=color,
        alignment=align, splitLongWords=True, shaping=True))
    paragraph.bold = bold
    return paragraph


def _columns(cells, widths, *style):
    """One row of side-by-side blocks without borders."""
    return Table([cells], colWidths=widths, style=TableStyle([
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("VALIGN", (0, 0), (-1, -1), "TOP"), *style]))


def render_invoice(sale: CommittedSale) -> bytes:
    """Render an already verified database read model. Never label it GST compliant."""
    margin, white = 42, colors.white
    width = A4[0] - 2 * margin

    def money(value):
        return _money(value, sale.currency)

    header = _columns([
        [_text(sale.merchant_name, 19, _TEAL, bold=True),
         *([_text(sale.merchant_address, 9, _GREY)] if sale.merchant_address else []),
         *([_text(f"Phone: {_phone(sale.merchant_phone)}", 9, _GREY)] if sale.merchant_phone else [])],
        [_text("INVOICE", 21, align=TA_RIGHT, bold=True),
         _text(f"Invoice No: {sale.invoice_number}", align=TA_RIGHT),
         _text(f"Date: {sale.invoice_date:%d %b %Y}", align=TA_RIGHT)],
    ], [width * .62, width * .38], ("LINEBELOW", (0, 0), (-1, 0), 1.6, _TEAL), ("BOTTOMPADDING", (0, 0), (-1, -1), 12))

    status = "PAID" if not sale.due else "PARTLY PAID" if sale.paid else "ON CREDIT"
    tone, tint = (_AMBER, _AMBER_TINT) if sale.due else (_TEAL, _TEAL_TINT)
    badge = Table([[_text(status, 9, tone, TA_CENTER, True)]], colWidths=[92], style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), tint), ("BOX", (0, 0), (-1, -1), .6, tone),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
    bill_to = _columns([
        [_text("BILL TO", 8, _GREY), _text(sale.buyer_name, 12.5, bold=True),
         *([_text(sale.buyer_address, 9, _GREY)] if sale.buyer_address else []),
         _text(f"Phone: {_phone(sale.buyer_phone)}")],  # The label stays when no number is saved.
        badge,
    ], [width * .7, width * .3], ("ALIGN", (1, 0), (1, 0), "RIGHT"))

    rows = [[_text(label, 9, white, align, True) for label, align in
             (("#", 0), ("Item", 0), ("Qty", TA_RIGHT), ("Rate", TA_RIGHT), ("Amount", TA_RIGHT))]]
    for number, item in enumerate(sale.items, 1):
        name = f"{item.name}\nDiscount: {money(item.discount)}" if item.discount else item.name
        rows.append([_text(number), _text(name), _text(f"{item.quantity} {item.unit}", align=TA_RIGHT),
                     _text(money(item.unit_price), align=TA_RIGHT), _text(money(item.line_total), align=TA_RIGHT)])
    # Only a name that could fill a page may break inside its row. Otherwise the heading repeats mid-page.
    long_name = any(len(item.name) > 800 for item in sale.items)
    items = Table(rows, colWidths=[32, width - 300, 84, 88, 96], repeatRows=1, splitInRow=long_name, style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), _TEAL), ("LINEBELOW", (0, 1), (-1, -1), .5, _LINE),
        ("BOX", (0, 0), (-1, -1), .6, _LINE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))

    def amount_row(label, value, size=9.5, color=_INK, bold=False):
        return [_text(label, size, color if bold else _GREY, bold=bold), _text(value, size, color, TA_RIGHT, bold)]
    totals = [amount_row("Subtotal", money(sale.subtotal))]
    if sale.discount:
        totals.append(amount_row("Discount", f"- {money(sale.discount)}"))
    if sale.tax:
        totals.append(amount_row("Tax", money(sale.tax)))
    bar = len(totals)
    totals += [amount_row("Total", money(sale.total), 12, white, True), amount_row("Paid", money(sale.paid)),
               amount_row("Balance due", money(sale.due), 10.5, bold=True)]
    totals = Table(totals, colWidths=[100, width * .44 - 100], style=TableStyle([
        ("BACKGROUND", (0, bar), (-1, bar), _TEAL), ("LINEABOVE", (0, bar + 2), (-1, bar + 2), .6, _LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    paid_by = [(method if method == "UPI" else method.replace("_", " ").capitalize(), amount)
               for method, amount in sale.payments] + ([("Credit", sale.due)] if sale.due else [])
    details = [*([_text("AMOUNT IN WORDS", 8, _GREY), _text(_rupees_in_words(sale.total), 10), Spacer(1, 12)]
                 if sale.currency == "INR" else []),
               _text("PAYMENT DETAILS", 8, _GREY),
               *(_text(f"{name}: {money(amount)}", 10) for name, amount in paid_by)]
    closing = KeepTogether([
        _columns([details, totals], [width * .56, width * .44], ("RIGHTPADDING", (0, 0), (0, 0), 18)),
        Spacer(1, 40),
        _columns([_text("Thank you for your business!", 10.5, _TEAL, bold=True),
                  [_text(f"For {sale.merchant_name}", align=TA_RIGHT), Spacer(1, 38),
                   _text("Authorised signature", 8.5, _GREY, TA_RIGHT)]],
                 [width * .5, width * .5], ("VALIGN", (0, 0), (0, 0), "BOTTOM"))])

    def footer(canvas, document):
        canvas.setStrokeColor(_LINE)
        canvas.line(margin, 44, A4[0] - margin, 44)
        canvas.setFont(_PDF_FONTS[0], 7.5)
        canvas.setFillColor(_GREY)
        canvas.drawString(margin, 31, "This is not a GST tax invoice.")
        canvas.drawCentredString(A4[0] / 2, 31, "Made with SpeakSphere")
        canvas.drawRightString(A4[0] - margin, 31, f"Page {document.page}")

    output = BytesIO()
    SimpleDocTemplate(output, pagesize=A4, leftMargin=margin, rightMargin=margin, topMargin=margin, bottomMargin=58,
                      title=f"Invoice {sale.invoice_number}", author=sale.merchant_name, invariant=1).build(
        [header, Spacer(1, 14), bill_to, Spacer(1, 16), items, Spacer(1, 16), closing],
        onFirstPage=footer, onLaterPages=footer)
    return output.getvalue()


def generate_transaction_pdf(merchant_id: str, txn_id: str) -> tuple[bytes, str]:
    """Render the immutable invoice snapshot of a committed sale."""
    from app.services.persistence import invoice_repository

    sale = invoice_repository().get_committed_sale(str(merchant_id), str(txn_id))
    return render_invoice(sale), f"invoice-{str(txn_id)[:8]}.pdf"


class InvoiceService:
    def __init__(self, repository: InvoiceRepository, artifacts: ArtifactStore):
        self.repository = repository
        self.artifacts = artifacts

    def generate_document(self, authenticated_merchant: AuthenticatedMerchant,
                          transaction_id: str) -> InvoiceArtifact:
        if not isinstance(authenticated_merchant, AuthenticatedMerchant) or not authenticated_merchant.merchant_id:
            raise ValueError("Authenticated merchant required")
        merchant_id = authenticated_merchant.merchant_id
        sale = self.repository.get_committed_sale(merchant_id, transaction_id)
        # Revalidate even if a custom repository used model_construct or an unsafe cache.
        sale = CommittedSale.model_validate(sale.model_dump())
        if sale.merchant_id != merchant_id or sale.transaction_id != transaction_id:
            raise ValueError("Committed sale unavailable for this merchant")
        content = render_invoice(sale)
        digest = sha256(content).hexdigest()
        association = sha256(f"{merchant_id}\0{transaction_id}".encode()).hexdigest()
        key = f"{association}/{digest}.pdf"
        self.artifacts.put_if_absent(key, content)
        artifact = InvoiceArtifact(merchant_id=merchant_id, transaction_id=transaction_id,
                                   storage_key=key, sha256=digest,
                                   filename=f"invoice-{association[:16]}.pdf")
        # Separate from sale posting: failure here can only require a document retry.
        attached = self.repository.associate_invoice(merchant_id, transaction_id, artifact)
        if attached.merchant_id != merchant_id or attached.transaction_id != transaction_id:
            raise ValueError("Invalid invoice association returned by repository")
        return attached
