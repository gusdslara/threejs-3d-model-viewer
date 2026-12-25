import { readFile } from 'node:fs/promises';
import { expect, test, type CDPSession, type Page } from '@playwright/test';

async function runAction(page: Page, name: string) {
	const menu = page.getByRole('button', { name: 'Mais ações' });
	if (await menu.isVisible()) await menu.click();
	await page.getByRole('button', { name, exact: true }).click();
}

/** Retrato de 300 × 400 com um retângulo escuro no meio. */
async function photo(page: Page) {
	const url = await page.evaluate(() => {
		const c = document.createElement('canvas');
		c.width = 300;
		c.height = 400;
		const g = c.getContext('2d')!;
		g.fillStyle = '#f0e0c0';
		g.fillRect(0, 0, 300, 400);
		g.fillStyle = '#803020';
		g.fillRect(75, 100, 150, 300);
		return c.toDataURL('image/png');
	});
	return { name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(url.split(',')[1]!, 'base64') };
}

async function startNew(page: Page, name: RegExp) {
	await runAction(page, 'Novo');
	await page.getByRole('dialog', { name: 'Novo modelo' }).getByRole('button', { name }).click();
}

const mode = (page: Page) => page.getByLabel('Modo do editor');
const drawing = (page: Page) => page.getByRole('group', { name: 'Desenhar forma' });
const footer = (page: Page) => page.locator('footer');
async function center(page: Page) {
	const box = (await page.locator('canvas').first().boundingBox())!;
	return { x: box.x + box.width / 2, y: box.y + box.height * 0.45 };
}
/** Cliques seguidos no mesmo lugar contam como clique duplo; aqui os pontos são separados. */
async function outline(page: Page, points: [number, number][]) {
	const c = await center(page);
	for (const [x, y] of points) await page.mouse.click(c.x + x, c.y + y);
}

test.describe('modelar do zero', () => {
	test.describe.configure({ timeout: 120_000 });
	let errors: string[];

	test.beforeEach(async ({ page }) => {
		errors = [];
		page.on('pageerror', (e) => errors.push(e.message));
		await page.goto('/');
		await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
		await expect(page.getByRole('heading', { name: 'Cena vazia' })).toBeVisible();
	});
	test.afterEach(() => expect(errors).toEqual([]));

	test('contorna uma imagem de guia, e ela não vai para o arquivo exportado', async ({ page }) => {
		await page.getByRole('button', { name: 'Novo modelo' }).click();
		const chooser = page.waitForEvent('filechooser');
		await page.getByRole('button', { name: /Sobre uma imagem/ }).click();
		await (await chooser).setFiles(await photo(page));
		await expect(drawing(page)).toBeVisible();
		await expect(page.getByRole('button', { name: 'Vista: Frente' })).toHaveAttribute('aria-pressed', 'true');

		await outline(page, [[-60, 80], [60, 80], [60, -60], [-60, -60]]);
		await page.keyboard.press('Control+z');
		await outline(page, [[-40, -80]]);
		await outline(page, [[-60, 80]]); // de volta ao primeiro ponto: fecha
		await expect(drawing(page)).toBeHidden();
		await expect(footer(page)).toContainText('12 tris');

		await page.getByRole('button', { name: 'Imagem de guia' }).click();
		const card = page.getByRole('region', { name: 'Imagem de guia' });
		await expect(card.getByLabel('Altura')).toHaveValue('2');
		await card.getByRole('button', { name: 'Fechar guia' }).click();

		const download = page.waitForEvent('download');
		await runAction(page, 'Exportar GLB');
		const glb = await readFile(await (await download).path());
		const json = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString()) as { nodes: { name: string }[]; images?: unknown[] };
		expect([...new Set(json.nodes.map((n) => n.name))]).toEqual(['Forma']);
		expect(json.images ?? []).toHaveLength(0);
	});

	test('metade espelhada, torno e simetria deixam a peça fechada', async ({ page }) => {
		await startNew(page, /^Desenhar forma/);
		await page.getByRole('button', { name: 'Espelhar metade' }).click();
		await outline(page, [[2, 70], [70, 70], [40, -70], [2, -70]]);
		await page.keyboard.press('Enter');
		// Dois lados de 6 faces menos a parede do meio: (4 + 2 × 3) triângulos por lado
		await expect(footer(page)).toContainText('20 tris');

		await startNew(page, /^Desenhar forma/);
		await page.getByRole('button', { name: 'Girar', exact: true }).click();
		await outline(page, [[60, 70], [60, -70]]);
		await page.getByRole('button', { name: 'Criar forma' }).click();
		// 32 lados e duas tampas de 30 triângulos
		await expect(footer(page)).toContainText('124 tris');
	});

	test('Novo guarda a cena na Biblioteca e a próxima visita continua de onde parou', async ({ page }) => {
		await startNew(page, /^Cubo/);
		await page.keyboard.press('Shift+D');
		await page.keyboard.press('Enter');
		await expect(footer(page)).toContainText('24 tris');
		await startNew(page, /^Boneco/);
		await expect(page.getByText('"Novo modelo" foi guardado na Biblioteca.')).toBeVisible();
		await runAction(page, 'Biblioteca');
		await expect(page.getByText('Novo modelo.studio3d')).toHaveCount(1);
		await page.getByRole('button', { name: 'Fechar Biblioteca' }).click();

		await startNew(page, /^Cubo/);
		await page.keyboard.press('Shift+D');
		await page.keyboard.press('Enter');
		await expect.poll(() => page.evaluate(async () => {
			const root = await navigator.storage.getDirectory();
			const dir = await (await root.getDirectoryHandle('projects')).getDirectoryHandle('autosave').catch(() => null);
			return Boolean(dir);
		}), { timeout: 20_000 }).toBe(true);
		await page.waitForTimeout(500);
		await page.reload();
		await page.getByRole('button', { name: /Continuar de onde parou/ }).click();
		await expect(mode(page)).toHaveValue('object');
		await expect(footer(page)).toContainText('24 tris');
	});

	test('colar uma imagem cria a guia da vista atual', async ({ page }) => {
		await startNew(page, /^Cubo/);
		await page.getByRole('button', { name: 'Vista: Lado' }).click();
		const { buffer } = await photo(page);
		await page.evaluate((b64) => {
			const data = new DataTransfer();
			data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'colada.png', { type: 'image/png' }));
			document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
		}, buffer.toString('base64'));
		const card = page.getByRole('region', { name: 'Imagem de guia' });
		await expect(card.getByRole('button', { name: 'Direita' })).toHaveAttribute('aria-pressed', 'true');
		await expect(card.getByRole('button', { name: 'Contornar' })).toBeVisible();
	});

	test('busca roda o comando, e o que falta é explicado', async ({ page }) => {
		await startNew(page, /^Cubo/);
		await page.keyboard.press('Tab');
		await expect(mode(page)).toHaveValue('edit');
		await page.keyboard.press('F3');
		await page.keyboard.type('subdividir');
		await page.keyboard.press('Enter');
		await expect(page.getByText('Subdividir: selecione alguma aresta antes.')).toBeVisible();
		await page.keyboard.press('a');
		await page.keyboard.press('F3');
		await page.keyboard.type('subdividir');
		await page.keyboard.press('Enter');
		await expect(footer(page)).toContainText('48 tris');
	});
});

