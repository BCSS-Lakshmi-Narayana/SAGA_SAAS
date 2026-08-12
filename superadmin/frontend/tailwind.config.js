/**
 * Tailwind is compiled into the bundle rather than fetched from
 * cdn.tailwindcss.com at runtime. The CDN build made the entire UI depend on a
 * third-party host being reachable at page load: when it wasn't, every screen
 * rendered as unstyled HTML. It also compiles CSS in the browser on every visit,
 * which its own documentation says not to ship to production.
 *
 * `content` decides which classes survive. It has to cover every file that names
 * one — a path missed here means those screens lose their styling and nothing
 * fails loudly, so it is deliberately broad rather than clever.
 */
/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './index.html',
    './src/**/*.{js,jsx,ts,tsx}',
  ],
  // Matches the config that used to sit inline in index.html. The whole dark
  // theme in index.css hangs off a `.dark` class on the root element, so this
  // must stay 'class' — on 'media' it would follow the OS instead and the
  // in-app theme toggle would stop working.
  darkMode: 'class',
  theme: {
    extend: {},
  },
  plugins: [],
};
