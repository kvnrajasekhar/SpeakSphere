import React from 'react';
import { AudioLines, Check } from 'lucide-react';
import { useI18n } from '../../i18n/I18nProvider';
import { flowCopy } from './flowCopy';

export function ShopkeeperCounterSVG({ greeting }) {
  return <div className="ob-shop-scene">
    {greeting && <div className="ob-greeting">{greeting}</div>}
    <svg className="ob-shopkeeper" viewBox="0 0 600 510" role="img" aria-label="A welcoming shopkeeper at a textile counter">
      <g stroke="var(--ob-illustration-ink)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M365 148h174M365 233h174M69 190h133" fill="none"/>
        <path d="M389 146l8-61h41l9 61z" fill="var(--ob-paper)"/><ellipse cx="419" cy="116" rx="9" ry="14" fill="var(--brand-accent)" stroke="none"/>
        <path d="M471 146v-39h23v39m17 0v-26h18v26" fill="var(--ob-sand)"/>
        <path d="M392 231l9-50h37l9 50m26 0 6-46h31l8 46" fill="var(--ob-paper)"/>
        <path d="M403 199h30m48 3h26" stroke="var(--brand-accent)" strokeWidth="10"/>
        <path d="M219 247q-15 14-26 72l-24 59 30 14 44-57 16-56m89-31q25 22 34 69l21 62-30 11-43-66-11-45" fill="var(--ob-paper)"/>
        <path d="M236 231l39-18h36l38 23-10 139H235z" fill="var(--brand-accent)"/>
        <path d="M275 213l17 28-24 17-15-35m58-10-19 28 22 17 20-34M292 241v133" fill="none"/>
        <path d="M275 199v25q17 17 36 0v-32" fill="var(--ob-skin)"/>
        <path d="M255 143q-7-48 36-52 48-6 48 43l-4 38q-8 38-40 39-34-4-40-39z" fill="var(--ob-skin)"/>
        <path d="M254 155q-19-46 11-65 18-19 40-8 37-6 37 30 0 16-9 37l-8-32q-28 13-55 6l-6 34z" fill="var(--ob-illustration-ink)"/>
        <path d="M272 149q6-6 13-1m23 0q8-5 13 1M294 154l-3 16h8m-22 10q16 17 31-1" fill="none"/>
        <path d="M279 155v4m34-4v4" strokeWidth="4"/>
        <path d="M166 374q-14 1-17 13l-4 14 41 8 13-19m174-7 10-8q15-1 24 10l11 13-17 11-29-19" fill="var(--ob-skin)"/>
        <path d="M69 389h414l48 33H40z" fill="var(--ob-sand)"/>
        <path d="M40 422h491v15H40zm22 15v66m448-66v66" fill="var(--ob-paper)"/>
        <path d="M90 376l10-94h86l26 94z" fill="var(--ob-paper)"/>
        <path d="M185 283h17l18 78 35 6v16h-43z" fill="var(--brand-primary)"/>
        <path d="M125 282v-45m-37 0h74v-29H88z" fill="var(--brand-primary)"/>
        <path d="M267 409l28-17h77l-21 17z" fill="var(--ob-paper)"/>
        <path d="M423 383h60q15 0 15 10t-15 10h-60q-15 0-15-10t15-10z" fill="var(--brand-primary)"/>
        <path d="M424 364h55q15 0 15 9t-15 10h-55q-15 0-15-10t15-9z" fill="var(--brand-accent)"/>
        <path d="M425 373h54m-55 20h59" fill="none"/>
      </g>
    </svg>
  </div>;
}

export function LiveInvoicePreviewSVG({ businessName, ownerName, demo = false, sale, approved = false }) {
  const { language } = useI18n();
  const c = (flowCopy[language] || flowCopy.en).receipt;
  return <section className={`ob-invoice ${demo ? 'ob-demo-invoice' : ''}`} aria-label={demo ? 'Practice draft invoice' : 'Live invoice preview'}>
    <div className="ob-invoice-brand"><span className="ob-receipt-icon"><AudioLines size={19}/></span><span>{demo ? c.practice : c.preview}</span>{approved && <Check size={18}/>}</div>
    <h2 data-testid="invoice-business-name">{businessName || c.shop}</h2>
    <p>{ownerName || c.owner}{demo ? ` / ${c.only}` : ''}</p>
    <div className="ob-invoice-row ob-invoice-label"><span>{c.item}</span><span>{c.qty}</span><span>{c.amount}</span></div>
    <div className="ob-invoice-row"><span>{demo ? sale?.itemName : <i className="ob-skeleton"/>}</span><span>{demo ? sale?.quantity : '—'}</span><span>{demo ? `₹${sale?.total.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '—'}</span></div>
    {!demo && <div className="ob-invoice-row"><i className="ob-skeleton"/><span>—</span><span>—</span></div>}
    <div className="ob-invoice-total"><span>{demo ? `${c.total} / ${sale?.payment}` : c.total}</span><strong>{demo ? `₹${sale?.total.toLocaleString('en-IN', { maximumFractionDigits: 2 })}` : '₹0'}</strong></div>
    <div className="ob-invoice-note">{demo ? (approved ? c.approved : c.review) : c.future}</div>
  </section>;
}

export function ConfettiBurst() {
  return <div className="ob-confetti" aria-hidden="true">{Array.from({ length: 24 }, (_, i) => <i key={i} style={{ '--x': `${8 + (i % 6) * 16 + (i % 3) * 2}%`, '--y': `${8 + Math.floor(i / 6) * 24 + (i % 2) * 7}%`, '--rotation': `${i * 43}deg`, '--delay': `${i % 5 * 35}ms` }}/>)}</div>;
}

export function ReadyVisual() {
  return <div className="ob-ready-visual"><ConfettiBurst/><div className="ob-ready-pill"><AudioLines size={38}/><div><span><strong>Voice counter</strong> active &amp; ready</span><div className="ob-ready-track"><span/></div></div></div></div>;
}
