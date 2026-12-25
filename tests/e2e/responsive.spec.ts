import { expect, test, type Page } from '@playwright/test';

/** Cada tela define o próprio viewport; rodar em um só projeto evita repetir tudo. */
test.beforeEach(({}, info) => {
	test.skip(info.project.name !== 'desktop', 'os dispositivos já são definidos aqui');
});

type Layout = 'sheet' | 'rail' | 'wide';
const devices: { name: string; width: number; height: number; touch: boolean; layout: Layout }[] = [
	{ name: 'Android compacto', width: 360, height: 640, touch: true, layout: 'sheet' },
	{ name: 'iPhone SE', width: 375, height: 667, touch: true, layout: 'sheet' },
	{ name: 'iPhone 14', width: 390, height: 844, touch: true, layout: 'sheet' },
	{ name: 'Pixel 7', width: 412, height: 915, touch: true, layout: 'sheet' },
	{ name: 'iPhone 14 Pro Max', width: 430, height: 932, touch: true, layout: 'sheet' },
	{ name: 'iPhone 14 paisagem', width: 844, height: 390, touch: true, layout: 'rail' },
	{ name: 'tablet retrato', width: 768, height: 1024, touch: true, layout: 'sheet' },
	{ name: 'tablet paisagem', width: 1024, height: 768, touch: true, layout: 'wide' },
	{ name: 'notebook', width: 1366, height: 768, touch: false, layout: 'wide' },
	{ name: 'desktop', width: 1920, height: 1080, touch: false, layout: 'wide' }
];

const mode = (page: Page, name: string) => page.getByRole('navigation').getByRole('button', { name }).click();
const panelContent = (page: Page) => page.locator('aside > div');

async function openStudio(page: Page) {
	await page.goto('/');
	await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20_000 });
}

/** Controles visíveis cortados pela tela, sobrepostos na barra superior ou pequenos demais para o dedo. */
async function layoutProblems(page: Page, touch: boolean): Promise<string[]> {
	return page.evaluate((touch) => {
		const problems: string[] = [];
		if (document.documentElement.scrollWidth > innerWidth) problems.push('rolagem horizontal na página');
		const panel = document.querySelector('aside > div');
		if (panel && panel.scrollWidth > panel.clientWidth) problems.push('rolagem horizontal no painel');

		const label = (el: Element) => (el.getAttribute('aria-label') ?? el.textContent ?? el.tagName).trim().slice(0, 30);
		for (const el of document.querySelectorAll<HTMLElement>('button, a, select, textarea, input:not([type="file"])')) {
			// O quadro de nós tem pan e zoom próprios
			if (!el.checkVisibility() || el.closest('[inert], [data-canvas]') || el.tabIndex < 0) continue;
			// Caixas e sliders são acionados pela linha inteira do label
			const target = (el.matches('input') && el.closest('label')) || el;
			const box = target.getBoundingClientRect();
			if (!el.closest('[data-scroll]') && (box.left < -0.5 || box.right > innerWidth + 0.5)) problems.push(`fora da tela: ${label(el)}`);
			if (touch && (box.width < 43.5 || box.height < 43.5)) {
				problems.push(`alvo pequeno: ${label(el)} (${Math.round(box.width)}x${Math.round(box.height)})`);
			}
			if (touch && el.matches('select, textarea') && parseFloat(getComputedStyle(el).fontSize) < 16) {
				problems.push(`fonte menor que 16px: ${label(el)}`);
			}
		}

		const bar = [...document.querySelectorAll('header button, header h1, nav button')]
			.filter((el) => el.checkVisibility() && !el.matches('.sr-only'))
			.map((el) => ({ name: label(el), box: el.getBoundingClientRect() }));
		bar.forEach((a, i) => {
			for (const b of bar.slice(i + 1)) {
				const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
				const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
				if (x > 1 && y > 1) problems.push(`sobrepostos: ${a.name} e ${b.name}`);
			}
		});
		return problems;
	}, touch);
}

