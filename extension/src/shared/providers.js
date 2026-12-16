// Monochrome silhouettes use the surrounding control's foreground on silver and graphite.
(() => {
  const spokes = (n, d) => Array.from({length:n}, (_, i) =>
    `<path transform="rotate(${360*i/n} 12 12)" d="${d}"/>`).join('');
  const marks = {
    claude: '<path d="M10.8 1 13 .5l-.15 8.1 3.8-7 1.94 1.23-3.68 6.72 6.62-4.1 1.1 2.01-6.92 4 7.42-.26.14 2.29-7.82-.36 6.75 4.35-1.6 1.82-6.04-4.56 3.12 7.43-2.27.61L12.4 15l-.6 8.42-2.38-.12.99-8.06-4.26 6.83-1.94-1.39 4.57-6.37-7.07 3.64-.95-2.3 7.24-2.94-7.65-.9.4-2.21 7.64 1.14-6.17-4.88 1.46-1.8 5.84 5.03L6.84 1.9l2.2-.84 2.44 7.73Z"/>',
    codex: '<g fill="none" stroke="currentColor" stroke-width="1.72" stroke-linecap="round" stroke-linejoin="round">' +
      spokes(6,'M8.5 13.65V6l5.35-3.08a5.32 5.32 0 0 1 7.91 5.33') + '</g>',
    agy: '<path d="M12 1.25c-6.86 0-5.8 14.29-11.12 19.65-1.75 1.77-.1 2.59 1.4 1.56C7.62 18.85 7.17 12.8 12 12.8s4.38 6.05 9.72 9.66c1.5 1.03 3.15.21 1.4-1.56C17.8 15.54 18.86 1.25 12 1.25Z"/>',
    gemini: '<path d="M12 0C11.3 7.25 7.25 11.3 0 12c7.25.7 11.3 4.75 12 12 .7-7.25 4.75-11.3 12-12C16.75 11.3 12.7 7.25 12 0Z"/>',
    opencode: '<path fill-rule="evenodd" d="M2 1h20v22H2zm4 4v14h12V5z"/><path opacity=".5" d="M6 10h12v9H6z"/>',
  };
  (globalThis.__mafwShared ||= {}).providerMark = id => {
    const key = String(id).split(':')[0];
    if (!Object.hasOwn(marks, key)) return '';
    return `<svg class="provider-mark ${key}" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${marks[key]}</svg>`;
  };
})();
