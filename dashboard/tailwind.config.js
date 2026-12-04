/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)'],
      },
      colors: {
        canvas: 'var(--bg-canvas)',
        surface: 'var(--bg-surface)',
        surfaceMuted: 'var(--bg-surface-muted)',
        surfaceHover: 'var(--bg-surface-hover)',
        ink: 'var(--text-primary)',
        inkSecondary: 'var(--text-secondary)',
        tealBrand: {
          DEFAULT: 'var(--brand-primary)',
          hover: 'var(--brand-primary-hover)',
          tint: 'var(--brand-primary-tint)',
        },
        coralAccent: 'var(--brand-accent)',
        stoneBorder: {
          DEFAULT: 'var(--border-subtle)',
          strong: 'var(--border-strong)',
        },
        brand: {
          50: '#E4F0EE',
          100: '#C5E0DC',
          500: '#17645F',
          600: '#114E4A',
          700: '#0D3C39',
        },
      },
    },
  },
  plugins: [],
};
