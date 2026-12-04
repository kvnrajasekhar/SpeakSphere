import React from 'react';

export default function BrandMark({ size = 28 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect width="32" height="32" rx="9" fill="#17645F" />
      <path
        d="M16 7.5C11.3 7.5 7.5 11.1 7.5 15.5C7.5 18 8.7 20.2 10.6 21.7L9.8 24.5L13.1 23.1C14 23.4 15 23.5 16 23.5C20.7 23.5 24.5 19.9 24.5 15.5C24.5 11.1 20.7 7.5 16 7.5Z"
        fill="#F3EEE8"
      />
      <circle cx="16" cy="15.5" r="2.75" fill="#17645F" />
      <circle cx="22.5" cy="9.5" r="2.8" fill="#FF6845" />
    </svg>
  );
}
