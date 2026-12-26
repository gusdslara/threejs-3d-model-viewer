import { expect, test } from '@playwright/test';

test('instala como app e abre sem internet', async ({ page, context }) => {
	await page.goto('/');
	const href = await page.locator('link[rel="manifest"]').getAttribute('href');
	const manifest = (await (await page.request.get(new URL(href!, page.url()).href)).json()) as { display: string; icons: { src: string; sizes: string; purpose: string }[] };
	expect(manifest.display).toBe('standalone');
	expect(manifest.icons.map((i) => `${i.sizes} ${i.purpose}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable']);
	for (const icon of manifest.icons) expect((await page.request.get(`/${icon.src}`)).headers()['content-type']).toBe('image/png');

	await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
	await context.setOffline(true);
	await page.reload();
	await expect(page.getByRole('button', { name: 'Novo modelo' })).toBeVisible({ timeout: 30_000 });
	await page.getByRole('button', { name: 'Novo modelo' }).click();
	await expect(page.getByRole('dialog')).toBeVisible();
});
