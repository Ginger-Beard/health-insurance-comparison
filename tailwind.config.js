/** @type {import('tailwindcss').Config} */

// Design tokens. One calm, cool-neutral system:
// - neutrals ("gray") have a faint green-grey cast and every text shade used for copy meets AA on white;
// - one accent (deep spruce) for primary actions, links, selection and focus ("blue" is an alias for it,
//   so older utility classes pick up the accent instead of a stock blue);
// - semantic good / caution / danger scales ("green", "amber" + "yellow", "red").
// Plan colours are not here: they live in lib/planDisplay.ts (PLAN_PALETTE) and are used for every
// per-plan marker (summary row, card accent bar, chart series).
const neutral = {
  50: '#f6f8f7',
  100: '#edf1ef',
  200: '#dce2df',
  300: '#c3ccc8',
  400: '#848f8b',
  500: '#5f6b73',
  600: '#4b5760',
  700: '#37424b',
  800: '#25303a',
  900: '#17212b',
};
const accent = {
  50: '#eef6f6',
  100: '#dcecec',
  200: '#b5d8d9',
  300: '#84bdbf',
  400: '#4f9a9e',
  500: '#2c7f84',
  600: '#1b5e63',
  700: '#154c50',
  800: '#113d40',
  900: '#0d3033',
};
const good = {
  50: '#ecf6ef',
  100: '#d5ecdc',
  200: '#a9d7b8',
  300: '#7dc095',
  400: '#4ea46d',
  500: '#2b8a52',
  600: '#1e7a45',
  700: '#1b6a3d',
  800: '#165532',
  900: '#114227',
};
const caution = {
  50: '#fdf6e7',
  100: '#fbebc8',
  200: '#f1d69a',
  300: '#e5be6a',
  400: '#d29d3a',
  500: '#b07a14',
  600: '#97640c',
  700: '#85520a',
  800: '#6e4308',
  900: '#573506',
};
const danger = {
  50: '#fdf0ee',
  100: '#fbe0dc',
  200: '#f3c2bb',
  300: '#eba096',
  400: '#de6f61',
  500: '#c93a2c',
  600: '#b42318',
  700: '#a1281c',
  800: '#85211a',
  900: '#661a15',
};

module.exports = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        gray: neutral,
        blue: accent,
        indigo: accent,
        accent,
        green: good,
        good,
        amber: caution,
        yellow: caution,
        caution,
        red: danger,
        danger,
        ink: { DEFAULT: neutral[900], 2: neutral[600], 3: neutral[500] },
        paper: '#f3f5f4',
        surface: '#ffffff',
        line: { DEFAULT: neutral[200], strong: neutral[300] },
      },
      fontFamily: {
        sans: ['system-ui', '-apple-system', '"Segoe UI"', 'Roboto', '"Helvetica Neue"', 'Arial', 'sans-serif'],
        display: ['ui-serif', '"Iowan Old Style"', '"Charter"', '"Bitstream Charter"', '"Palatino Linotype"', 'Georgia', 'serif'],
      },
      borderRadius: {
        card: '0.75rem',
        control: '0.5rem',
      },
      boxShadow: {
        raised: '0 1px 2px rgba(23, 33, 43, 0.06), 0 8px 24px -12px rgba(23, 33, 43, 0.18)',
        overlay: '0 24px 64px -16px rgba(13, 48, 51, 0.35)',
      },
      maxWidth: {
        prose: '68ch',
      },
    },
  },
  plugins: [],
}
