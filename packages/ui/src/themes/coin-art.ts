/** Local, static line art. Background images do not intercept input or add accessible text. */
function backdrop(theme: string, drawing: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 560 560" fill="none">${drawing}</svg>`;
  return `.smirk-theme-${theme} [data-testid="app-shell-root"] main {
    background-image: url("data:image/svg+xml,${encodeURIComponent(svg)}");
    background-repeat: no-repeat;
    background-position: right bottom;
    background-size: min(100%, 560px) auto;
  }`;
}

export const bitcoinArt = backdrop('bitcoin', `
  <g stroke="#f7931a" opacity=".10" stroke-width="16">
    <circle cx="510" cy="490" r="142"/><circle cx="510" cy="490" r="182"/>
  </g>`) + `
  .smirk-theme-bitcoin .smirk-home .smirk-home-actions {
    box-sizing: border-box; padding: 13px 7px !important; border-radius: 26px;
    background: #f4b367;
  }
  .smirk-theme-bitcoin .smirk-home .smirk-action-button {
    position: relative; overflow: visible; background: #f7931a !important;
    border: 2px solid #fff !important; border-radius: 20px !important;
    box-shadow: 0 3px 8px #8a3e141a !important;
  }
  .smirk-theme-bitcoin .smirk-home .smirk-action-button > span { color: var(--smirk-fg) !important; }
  .smirk-theme-bitcoin .smirk-home .smirk-action-button::before,
  .smirk-theme-bitcoin .smirk-home .smirk-action-button::after {
    content: ''; position: absolute; pointer-events: none; left: calc(50% - 7px);
    width: 14px; height: 10px;
    background: linear-gradient(to right, #fff 0 4px, transparent 4px 10px, #fff 10px);
  }
  .smirk-theme-bitcoin .smirk-home .smirk-action-button::before { top: -10px; }
  .smirk-theme-bitcoin .smirk-home .smirk-action-button::after { bottom: -10px; }
`;

export const litecoinArt = backdrop('litecoin', `
  <g stroke-linejoin="round">
    <path d="M184 560 417 242 332 560Z" fill="#9bbad7" fill-opacity=".18"/>
    <path d="M332 560 417 242 458 445 408 560Z" fill="#d6e6f2" fill-opacity=".55"/>
    <path d="M367 560 565 323 565 560Z" fill="#aecae0" fill-opacity=".20"/>
    <path d="m184 560 233-318-85 318m35 0 198-237" stroke="#729bbf" stroke-opacity=".25" stroke-width="1.5"/>
    <path d="m417 242 41 203" stroke="white" stroke-opacity=".8" stroke-width="2"/>
  </g>`);

// Keep the artwork in the balance header. A clear middle band leaves
// even a long local-currency amount or an offline warning legible.
function panorama(id: string, drawing: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 120" fill="none">${drawing}</svg>`;
  return `
    .smirk-theme-${id} .smirk-home .smirk-unified-balance {
      isolation: isolate;
      position: relative;
      overflow: hidden;
      background: var(--smirk-bg-elevated);
      border: 1px solid var(--smirk-border);
      border-radius: var(--smirk-radius-lg);
    }
    .smirk-theme-${id} .smirk-home .smirk-unified-balance::before {
      content: '';
      pointer-events: none;
      position: absolute;
      inset: 0;
      z-index: -1;
      background: url("data:image/svg+xml,${encodeURIComponent(svg)}") center center / cover no-repeat;
    }
    .smirk-theme-${id} .smirk-home .smirk-action-button {
      border: 1px solid var(--smirk-border) !important;
      background: var(--smirk-bg-elevated) !important;
    }
    .smirk-theme-${id} .smirk-home .smirk-action-button:hover {
      border-color: var(--smirk-accent) !important;
    }
    .smirk-theme-${id} .smirk-bottom-nav__tab--active {
      box-shadow: inset 0 3px var(--smirk-accent);
    }
  `;
}

