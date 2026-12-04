import React from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export default function AlertBanner({ actionMessage, onClose }) {
  if (!actionMessage) return null;

  const type = actionMessage.type || 'info';
  const styles =
    type === 'error'
      ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
      : type === 'success'
      ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#166534]'
      : 'bg-tealBrand-tint border-[#B9D8D4] text-ink';

  const Icon = type === 'error' ? AlertCircle : type === 'success' ? CheckCircle2 : Info;

  return (
    <div
      role={type === 'error' ? 'alert' : 'status'}
      className={`border-b ${styles}`}
    >
      <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2.5 text-sm font-medium flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span className="break-words">{actionMessage.text}</span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-lg hover:bg-black/5 shrink-0"
            aria-label="Close notification"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