test.describe('modelar com os dedos', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
	test.describe.configure({ timeout: 120_000 });
	let cdp: CDPSession;
	type Finger = [number, number];
	const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', fingers: Finger[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: fingers.map(([x, y], id) => ({ x, y, id })) });

	test.beforeEach(async ({ page, isMobile }) => {
		test.skip(!isMobile);
		cdp = await page.context().newCDPSession(page);
		await page.goto('/');
		await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
		await expect(page.getByRole('heading', { name: 'Cena vazia' })).toBeVisible();
	});

	test('pinça aproxima sem marcar ponto; toque de dois dedos desfaz', async ({ page }) => {
		await startNew(page, /^Desenhar forma/);
		const { x, y } = await center(page);
		const undo = page.getByRole('button', { name: 'Desfazer ponto' });
		const dot = page.locator('svg[data-sketch] circle');
		await page.touchscreen.tap(x + 40, y);
		await page.touchscreen.tap(x - 40, y);
		await expect(dot).toHaveCount(2);
		const gap = async () => Math.abs(Number(await dot.nth(0).getAttribute('cx')) - Number(await dot.nth(1).getAttribute('cx')));
		const before = await gap();
		// O primeiro dedo já estava desenhando quando o segundo chega
		await send('touchStart', [[x - 30, y + 90]]);
		await send('touchStart', [[x - 30, y + 90], [x + 30, y + 90]]);
		for (let i = 1; i <= 8; i++) await send('touchMove', [[x - 30 - i * 6, y + 90], [x + 30 + i * 6, y + 90]]);
		await send('touchEnd', []);
		await expect.poll(gap).toBeGreaterThan(before * 1.3);
		await expect(dot).toHaveCount(2);
		await expect(undo).toBeEnabled();
		await send('touchStart', [[x - 60, y + 120], [x + 60, y + 120]]);
		await send('touchEnd', []);
		await expect(dot).toHaveCount(1);
	});

	test('dois toques entram na edição, dedo parado abre o menu e a soma dispensa o Shift', async ({ page }) => {
		await startNew(page, /^Cubo/);
		const { x, y } = await center(page);
		await send('touchStart', [[x, y]]);
		await expect(page.getByRole('menu', { name: 'Ações rápidas' }).getByRole('menuitem', { name: 'Duplicar' })).toBeVisible();
		await send('touchEnd', []);
		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu', { name: 'Ações rápidas' })).toBeHidden();

		await page.waitForTimeout(400);
		await page.touchscreen.tap(x, y);
		await page.touchscreen.tap(x, y);
		await expect(mode(page)).toHaveValue('edit');

		await page.getByRole('button', { name: 'Faces (3)' }).click();
		await page.getByRole('button', { name: 'Somar à seleção (Shift)' }).click();
		await page.waitForTimeout(400);
		await page.touchscreen.tap(x - 35, y + 20);
		await page.waitForTimeout(400);
		await page.touchscreen.tap(x + 45, y + 20);
		await page.getByRole('button', { name: 'Abrir painel' }).click();
		await expect(page.locator('text=/\\d+ vértices ·/').first()).toContainText('2/6 faces');
	});
});
