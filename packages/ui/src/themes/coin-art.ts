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

export const moneroArt = backdrop('monero', `
  <defs>
    <radialGradient id="ember" cx="100%" cy="100%" r="70%">
      <stop stop-color="#f77832" stop-opacity=".15"/>
      <stop offset=".65" stop-color="#a44f32" stop-opacity=".05"/>
      <stop offset="1" stop-color="#a44f32" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="etch" x1="0%" y1="80%" x2="100%" y2="35%">
      <stop stop-color="#a8aaa8" stop-opacity="0"/>
      <stop offset=".42" stop-color="#a8aaa8" stop-opacity=".12"/>
      <stop offset="1" stop-color="#ffa063" stop-opacity=".32"/>
    </linearGradient>
    <path id="contour" d="M-24 548C118 548 162 517 235 464S354 350 410 346s90 28 174-38"/>
  </defs>
  <path fill="url(#ember)" d="M0 0h560v560H0z"/>
  <g stroke="url(#etch)" stroke-width="1.5">
    <use href="#contour"/><use href="#contour" y="12"/><use href="#contour" y="24"/>
    <use href="#contour" y="36"/><use href="#contour" y="60"/><use href="#contour" y="72"/>
    <use href="#contour" y="84"/><use href="#contour" y="96"/>
  </g>
  <use href="#contour" y="48" stroke="#ed8851" stroke-width="2" opacity=".24"/>`);

export const wowneroArt = backdrop('wownero', `
  <g stroke="#ffc44d" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" opacity=".14">
    <g transform="translate(320 300) rotate(12)">
      <path d="M-68-25-78-92-23-61Q0-72 27-57L81-87 69-15Q96 65 27 95Q-45 113-76 51Z"/>
      <path d="m-62-48-4-21 24 17 m85 1 22-16-4 24 M-44 3q15-12 27 0 M23 0q14-11 25 2 M-21 40q20-19 42-1l-19 17Z M1 56v16m-25-4q24 20 48-1"/>
    </g>
    <g transform="translate(118 155) rotate(-20)">
      <rect x="-75" y="-40" width="150" height="80" rx="9"/>
      <rect x="-61" y="-27" width="122" height="54" rx="5"/>
      <ellipse rx="23" ry="29"/><path d="M8-15q-27-9-20 7 4 6 18 9 14 14-12 15M0-24v48"/>
    </g>
    <circle cx="460" cy="160" r="31"/><path d="m451 147 19 25m0-25-19 25"/>
  </g>`);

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
