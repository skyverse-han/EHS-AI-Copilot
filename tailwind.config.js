/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./src/**/*.{js,jsx,ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'bg-darkest': 'var(--bg-darkest)',
        'bg-dark': 'var(--bg-dark)',
        'bg-medium': 'var(--bg-medium)',
        'bg-card': 'var(--bg-card)',
        'bg-hover': 'var(--bg-hover)',
        'bg-active': 'var(--bg-active)',
        'text-primary': 'var(--text-primary)',
        'text-secondary': 'var(--text-secondary)',
        'text-muted': 'var(--text-muted)',
        'text-heading': 'var(--text-heading)',
        'accent-primary': 'var(--accent-primary)',
        'accent-purple': 'var(--accent-purple)',
        'accent-cyan': 'var(--accent-cyan)',
        'success': 'var(--success)',
        'danger': 'var(--danger)',
        'warning': 'var(--warning)',
        'info': 'var(--info)',
        'border': 'var(--border)',
        'border-light': 'var(--border-light)',
        'divider': 'var(--divider)',
      },
    },
  },
  plugins: [],
}
