const c = (name) => `rgb(var(--${name}) / <alpha-value>)`

/** @type {import('tailwindcss').Config} */
export default {
  content: ['client/index.html', 'client/src/**/*.{ts,tsx}'],
  future: { hoverOnlyWhenSupported: true },
  theme: {
    extend: {
      colors: {
        wall: c('wall'),
        side: c('side'),
        board: c('board'),
        raised: c('raised'),
        hover: c('hover'),
        line: c('line'),
        chalk: c('chalk'),
        muted: c('muted'),
        faint: c('faint'),
        pencil: c('pencil'),
        'on-pencil': c('on-pencil'),
        'pencil-ink': c('pencil-ink'),
        eraser: c('eraser'),
        'on-eraser': c('on-eraser'),
        go: c('go'),
        'on-go': c('on-go'),
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'Roboto', '"Helvetica Neue"', 'Arial', 'sans-serif'],
        display: ['"Bricolage Grotesque Variable"', '-apple-system', 'BlinkMacSystemFont', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      keyframes: {
        rise: { from: { opacity: '0', transform: 'translateY(6px)' }, to: { opacity: '1', transform: 'none' } },
        fade: { from: { opacity: '0' }, to: { opacity: '1' } },
      },
      animation: { rise: 'rise .16s ease-out', fade: 'fade .12s ease-out' },
    },
  },
}
