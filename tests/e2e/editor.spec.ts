import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

const mode = (page: Page) => page.getByLabel('Modo do editor');
const tab = (page: Page, name: string) => page.getByRole('tab', { name }).click();
/** No celular o painel se recolhe para mostrar a cena recém-aberta. */
async function openPanel(page: Page) {
	const handle = page.getByRole('button', { name: 'Abrir painel' });
	if (await handle.isVisible()) await handle.click();
}
const stats = (page: Page) => page.locator('text=/\\d+ vértices ·/').first();

test.describe('editor 3D', () => {
	test.describe.configure({ timeout: 120_000 });
	let errors: string[];

	test.beforeEach(async ({ page }) => {
		errors = [];
		page.on('pageerror', (e) => errors.push(e.message));
		page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
		await page.goto('/');
		await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
		await page.getByRole('navigation').getByRole('button', { name: 'Editar' }).click();
		await expect(mode(page)).toBeVisible();
	});
	test.afterEach(() => expect(errors).toEqual([]));

	async function center(page: Page) {
		const box = (await page.locator('canvas').first().boundingBox())!;
		return { x: box.x + box.width / 2, y: box.y + box.height * 0.45 };
	}

	test('cena parada não redesenha; mexer volta a desenhar', async ({ page }) => {
		await page.evaluate(() => {
			const w = window as unknown as { draws: number };
			w.draws = 0;
			const p = WebGL2RenderingContext.prototype;
			const { drawArrays, drawElements } = p;
			p.drawArrays = function (...a) { w.draws++; return drawArrays.apply(this, a); };
			p.drawElements = function (...a) { w.draws++; return drawElements.apply(this, a); };
		});
		const during = async (ms: number) => {
			const read = () => page.evaluate(() => (window as unknown as { draws: number }).draws);
			const before = await read();
			await page.waitForTimeout(ms);
			return (await read()) - before;
		};
		await expect.poll(() => during(700), { timeout: 30_000 }).toBe(0);
		await page.keyboard.press('g');
		expect(await during(1500)).toBeGreaterThan(0);
		await page.keyboard.press('Escape');
	});

	test('seleciona, extruda com valor digitado, desfaz e corta em anel', async ({ page }) => {
		await mode(page).selectOption('edit');
		await page.getByRole('button', { name: 'Faces (3)' }).click();
		const c = await center(page);
		await page.mouse.click(c.x, c.y);
		await expect(stats(page)).toContainText('1/6 faces');
		await page.keyboard.press('e');
		await page.keyboard.type('0.5');
		await page.keyboard.press('Enter');
		await expect(stats(page)).toContainText('/10 faces');
		await page.keyboard.press('Control+z');
		await expect(stats(page)).toContainText('/6 faces');
		await page.keyboard.press('Alt+a');
		await page.mouse.move(c.x, c.y);
		await page.keyboard.press('Control+r');
		await expect(stats(page)).toContainText('/10 faces');
	});

	test('esculpe depois do Remesh e o traço pode ser desfeito', async ({ page }) => {
		await mode(page).selectOption('sculpt');
		await page.getByRole('button', { name: 'Refazer malha para esculpir' }).click();
		await expect(page.getByText(/24\.576 faces/)).toBeVisible();
		const c = await center(page);
		await page.mouse.move(c.x, c.y);
		await page.mouse.down();
		await page.mouse.move(c.x + 30, c.y + 10, { steps: 4 });
		await page.mouse.up();
		await page.getByRole('button', { name: 'Desfazer' }).click();
		await page.getByRole('button', { name: 'Desfazer' }).click();
		await expect(page.getByText(/^6 faces/)).toBeVisible();
	});

	test('modificador, material com nós, render e GLB com textura assada', async ({ page }) => {
		await tab(page, 'Modific.');
		await page.getByLabel('Adicionar modificador').selectOption('bevel');
		await expect(page.getByText('Bevel', { exact: true }).last()).toBeVisible();
		await tab(page, 'Material');
		await page.getByRole('button', { name: 'Novo material' }).first().click();
		await page.getByRole('button', { name: 'Editar nós' }).click();
		await page.getByRole('button', { name: 'Adicionar nó' }).click();
		await page.getByRole('menuitem', { name: 'Tijolos' }).click();
		const out = page.getByRole('button', { name: 'Saída Cor de Tijolos' });
		const into = page.getByRole('button', { name: 'Entrada Cor base de Principled BSDF' });
		await expect(out).toBeInViewport();
		const [a, b] = [(await out.boundingBox())!, (await into.boundingBox())!];
		await page.mouse.move(a.x + a.width - 4, a.y + a.height / 2);
		await page.mouse.down();
		await page.mouse.move(b.x + 6, b.y + b.height / 2, { steps: 5 });
		await page.mouse.up();
		await expect(page.getByText('ligado a um nó')).toBeVisible();
		await page.getByRole('button', { name: 'Fechar editor' }).click();

		await tab(page, 'Cena');
		const [png] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Render PNG' }).click()]);
		const image = await readFile(await png.path());
		expect([image.readUInt32BE(16), image.readUInt32BE(20)]).toEqual([1920, 1080]);

		await page.getByRole('navigation').getByRole('button', { name: 'Visualizar' }).click();
		await openPanel(page);
		const [glb] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^\.glb$/i }).click()]);
		const file = await readFile(await glb.path());
		const json = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString());
		expect(json.images).toHaveLength(1);
		expect(json.materials[0].pbrMetallicRoughness.baseColorTexture).toBeDefined();
	});

	test('esqueleto, pose com keyframe e projeto salvo e reaberto', async ({ page }) => {
		await tab(page, 'Objeto');
		await page.getByRole('button', { name: 'Braço' }).click();
		await mode(page).selectOption('pose');
		await tab(page, 'Ferramenta');
		await page.getByRole('option', { name: 'Antebraço' }).click();
		const c = await center(page);
		await page.mouse.move(c.x, c.y);
		await page.keyboard.press('r');
		await page.keyboard.press('z');
		await page.keyboard.type('50');
		await page.keyboard.press('Enter');
		await expect(page.getByRole('textbox', { name: /Rotação.*Z/ })).toHaveValue('50');
		await page.getByRole('button', { name: 'Inserir keyframe', exact: true }).first().click();
		await mode(page).selectOption('object');
		await tab(page, 'Cena');
		const [saved] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /studio3d/ }).click()]);
		const buffer = await readFile(await saved.path());
		await page.reload();
		await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
		await page.locator('input[type="file"][accept*=".studio3d"]').setInputFiles({ name: 'cena.studio3d', mimeType: 'application/octet-stream', buffer });
		await expect(mode(page)).toBeVisible();
		await openPanel(page);
		await tab(page, 'Cena');
		await expect(page.getByRole('button', { name: 'Armature', exact: true })).toBeVisible();
	});
});
