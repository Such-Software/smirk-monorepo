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
  <g stroke="#64778a" opacity=".12" stroke-linecap="square">
    <path d="M390 -60 40 560 M540 -20 210 560 M670 40 370 560" stroke-width="30"/>
    <path d="m330 280 74 105 m45-165 60 85 m-215 95 46 65" stroke-width="9"/>
  </g>`);

export const moneroArt = backdrop('monero', `
  <g stroke-width="22" opacity=".12">
    <circle cx="510" cy="480" r="118" stroke="#ff9b45"/>
    <circle cx="510" cy="480" r="168" stroke="#b5b7ba"/>
    <circle cx="510" cy="480" r="218" stroke="#ff9b45"/>
    <path d="M275 480v-100l65 65 65-65v100" stroke="#b5b7ba" stroke-linejoin="round"/>
  </g>`);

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
