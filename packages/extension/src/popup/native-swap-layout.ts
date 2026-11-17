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
  .native-swap-page nav button { flex-basis: 0 !important; font-size: 12px; padding: 8px !important; }
}
`;