for (const device of devices) {
	test.describe(`${device.name} ${device.width}x${device.height}`, () => {
		// DPR 1: o renderizador por software dos testes é lento, e o DPR não muda o layout
		test.use({
			viewport: { width: device.width, height: device.height },
			isMobile: device.touch,
			hasTouch: device.touch,
			deviceScaleFactor: 1
		});

		test('controles na tela, painel abre e fecha, viewport com área útil', async ({ page }) => {
			await openStudio(page);
			expect(await layoutProblems(page, device.touch)).toEqual([]);

			for (const name of ['Visualizar', 'Editar', 'Gerar IA']) {
				await expect(page.getByRole('navigation').getByRole('button', { name })).toBeInViewport({ ratio: 1 });
			}

			// Com o painel aberto sobra uma área 3D utilizável
			await mode(page, 'Editar');
			await expect(panelContent(page)).toBeVisible();
			await expect(page.getByLabel('Modo do editor')).toBeVisible();
			await expect(page.getByRole('button', { name: 'Resetar câmera' })).toBeInViewport({ ratio: 1 });
			const open = (await page.locator('main').boundingBox())!;
			expect(open.width).toBeGreaterThanOrEqual(Math.min(device.width, 440));
			expect(open.height).toBeGreaterThanOrEqual(device.height * 0.42);

			for (const tab of ['Cena', 'Objeto', 'Modific.', 'Material', 'Ferramenta']) {
				await page.getByRole('tab', { name: tab }).click();
				expect(await layoutProblems(page, device.touch), tab).toEqual([]);
			}
			for (const tool of ['edit', 'sculpt', 'vertex', 'texture', 'object']) {
				await page.getByLabel('Modo do editor').selectOption(tool);
				expect(await layoutProblems(page, device.touch), tool).toEqual([]);
			}

			for (const [on, editor] of [['object', 'Nós do material'], ['edit', 'Editor de UV'], ['object', 'Linha do tempo']] as const) {
				await page.getByLabel('Modo do editor').selectOption(on);
				await page.getByRole('button', { name: /^(Vista|Ações e vista)$/ }).click();
				await page.getByRole('menuitemcheckbox', { name: editor }).click();
				expect(await layoutProblems(page, device.touch), editor).toEqual([]);
				await page.getByRole('button', { name: 'Fechar editor' }).click();
			}

			await mode(page, 'Gerar IA');
			expect(await layoutProblems(page, device.touch), 'Gerar IA').toEqual([]);
			// O último controle do formulário é alcançável rolando o painel
			await page.getByRole('button', { name: 'Apagar modelos' }).scrollIntoViewIfNeeded();
			await expect(page.getByRole('button', { name: 'Apagar modelos' })).toBeInViewport({ ratio: 0.95 });

			// Fecha: o viewport ganha espaço; abre de novo
			const toggle =
				device.layout === 'sheet'
					? page.getByRole('button', { name: /^(Abrir|Recolher) painel$/ })
					: page.getByRole('button', { name: 'Painel lateral' });
			await toggle.click();
			const area = async () => {
				const box = (await page.locator('main').boundingBox())!;
				return box.width * box.height;
			};
			await expect.poll(area).toBeGreaterThan(open.width * open.height * 1.2);
			await expect(page.getByLabel('Descrição')).not.toBeInViewport();
			await toggle.click();
			await expect.poll(area).toBeCloseTo(open.width * open.height, -1);
			await expect(panelContent(page)).toBeInViewport();
		});

		test('biblioteca, avisos e cartão inicial cabem na tela', async ({ page }) => {
			await page.addInitScript(() => Object.defineProperty(window, 'isSecureContext', { get: () => false }));
			await openStudio(page);
			await page
				.locator('input[type="file"][accept*=".studio3d"]')
				.setInputFiles({ name: 'quebrado.glb', mimeType: 'model/gltf-binary', buffer: Buffer.from('arquivo inválido') });
			await expect(page.getByRole('alert')).toBeVisible();
			await expect(page.getByRole('link', { name: 'Abrir em HTTPS' })).toBeInViewport({ ratio: 1 });
			expect(await layoutProblems(page, device.touch)).toEqual([]);

			// O erro não cobre o cartão inicial
			const alert = (await page.getByRole('alert').boundingBox())!;
			const card = (await page.getByRole('heading', { name: 'Cena vazia' }).boundingBox())!;
			expect(card.y).toBeGreaterThanOrEqual(alert.y + alert.height);
			await page.getByRole('button', { name: 'Fechar aviso' }).click();
			await expect(page.getByRole('alert')).toBeHidden();

			if (device.layout !== 'wide') await page.getByRole('button', { name: 'Mais ações' }).click();
			await page.getByRole('button', { name: 'Biblioteca', exact: true }).click();
			await expect(page.getByRole('dialog')).toBeInViewport({ ratio: 1 });
			expect(await layoutProblems(page, device.touch)).toEqual([]);
			await page.getByRole('button', { name: 'Fechar Biblioteca' }).click();
			await expect(page.getByRole('dialog')).toBeHidden();
		});
	});
}

