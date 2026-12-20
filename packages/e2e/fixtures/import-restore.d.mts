import type { Page } from '@playwright/test';
export function fillImportPages(page: Page, count: number, fill: (index: number) => Promise<void>): Promise<void>;
export function continueSavedScans(page: Page): Promise<void>;
