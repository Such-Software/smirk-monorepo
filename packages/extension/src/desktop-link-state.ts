/** Public mode marker. The native-host bearer lives only in extension-page storage. */
export const DESKTOP_LINK_KEY = 'smirk_desktop_link_v1';
export const DESKTOP_LINK_ORIGIN = 'chrome-extension://mbohhckapcchfmanheggbkekofhajnci';

export const FIREFOX_LINK_ID = 'wallet@smirk.cash';
export const FIREFOX_LINK_IDENTITY = 'firefox-addon:' + FIREFOX_LINK_ID;

export function isDesktopExtensionIdentity(origin: string | null): boolean {
  return origin === DESKTOP_LINK_ORIGIN || origin === FIREFOX_LINK_IDENTITY;
}

export interface DesktopLink {
  stage: 'pending' | 'paired' | 'revoking';
  address?: string;
  requireTor?: true;
}

export async function readDesktopLink(): Promise<DesktopLink | null> {
  const values = await chrome.storage.local.get(DESKTOP_LINK_KEY);
  if (!Object.hasOwn(values, DESKTOP_LINK_KEY)) return null;
  const link: unknown = values[DESKTOP_LINK_KEY];
  if (link && typeof link === 'object' && 'stage' in link &&
      (link.stage === 'pending' || link.stage === 'paired' || link.stage === 'revoking') &&
      (!('requireTor' in link) || link.requireTor === true) &&
      (!('address' in link) || typeof link.address === 'string' && /^bc1q[a-z0-9]{38}$/.test(link.address)))
    return link as DesktopLink;
  throw new Error('The saved desktop link could not be read.');
}
