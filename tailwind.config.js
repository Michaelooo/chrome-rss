/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./popup.html",
    "./options.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        primary: {
          50: '#fdf6f2',
          100: '#fae8de',
          200: '#f4cebc',
          300: '#ebab8f',
          400: '#df815c',
          500: '#cf6138',
          600: '#b84a24',
          700: '#993a1b',
          800: '#7c3019',
          900: '#652917',
        },
        surface: {
          rail: 'var(--surface-rail)',
          list: 'var(--surface-list)',
          paper: 'var(--surface-paper)',
          elevated: 'var(--surface-elevated)',
          hover: 'var(--surface-hover)',
          active: 'var(--accent-soft)',
        },
        ink: {
          primary: 'var(--ink-primary)',
          secondary: 'var(--ink-secondary)',
          muted: 'var(--ink-muted)',
        },
        hairline: {
          DEFAULT: 'var(--border-subtle)',
          strong: 'var(--border-strong)',
        },
        editorial: {
          accent: 'var(--accent)',
          'accent-hover': 'var(--accent-hover)',
          'accent-soft': 'var(--accent-soft)',
          'accent-ink': 'var(--accent-ink)',
        },
      },
    },
  },
  plugins: [],
};
