// 主题变量仍是完整的 CSS 颜色，斜线透明度由相对颜色语法处理。
const themeColor = (name) => ({ opacityValue, opacityVariable }) => {
  const color = `var(--${name})`
  return opacityValue !== undefined && !opacityVariable
    ? `rgb(from ${color} r g b / ${opacityValue})`
    : color
}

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
        'bg-darkest': themeColor('bg-darkest'),
        'bg-dark': themeColor('bg-dark'),
        'bg-medium': themeColor('bg-medium'),
        'bg-card': themeColor('bg-card'),
        'bg-hover': themeColor('bg-hover'),
        'bg-active': themeColor('bg-active'),

        /* Text hierarchy */
        'text-primary': themeColor('text-primary'),
        'text-secondary': themeColor('text-secondary'),
        'text-muted': themeColor('text-muted'),
        'text-heading': themeColor('text-heading'),

        /* Brand accents */
        'accent-primary': themeColor('accent-primary'),
        'accent-purple': themeColor('accent-purple'),
        'accent-cyan': themeColor('accent-cyan'),
        'accent-blue': themeColor('info'),
        'brand-amber': themeColor('brand-amber'),
        'brand-pink': themeColor('brand-pink'),

        /* Semantic */
        'success': themeColor('success'),
        'danger': themeColor('danger'),
        'warning': themeColor('warning'),
        'info': themeColor('info'),

        /* Borders */
        'border': themeColor('border'),
        'border-light': themeColor('border-light'),
        'divider': themeColor('divider'),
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
