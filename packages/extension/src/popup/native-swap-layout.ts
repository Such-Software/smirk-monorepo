/** Shared desktop and extension layout. Selectors stay inside the P2P route. */
export const nativeSwapLayoutCss = `
.native-swap-page { font: inherit; line-height: 1.5; }
.native-swap-page *, .native-swap-page *::before, .native-swap-page *::after { box-sizing: border-box; }
.native-swap-page h1 { margin: 0 0 4px; font-size: 26px; line-height: 1.25; }
.native-swap-page h2 { margin: 0; font-size: 20px; line-height: 1.3; }
.native-swap-page h3 { margin: 0; font-size: 16px; }
.native-swap-page p { margin: 0; }
.native-swap-page .native-swap-description { font-size: 14px; }
.native-swap-page .native-swap-stack { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.native-swap-page .native-swap-card {
  padding: 16px; min-width: 0; border: 1px solid var(--smirk-border-strong, var(--smirk-border));
  border-radius: var(--smirk-radius-lg, 12px); background: var(--smirk-bg-elevated, var(--smirk-bg));
}
.native-swap-page nav { margin: 4px 0; }
.native-swap-page button {
  box-sizing: border-box; max-width: 100%; min-height: 44px; height: auto !important;
  padding: 10px 16px !important; line-height: 1.4; white-space: normal;
}
.native-swap-page button:focus-visible, .native-swap-page summary:focus-visible,
.native-swap-page input:focus-visible, .native-swap-page textarea:focus-visible {
  outline: 2px solid var(--smirk-accent); outline-offset: 3px;
}
.native-swap-page button + button { margin-top: 8px; }
.native-swap-page nav button + button, .native-swap-page [role="group"] button + button { margin-top: 0; }
.native-swap-page label { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.native-swap-page input:not([type="checkbox"]):not([type="radio"]), .native-swap-page textarea {
  display: block; width: 100%; max-width: 100%; min-width: 0; min-height: 44px; padding: 10px 12px;
  border: 1px solid var(--smirk-border-strong, var(--smirk-border)); border-radius: var(--smirk-radius, 8px);
  background: var(--smirk-bg); color: var(--smirk-fg); font: inherit;
}
.native-swap-page textarea { resize: vertical; }
.native-swap-page input[type="file"] { padding: 6px; font-size: 13px; }
.native-swap-page input[type="file"]::file-selector-button {
  min-height: 36px; margin-right: 8px; padding: 6px 12px; border: 1px solid var(--smirk-border-strong, var(--smirk-border));
  border-radius: var(--smirk-radius-sm, 4px); background: var(--smirk-bg-elevated); color: var(--smirk-fg); font: inherit;
}
.native-swap-page input:disabled, .native-swap-page textarea:disabled { opacity: .55; cursor: not-allowed; }
.native-swap-page summary { cursor: pointer; font-weight: 600; min-height: 28px; }
.native-swap-page details[open] > summary { margin-bottom: 12px; }
.native-swap-page .native-swap-file-recovery > summary { min-height: 32px; line-height: 32px; }
.native-swap-page dl { margin: 0; display: grid; gap: 6px; min-width: 0; }
.native-swap-page dt { font-size: 13px; }
.native-swap-page dd { margin: 0 0 6px; overflow-wrap: anywhere; font-family: var(--smirk-font-family-mono, monospace); font-size: 13px; }
.native-swap-page ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 12px; min-width: 0; }
.native-swap-page li { min-width: 0; display: flex; flex-direction: column; gap: 10px; padding-top: 12px; border-top: 1px solid var(--smirk-border); }
@media (max-width: 420px) {
  .native-swap-page h1 { font-size: 23px; }
  .native-swap-page h2 { font-size: 18px; }
  .native-swap-page .native-swap-card { padding: 12px; }
}

.native-swap-page .native-trade-nav { display:flex; align-items:center; border-bottom:1px solid var(--smirk-border); gap:4px; }
.native-swap-page .native-trade-nav button { width:auto; flex:0 1 auto; background:transparent; color:inherit; border:0; border-radius:var(--smirk-radius); border-bottom:2px solid transparent; }
.native-swap-page .native-trade-nav button[aria-current="page"] { color:var(--smirk-fg); font-weight:700; border-bottom-color:var(--smirk-accent); }
.native-trade-picker { display:grid; grid-template-columns:minmax(0,1fr) auto minmax(0,1fr); align-items:center; gap:8px; }
.native-trade-leg { min-width:0; padding:10px 12px; background:var(--smirk-bg-elevated,var(--smirk-bg)); border:1px solid var(--smirk-border); border-radius:var(--smirk-radius, 8px); }
.native-trade-asset { position:relative; min-width:0; }
.native-trade-asset b { display:none; }
.native-funding { min-width:0; font-size:14px; }
.native-funding [role="status"]:not(:empty) { padding:10px 4px 0; overflow-wrap:anywhere; }
.native-funding-shortfall { margin-top:6px; border-inline-start:3px solid var(--smirk-accent); padding-inline-start:10px; }
.native-trade-leg span { font-size:12px; color:var(--smirk-fg-muted,inherit); }
.native-swap-page .native-trade-leg select { width:100%; min-width:0; min-height:44px; padding:2px 0; font:inherit; font-weight:600; color:inherit; border:0; background:var(--smirk-bg-elevated,var(--smirk-bg)); }
.native-swap-page button.native-flip { width:44px; border:1px solid var(--smirk-border); border-radius:50%; padding:0 !important; font-size:20px; background:transparent; color:inherit; }
.native-offer-browser { display:grid; gap:10px; justify-items:start; }
.native-offer-browser button { width:auto; }
.native-swap-page .native-offer { display:grid; gap:10px; width:100%; }
.native-swap-page .native-offer-amounts { grid-template-columns:repeat(2,minmax(0,1fr)); gap:12px; }
.native-swap-page .native-offer-amounts dt { font-size:14px; }
.native-swap-page .native-offer-amounts dd { font:inherit; font-size:18px; font-weight:650; }
.native-swap-page .native-offer summary { min-height:44px; line-height:44px; }
/* Keep the full native list and keyboard focus. Long names get clipped
   in a narrow closed select, so display the ticker in that space. */
@media(max-width:520px) and (forced-colors: none) {
  .native-trade-asset b { display:flex; gap:4px; align-items:center; justify-content:space-between;
    pointer-events:none; position:absolute; inset:0; font-size:16px; }
  .native-trade-asset b::after { content:""; width:7px; height:7px; border:solid currentColor;
    border-width:0 2px 2px 0; transform:rotate(45deg); margin:0 5px 4px; }
  .native-swap-page .native-trade-leg select { opacity:0; }
  .native-trade-leg:focus-within { outline:2px solid var(--smirk-accent); outline-offset:2px; }
  .native-trade-leg:has(select:disabled) b { opacity:.65; }
}
@media(max-width:420px){
  .native-swap-page .native-trade-nav button { flex:1 1 0; min-width:0; font-size:12px; padding:8px !important; white-space:normal; }
  .native-trade-picker{gap:4px}.native-trade-leg{padding:8px}.native-swap-page .native-trade-leg select{font-size:14px}}
`;