export const moneroArt = panorama('monero', `
  <defs>
    <g id="rings" stroke="#ff913f">
      <circle r="23" stroke-width="1.6" opacity=".7"/>
      <circle r="30" opacity=".5"/><circle r="37" stroke-dasharray="1 3" opacity=".65"/>
      <circle r="45" opacity=".36"/><circle r="53" opacity=".2"/><circle r="62" opacity=".1"/>
      <path d="M0-45a45 45 0 0 1 45 45M-30 0a30 30 0 0 0 30 30" stroke-width="2"/>
      <circle cx="0" cy="-45" r="3" fill="#ff913f"/>
      <circle cx="-30" cy="0" r="2" fill="#ff913f"/>
    </g>
  </defs>
  <g transform="translate(32 50)">
    <use href="#rings"/>
    <circle r="17" fill="#fff"/>
    <path d="M-16 5a17 17 0 1 1 32 0h-5V-9L0 2-11-9V5Z" fill="#ff691e"/>
    <path d="M-14 9h7V0l7 7 7-7v9h7a17 17 0 0 1-28 0Z" fill="#4b5056"/>
  </g>
  <use href="#rings" transform="translate(369 70) rotate(-75) scale(1.5)" opacity=".68"/>`);

export const wowneroArt = panorama('wownero', `
  <defs>
    <linearGradient id="sky" x2="0" y2="1">
      <stop stop-color="#261139"/><stop offset="1" stop-color="#60205b"/>
    </linearGradient>
    <linearGradient id="sun" x2="0" y2="1">
      <stop stop-color="#ffdc21"/><stop offset="1" stop-color="#ff2ad4"/>
    </linearGradient>
    <path id="star" d="M0-5 1-1 5 0 1 1 0 5-1 1-5 0-1-1Z"/>
  </defs>
  <path fill="url(#sky)" d="M0 0h360v120H0z"/>
  <g fill="#ffde52">
    <use href="#star" x="24" y="24"/><use href="#star" x="64" y="48"/>
    <use href="#star" x="305" y="25"/><use href="#star" x="342" y="67"/>
    <circle cx="81" cy="20" r="1.5"/><circle cx="321" cy="54" r="1.5"/>
  </g>
  <g transform="translate(34 59) rotate(-12)">
    <circle r="21" fill="url(#sun)" stroke="#ff67ca"/>
    <path d="M-19-6h9V6L0-3 10 6V-6h9" stroke="white" stroke-width="2.4"/>
    <path d="M-17 11h34M-14 15h28" stroke="#60205b" stroke-width="2"/>
  </g>
  <g fill="#291035" stroke="#ee48c5" stroke-width="1.2">
    <path d="M-5 51 18 77 39 70 104 120H-5z"/>
    <path d="M257 120 311 64 325 76 364 30V120Z"/>
  </g>
  <path d="m279 110 32-46-5 22 19-10 17-4 22-42M0 97l39-27-7 21 53 24" stroke="#f955ca" opacity=".65"/>`) + `
  .smirk-theme-wownero .smirk-home .smirk-action-button span:first-child,
  .smirk-theme-wownero .settings-links svg { color: #ffda51 !important; }
  .smirk-theme-wownero .smirk-bottom-nav__tab--active {
    box-shadow: inset 0 3px #ffda51;
    color: #ffda51 !important;
  }
`;

export const grinArt = backdrop('grin', `
  <g stroke="#ffe348" stroke-width="6" stroke-linecap="round" opacity=".13">
    <circle cx="440" cy="430" r="106"/>
    <path d="m382 398 11-14 12 14 m44 0 12-14 11 14 M378 445q58 85 123-5 M389 461l105-5"/>
    <circle cx="440" cy="430" r="137" stroke="#9cf3b1" stroke-width="2"/>
  </g>`) + `
  .smirk-theme-grin .smirk-home .smirk-action-button {
    background: #101510 !important; border: 1px solid #716621 !important;
  }
  .smirk-theme-grin .smirk-home .smirk-action-button > span:first-child { color: #ffe348 !important; }
  .smirk-theme-grin [data-testid="app-shell-root"] header { color: #ffe348; }
`;
