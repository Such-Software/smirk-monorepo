import type { CommunityServer } from '@smirk/ui';

/** Discovery entries only. Capabilities are checked when the user requests it. */
export const COMMUNITY_SERVERS: readonly CommunityServer[] = Object.freeze([
  Object.freeze({ name: 'moon.vote', url: 'https://api.moon.vote/api/v1' }),
]);
