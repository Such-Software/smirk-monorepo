/** Show both legs from the perspective of the person browsing the offer. */
export function NativeOfferAmounts({pay, receive}: {pay: string; receive: string}) {
  return <dl class="native-offer-amounts">
    <div><dt>You pay</dt><dd>{pay}</dd></div>
    <div><dt>You receive</dt><dd>{receive}</dd></div>
  </dl>;
}