test.describe('gestos no celular', () => {
	test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });

	async function swipe(page: Page, x: number, fromY: number, toY: number, dx = 0) {
		const cdp = await page.context().newCDPSession(page);
		const steps = 8;
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: fromY }] });
		for (let i = 1; i <= steps; i++) {
			await cdp.send('Input.dispatchTouchEvent', {
				type: 'touchMove',
				touchPoints: [{ x: x + (dx * i) / steps, y: fromY + ((toY - fromY) * i) / steps }]
			});
		}
		await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await cdp.detach();
	}

	async function countCanvasTouches(page: Page) {
		await page.evaluate(() => {
			const w = window as unknown as { canvasTouches: number };
			w.canvasTouches = 0;
			document.querySelector('canvas')!.addEventListener('pointerdown', () => w.canvasTouches++);
		});
		return () => page.evaluate(() => (window as unknown as { canvasTouches: number }).canvasTouches);
	}

	test('arrastar a alça abre e fecha; rolar o painel não mexe na cena', async ({ page }) => {
		await openStudio(page);
		const touches = await countCanvasTouches(page);
		const handle = page.getByRole('button', { name: /^(Abrir|Recolher) painel$/ });

		await mode(page, 'Editar');
		await mode(page, 'Gerar IA');
		await handle.click();
		await expect(handle).toHaveAttribute('aria-expanded', 'false');

		// Espera a animação de recolher terminar antes de medir a alça
		await expect.poll(async () => (await handle.boundingBox())!.y).toBeGreaterThan(740);
		let box = (await handle.boundingBox())!;
		await swipe(page, 120, box.y + 20, box.y - 330);
		await expect(handle).toHaveAttribute('aria-expanded', 'true');

		await expect.poll(async () => (await handle.boundingBox())!.y).toBeLessThan(box.y - 200);
		await swipe(page, 195, 740, 560);
		await expect.poll(() => panelContent(page).evaluate((el) => el.scrollTop)).toBeGreaterThan(50);
		expect(await touches()).toBe(0);

		box = (await handle.boundingBox())!;
		await swipe(page, 120, box.y + 20, 780);
		await expect(handle).toHaveAttribute('aria-expanded', 'false');
		expect(await touches()).toBe(0);
	});

	test('no toque dá para girar a câmera ou esculpir, sem rolar a página', async ({ page }) => {
		await openStudio(page);
		await mode(page, 'Editar');
		await page.getByLabel('Modo do editor').selectOption('sculpt');
		// Um cubo de 6 faces não tem vértice sob o pincel
		await page.getByRole('button', { name: 'Refazer malha para esculpir' }).click();
		await expect(page.getByText(/24\.576 faces/)).toBeVisible();
		await page.getByRole('button', { name: 'Girar câmera' }).click();
		const touches = await countCanvasTouches(page);
		const undo = page.getByRole('button', { name: 'Desfazer' });
		const main = (await page.locator('main').boundingBox())!;
		const [x, y] = [main.x + main.width / 2, main.y + main.height / 2];

		await swipe(page, x, y, y + 30, 40);
		expect(await touches()).toBe(1);

		await page.getByRole('button', { name: 'Pincel', exact: true }).click();
		await swipe(page, x, y, y + 20, 20);
		// Desfaz o traço, não o Remesh: prova que o dedo esculpiu
		await undo.click();
		await expect(page.getByText('Desfeito: Desenhar')).toBeVisible();
		await expect(page.getByText(/24\.576 faces/)).toBeVisible();
		// O traço não chegou aos controles de câmera
		expect(await touches()).toBe(1);
		expect(await page.evaluate(() => [scrollX, scrollY])).toEqual([0, 0]);
	});

	test('teclado virtual: o campo em foco e o painel ficam na área visível', async ({ page }) => {
		await openStudio(page);
		await mode(page, 'Gerar IA');
		await page.getByLabel('Descrição').focus();
		// O Chromium headless não abre teclado: simula o encolhimento do visualViewport
		await page.evaluate(() => {
			Object.defineProperty(visualViewport!, 'height', { configurable: true, get: () => 480 });
			visualViewport!.dispatchEvent(new Event('resize'));
		});
		await expect(page.getByRole('navigation')).toBeHidden();
		await expect
			.poll(async () => {
				const box = (await page.getByLabel('Descrição').boundingBox())!;
				return box.y >= 0 && box.y + box.height <= 480;
			})
			.toBe(true);

		await page.evaluate(() => {
			Object.defineProperty(visualViewport!, 'height', { configurable: true, get: () => 844 });
			visualViewport!.dispatchEvent(new Event('resize'));
		});
		await expect(page.getByRole('navigation')).toBeVisible();
	});
});
