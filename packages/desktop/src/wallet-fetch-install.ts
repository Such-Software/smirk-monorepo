import { routedWalletFetch } from './wallet-fetch';

globalThis.fetch = routedWalletFetch(globalThis.fetch.bind(globalThis), window.location.href);
