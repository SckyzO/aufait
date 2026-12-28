/* global document, localStorage, matchMedia */

// Puts the last theme on the page before the first paint: without it, a dark dashboard flashes
// white at every load. It is a file and not an inline script because the content policy refuses
// those. app.tsx then applies the whole appearance. The key is the one of remembered.ts.
let theme = 'system';
try {
  theme = JSON.parse(localStorage.getItem('aufait:settings')).appearance.theme;
} catch {
  // First visit, or a browser that blocks the storage.
}
if (theme === 'system')
  theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
if (theme !== 'light') document.documentElement.classList.add(theme);
