import { expect, test } from '@playwright/test';

test('se a aba cair durante a geração, a imagem pronta volta na próxima abertura', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });

	// Mesmo estado que uma geração em andamento deixa quando o sistema fecha a aba
	await page.evaluate(async () => {
		const canvas = new OffscreenCanvas(64, 64);
		canvas.getContext('2d')?.fillRect(8, 8, 48, 48);
		const cache = await caches.open('studio3d-checkpoint');
		await cache.put(
			'/studio3d-checkpoint/image',
			new Response(await canvas.convertToBlob(), { headers: { 'content-type': 'image/png', 'x-name': 'rob%C3%B4' } })
		);
		sessionStorage.setItem('studio3d-running', 'Reconstrução 3D');
	});
	await page.reload();

	const alert = page.getByRole('alert').filter({ hasText: 'A geração anterior parou em "Reconstrução 3D"' });
	await expect(alert).toBeVisible({ timeout: 30_000 });
	await expect(page.getByAltText('Imagem de origem')).toBeAttached();

	// Avisa uma vez só
	await page.reload();
	await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
	await page.waitForTimeout(1000);
	await expect(page.getByAltText('Imagem de origem')).toHaveCount(0);
});
