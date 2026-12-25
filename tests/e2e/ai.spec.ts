import { chromium, expect, test, type Page } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Roda os modelos REAIS no navegador (baixa ~1,5 GB na primeira vez).
 * Uso: bun run test:ai — AI_PROFILE guarda os modelos entre execuções.
 */
test.skip(!process.env.AI_E2E, 'defina AI_E2E=1 para testar com os modelos reais');
test.setTimeout(30 * 60_000);

const profile = process.env.AI_PROFILE ?? join(tmpdir(), 'studio3d-ai-profile');

async function waitForJob(page: Page): Promise<void> {
	const cancel = page.getByRole('button', { name: 'Cancelar' });
	await expect(cancel).toBeVisible();
	await expect(cancel).toBeHidden({ timeout: 25 * 60_000 });
	const alert = page.getByRole('alert');
	expect(await alert.count(), (await alert.allTextContents()).join()).toBe(0);
}

async function triangles(page: Page): Promise<number> {
	const text = await page.locator('footer').innerText();
	return Number(/([\d.]+)\s*tris/.exec(text)?.[1]?.replaceAll('.', '') ?? 0);
}

test('texto em português → imagem → objeto 3D → cena por profundidade', async ({ baseURL }, info) => {
	const context = await chromium.launchPersistentContext(profile, {
		viewport: { width: 1280, height: 900 },
		args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']
	});
	try {
		const page = await context.newPage();
		page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(m.type(), m.text()));
		await page.goto(baseURL ?? '/');
		await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
		await page.getByRole('button', { name: 'Gerar IA' }).click();
		await page.getByLabel('Descrição').fill(process.env.AI_PROMPT ?? 'um dragão verde de brinquedo');

		await page.getByRole('button', { name: 'Gerar imagem e 3D' }).click();
		await waitForJob(page);
		await expect(page.getByAltText('Imagem de origem')).toBeVisible();
		await expect(page.getByAltText('Objeto recortado')).toBeVisible();
		console.log(await page.locator('footer').innerText(), await page.locator('aside').innerText());
		expect(await triangles(page)).toBeGreaterThan(5_000);
		await page.waitForTimeout(1500);
		await page.screenshot({ path: info.outputPath('objeto-3d.png') });

		await page.getByRole('button', { name: 'Cena', exact: true }).click();
		await page.getByRole('button', { name: 'Gerar 3D desta imagem' }).click();
		await waitForJob(page);
		await expect(page.getByAltText('Mapa de profundidade')).toBeVisible();
		await page.waitForTimeout(1500);
		await page.screenshot({ path: info.outputPath('cena.png') });
	} finally {
		await context.close();
	}
});
