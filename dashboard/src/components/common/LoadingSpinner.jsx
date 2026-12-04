import React from 'react';
import { RefreshCw } from 'lucide-react';

export default function LoadingSpinner({ size = 'md', text = 'Loading…' }) {
  const iconSizes = {
    sm: 'w-4 h-4',
    md: 'w-6 h-6',
    lg: 'w-8 h-8',
  };

  return (
    <div role="status" className="flex flex-col items-center justify-center p-8 space-y-3 text-inkSecondary">
      <RefreshCw className={`${iconSizes[size] || iconSizes.md} animate-spin text-tealBrand`} aria-hidden="true" />
      {text && <span className="text-sm font-medium">{text}</span>}
    </div>
  );
}
