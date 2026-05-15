/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
      },
      colors: {
        /* Background hierarchy */
        'bg-darkest': 'var(--bg-darkest)',
        'bg-dark': 'var(--bg-dark)',
        'bg-medium': 'var(--bg-medium)',
        'bg-card': 'var(--bg-card)',
        'bg-hover': 'var(--bg-hover)',
        'bg-active': 'var(--bg-active)',

        /* Text hierarchy */
        'text-primary': 'var(--text-primary)',
        'text-secondary': 'var(--text-secondary)',
        'text-muted': 'var(--text-muted)',
        'text-heading': 'var(--text-heading)',

        /* Brand accents */
        'accent-primary': 'var(--accent-primary)',
        'accent-purple': 'var(--accent-purple)',
        'accent-cyan': 'var(--accent-cyan)',
        'brand-amber': 'var(--brand-amber)',
        'brand-pink': 'var(--brand-pink)',

        /* Semantic */
        'success': 'var(--success)',
        'danger': 'var(--danger)',
        'warning': 'var(--warning)',
        'info': 'var(--info)',

        /* Borders */
        'border': 'var(--border)',
        'border-light': 'var(--border-light)',
        'divider': 'var(--divider)',
      },
      borderRadius: {
        'xl': '0.875rem',
        '2xl': '1rem',
        '3xl': '1.25rem',
      },
      boxShadow: {
        'claude': '0 2px 12px rgba(0, 0, 0, 0.15)',
        'claude-lg': '0 8px 32px rgba(0, 0, 0, 0.25)',
      },
    },
  },
  plugins: [],
}
