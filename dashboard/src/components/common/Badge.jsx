import React from 'react';

export default function Badge({ children, variant = 'neutral', className = '' }) {
  const styles = {
    teal: 'bg-tealBrand-tint text-tealBrand border-[#B9D8D4]',
    emerald: 'bg-[#ECFDF5] text-[#15803D] border-[#A7F3D0]',
    amber: 'bg-[#FEF3C7] text-[#92400E] border-[#FCD34D]',
    rose: 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]',
    sky: 'bg-[#E0F2FE] text-[#075985] border-[#BAE6FD]',
    slate: 'bg-surfaceMuted text-inkSecondary border-stoneBorder',
    neutral: 'bg-surfaceMuted text-inkSecondary border-stoneBorder',
  };

  const selectedStyle = styles[variant] || styles.neutral;

  return (
    <span
      className={`px-2.5 py-0.5 rounded-full text-xs font-medium border inline-flex items-center gap-1.5 leading-snug ${selectedStyle} ${className}`}
    >
      {children}
    </span>
  );
}
