import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import extension from '../../extension/vite.config';
import { privateBobBtcPlugin } from './native-p8-bob-btc-private-plugin';

const root = resolve(__dirname, '../../..');

export default defineConfig({
  ...extension,
  plugins: [privateBobBtcPlugin(root), ...(extension.plugins ?? [])],
});
