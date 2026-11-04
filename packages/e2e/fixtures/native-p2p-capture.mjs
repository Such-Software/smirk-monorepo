/** Additional capture restriction for the admitted native swap route. */
export function inspectNativeP2PFrame(binding) {
  const denied = () => ({ eligible: false, epoch: null });
  if (window.top !== window || document.visibilityState !== 'visible'
      || location.protocol + '//' + location.host !== binding.origin) return denied();
  const visible = element => {
    const box = element.getBoundingClientRect(), style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.display !== 'none'
      && style.visibility !== 'hidden' && style.opacity !== '0';
  };
  const routes = [...document.querySelectorAll('[data-testid="native-swap-route"]')];
  if (routes.length !== 1 || !visible(routes[0])) return denied();
  const route = routes[0], revision = route.getAttribute('data-native-swap-revision');
  const box = route.getBoundingClientRect(), width = window.innerWidth, height = window.innerHeight;
  if (![box.left, box.right, box.top, box.bottom, box.width, box.height, width, height].every(Number.isFinite)
      || width <= 0 || height <= 0 || box.right <= box.left || box.bottom <= box.top
      || box.right <= 0 || box.bottom <= 0 || box.left >= width || box.top >= height) return denied();
  if (route.getAttribute('data-native-swap-case') !== binding.case32
      || route.getAttribute('data-native-swap-busy') !== 'false'
      || typeof revision !== 'string' || !/^(0|[1-9][0-9]{0,14})$/.test(revision)
      || !Number.isSafeInteger(Number(revision))) return denied();
  // Dialogs and custody/file entry are represented by cards, including masked passwords.
  const privateSurfaces = '[role="dialog"],input[type="password"],input[type="file"],[data-testid="native-full-unlock"]';
  if ([...document.querySelectorAll(privateSurfaces)].some(visible)) return denied();
  const origin = performance.timeOrigin;
  if (!Number.isFinite(origin) || origin <= 0) return denied();
  return { eligible: true, epoch: binding.case32 + ':' + revision + ':' + origin };
}

/** Public case/origin constraints restrict capture only; they authorize no wallet action. */
export function nativeP2PCaptureRestriction(case32, origin) {
  if (typeof case32 !== 'string' || !/^[0-9a-f]{64}$/.test(case32)
      || typeof origin !== 'string'
      || !/^(chrome-extension:\/\/[a-p]{32}|tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/.test(origin)) {
    throw new Error('Native capture binding refused.');
  }
  const binding = Object.freeze({ case32, origin });
  return Object.freeze({
    async inspect(page) {
      const value = await page.evaluate(inspectNativeP2PFrame, binding);
      if (!value || typeof value.eligible !== 'boolean'
          || (value.eligible ? typeof value.epoch !== 'string' || !/^[0-9a-f:.\-]{1,160}$/.test(value.epoch) : value.epoch !== null)) {
        throw new Error('Native capture surface unavailable.');
      }
      return Object.freeze({ eligible: value.eligible, epoch: value.epoch });
    },
  });
}
