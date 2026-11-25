import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import extension from '../../extension/vite.config';
import { privateAliceBtcPlugin } from './native-p8-alice-btc-private-plugin';

const root = resolve(__dirname, '../../..');

export default defineConfig({
  ...extension,
  plugins: [privateAliceBtcPlugin(root), ...(extension.plugins ?? [])],
});
