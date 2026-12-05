import React from 'react';

export default function Footer({ t }) {
  return (
    <footer className="border-t border-stoneBorder bg-surface py-2 px-4 sm:px-6 text-xs text-inkSecondary shrink-0">
      <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-1">
        <div>{t.footer.tagline}</div>
        <div className="text-inkSecondary">{t.footer.region}</div>
      </div>
    </footer>
  );
}
