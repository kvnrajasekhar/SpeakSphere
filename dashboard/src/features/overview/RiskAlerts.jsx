import React, { useEffect, useRef, useState } from 'react';
import { ShieldAlert, Sparkles } from 'lucide-react';
import Badge from '../../components/common/Badge';
import { explainRiskAlerts, fetchRiskAlerts } from '../../api/dashboardApi';
import { formatInr } from '../../i18n/translations';

const BADGE = { OVER_LIMIT: 'rose', NEAR_LIMIT: 'amber', BELOW_COST: 'rose', POSSIBLE_DUPLICATE: 'amber' };
const MONEY = ['balance', 'credit_given', 'limit', 'price', 'cost', 'loss', 'amount'];

function describe(alert, language, copy) {
  const template = copy[`${alert.kind}_detail`] || copy[`${alert.period}_detail`] || copy.creditDetail;
  return template.replace(/\{(\w+)\}/g, (_, key) => {
    if (key === 'customer') return alert.customer || copy.walkIn;
    if (key === 'minutes') return Math.max(1, alert.minutes);
    return MONEY.includes(key) ? formatInr(alert[key], language) : alert[key];
  });
}

export default function RiskAlerts({ refreshKey, language = 'en', t }) {
  const copy = t.risk;
  const [alerts, setAlerts] = useState(null);
  const [failed, setFailed] = useState(false);
  const [brief, setBrief] = useState(null);
  const [explaining, setExplaining] = useState(false);
  const [explainFailed, setExplainFailed] = useState(false);
  const latestRequest = useRef(0);

  useEffect(() => {
    let current = true;
    fetchRiskAlerts()
      .then((rows) => {
        if (!current) return;
        setAlerts(rows);
        setFailed(false);
      })
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [refreshKey]);

  // An explanation belongs to one set of alert values in one language. A late reply for another is ignored.
  const alertValues = JSON.stringify(alerts);
  useEffect(() => {
    latestRequest.current += 1;
    setBrief(null);
    setExplaining(false);
    setExplainFailed(false);
  }, [alertValues, language]);

  const handleExplain = async () => {
    latestRequest.current += 1;
    const request = latestRequest.current;
    setExplaining(true);
    setExplainFailed(false);
    let result = null;
    try {
      result = await explainRiskAlerts(language);
    } catch {
      // Handled below: no result means the explanation failed.
    }
    if (latestRequest.current !== request) return;
    setBrief(result);
    setExplainFailed(!result);
    setExplaining(false);
  };

  return (
    <section className="space-y-3" aria-labelledby="risk-alerts-title">
      <h2 id="risk-alerts-title" className="text-base font-semibold text-ink flex items-center gap-2">
        <ShieldAlert className="w-4 h-4 text-tealBrand" aria-hidden="true" />
        <span>{copy.title}</span>
      </h2>

      <div className="bg-surface border border-stoneBorder rounded-xl p-3 space-y-2">
        {failed && <p role="alert" className="p-2 text-sm text-inkSecondary">{copy.failed}</p>}
        {!failed && alerts?.length === 0 && (
          <p className="text-center p-4 text-sm text-inkSecondary">{copy.none}</p>
        )}
        {brief?.summary && <p className="p-2 text-sm text-ink">{brief.summary}</p>}
        {(alerts || []).map((alert) => {
          const detail = brief?.alerts?.[alert.id];
          return (
            <div key={alert.id} className="p-3 rounded-lg bg-surfaceMuted border border-stoneBorder space-y-1.5 text-sm">
              <Badge variant={BADGE[alert.kind]}>{copy[alert.kind]}</Badge>
              <p className="text-ink break-words">{describe(alert, language, copy)}</p>
              {detail && (
                <div className="pt-1.5 border-t border-stoneBorder space-y-1 text-inkSecondary">
                  <p>{detail.explanation}</p>
                  <p>
                    <span className="font-semibold text-ink">{copy.next}:</span> {detail.action}
                  </p>
                </div>
              )}
            </div>
          );
        })}
        {alerts?.length > 0 && !brief && (
          <button
            type="button"
            onClick={handleExplain}
            disabled={explaining}
            className="w-full min-h-[44px] px-4 py-2 rounded-lg border border-stoneBorder bg-surface hover:bg-surfaceHover text-ink text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-60"
          >
            <Sparkles className="w-4 h-4 text-tealBrand" aria-hidden="true" />
            <span>{explaining ? copy.explaining : copy.explain}</span>
          </button>
        )}
        {explainFailed && <p role="alert" className="p-2 text-sm text-inkSecondary">{copy.explainFailed}</p>}
      </div>
    </section>
  );
}
