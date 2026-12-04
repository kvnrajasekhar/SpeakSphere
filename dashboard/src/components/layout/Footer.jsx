import React from 'react';

export default function Footer({ t }) {
  return (
    <footer className="border-t border-stoneBorder bg-surface py-4 px-4 sm:px-6 text-sm text-inkSecondary">
      <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
        <div>{t.footer.tagline}</div>
        <div className="text-inkSecondary">{t.footer.region}</div>
      </div>
    </footer>
  );
}
