import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import type { Plugin } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';

/** Measure rendered geometry, rather than CSS declarations or theme token names. */
export async function expectNoHorizontalOverflow(page: Page) {
  const width = page.viewportSize()!.width;
  const geometry = await page.evaluate(() => ({
    // Firefox letterboxing can make the document viewport wider than
    // the popup. Measure document overflow against its own client area
    // while still checking the actual wallet body against physical bounds.
    document: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth,
    body: document.body.scrollWidth,
  }));
  expect(geometry.document, 'document has no horizontal overflow').toBeLessThanOrEqual(geometry.viewport + 1);
  expect(geometry.body, 'body content fits the physical viewport').toBeLessThanOrEqual(width + 1);
}

export async function expectControlReachable(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeInViewport();
  const measurement = await control.evaluate(element => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const scrollers: string[] = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (/^(auto|scroll)$/.test(style.overflowY) && parent.scrollHeight > parent.clientHeight + 1)
        scrollers.push(parent.tagName + (parent.getAttribute('data-testid') ?? ''));
    }
    return { x: box.x, right: box.right, width: box.width, height: box.height,
      receivesPointer: hit === element || element.contains(hit), scrollers };
  });
  const viewport = control.page().viewportSize()!;
  expect(measurement.x, 'control starts inside the viewport').toBeGreaterThanOrEqual(-1);
  expect(measurement.right, 'control ends inside the viewport').toBeLessThanOrEqual(viewport.width + 1);
  expect(measurement.width, 'pointer target has usable width').toBeGreaterThanOrEqual(44);
  expect(measurement.height, 'pointer target has usable height').toBeGreaterThanOrEqual(44);
  expect(measurement.receivesPointer, 'control center is not obscured').toBe(true);
  expect(measurement.scrollers.length, 'control has at most one scrolling ancestor').toBeLessThanOrEqual(1);
}

/** WCAG text contrast from computed foreground and composited ancestor backgrounds. */
export async function expectReadable(text: Locator) {
  const contrast = await text.evaluate(element => {
    type Color = [number, number, number, number];
    const parse = (value: string): Color => {
      const match = /^rgba?\(([^)]+)\)$/.exec(value);
      if (!match) {
        if (!CSS.supports('color',value)) throw Error('Unsupported computed color');
        // Privacy-mode canvas readback deliberately changes pixels. Convert
        // through the CSS engine instead and preserve alpha for compositing.
        const probe = document.createElement('span');
        probe.style.color = `color(from ${value} srgb r g b / alpha)`;
        if (!probe.style.color) throw Error('Unsupported color conversion: ' + value);
        document.body.appendChild(probe);
        const srgb = getComputedStyle(probe).color;
        probe.remove();
        const match = /^color\(srgb (.+)\)$/.exec(srgb);
        if (!match) throw Error('Unsupported computed sRGB color: ' + srgb);
        const channels = match[1]!.split(/[\s/]+/).filter(Boolean).map(Number);
        const channel = (n: number) => Math.max(0, Math.min(1, channels[n]!)) * 255;
        return [channel(0), channel(1), channel(2), channels[3] ?? 1];
      }
      const values = match[1]!.split(/[,\s/]+/).filter(Boolean).map(Number);
      return [values[0]!, values[1]!, values[2]!, values[3] ?? 1];
    };
    const over = (front: Color, back: Color): Color => [
      front[0] * front[3] + back[0] * (1 - front[3]),
      front[1] * front[3] + back[1] * (1 - front[3]),
      front[2] * front[3] + back[2] * (1 - front[3]), 1,
    ];
    const chain: Element[] = [];
    for (let node: Element | null = element; node; node = node.parentElement) chain.unshift(node);
    let background: Color = [255, 255, 255, 1];
    for (const node of chain) background = over(parse(getComputedStyle(node).backgroundColor), background);
    const style = getComputedStyle(element);
    const foreground = over(parse(style.color), background);
    const luminance = (color: Color) => color.slice(0, 3).map(value => {
      const s = value / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index]!, 0);
    const a = luminance(foreground), b = luminance(background);
    const large = parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.66 && parseInt(style.fontWeight) >= 700);
    return { ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), minimum: large ? 3 : 4.5 };
  });
  expect(contrast.ratio, 'rendered foreground has readable contrast').toBeGreaterThanOrEqual(contrast.minimum);
}

/** Keep visual evidence private and retain both the inspected control and screen top. */
export async function captureLayoutSurface(page: Page, name: string) {
  const shots = process.env.LAYOUT_SHOTS_DIR;
  if (!shots) return;
  const destination = resolve(shots);
  if (!destination.startsWith(join(homedir(), 'Build') + '/')) throw Error('Layout screenshots must stay under private Build');
  mkdirSync(destination, {recursive:true,mode:0o700});
  const stem = join(destination, `${test.info().project.name}-${name}`);
  await page.screenshot({path:stem+'-controls.png'});
  await page.locator('main, .wallet-gate-content').evaluateAll(elements => { for (const element of elements) element.scrollTop=0; });
  await page.screenshot({path:stem+'.png'});
}

/** file:// fixtures embed the exact extension font assets instead of falling back. */
export function bundledThemeFonts(): Plugin {
  const fontDir=fileURLToPath(new URL('../../extension/assets/fonts/',import.meta.url));
  return {name:'actual-bundled-theme-fonts',setup(builder){
    builder.onLoad({filter:/\/themes\/[^/]+\.ts$/},args=>({
      contents:readFileSync(args.path,'utf8').replace(/url\(['"]\/fonts\/(press-start-2p\.woff2|lilita-one\.ttf)['"]\)/g,(_match,name:string)=>
        `url('data:${name.endsWith('.ttf')?'font/ttf':'font/woff2'};base64,${readFileSync(join(fontDir,name)).toString('base64')}')`),
      loader:'ts',resolveDir:dirname(args.path),
    }));
  }};
}

export async function expectBundledFontsReady(page: Page) {
  const failed=await page.evaluate(async()=>{
    await document.fonts.ready;
    await Promise.all(Array.from(document.fonts).map(font=>font.load()));
    return Array.from(document.fonts).filter(font=>font.status!=='loaded').map(font=>font.family);
  });
  expect(failed,'all declared bundled theme fonts actually loaded').toEqual([]);
}

/** Compare equivalent CSS lengths after browser normalization, including unitless zero. */
export async function expectThemeRadius(control: Locator, token: string) {
  const expected=await control.page().evaluate(value=>{
    const probe=document.createElement('div');
    probe.style.cssText='position:fixed;visibility:hidden;pointer-events:none;width:0;height:0';
    probe.style.borderRadius=value;document.body.appendChild(probe);
    try{return getComputedStyle(probe).borderRadius;}finally{probe.remove();}
  },token);
  await expect(control).toHaveCSS('border-radius',expected);
}

export async function expectThemeForeground(control: Locator, token: string) {
  const expected=await control.page().evaluate(value=>{
    const probe=document.createElement('div');probe.style.color=value;
    document.body.appendChild(probe);
    try{return getComputedStyle(probe).color;}finally{probe.remove();}
  },token);
  await expect(control).toHaveCSS('color',expected);
}
