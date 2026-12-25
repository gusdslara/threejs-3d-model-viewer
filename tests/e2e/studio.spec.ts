import { expect, test, type Page } from '@playwright/test';

/** Ações do arquivo ficam na barra superior no desktop e no menu "Mais ações" no celular. */
async function runAction(page: Page, name: string) {
	const menu = page.getByRole('button', { name: 'Mais ações' });
	if (await menu.isVisible()) await menu.click();
	await page.getByRole('button', { name, exact: true }).click();
}

test.describe('3D Studio WebGPU — E2E', () => {
	test('abre cena vazia, testa Novo, seletor de demo, Gerar por Texto, Rigging e Biblioteca', async ({ page }) => {
		const pageErrors: string[] = [];
		page.on('pageerror', (err) => pageErrors.push(err.message));

		await page.goto('/');
		await expect(page.locator('header')).toBeVisible();
		await expect(page.locator('footer')).toBeVisible();

		// Confirma isolamento cross-origin (SharedArrayBuffer)
		const isolated = await page.evaluate(() => self.crossOriginIsolated);
		expect(isolated).toBe(true);

		// Aguarda canvas ser montado e confirma que começa VAZIA
		await expect(page.locator('canvas').first()).toBeVisible({ timeout: 20_000 });
		await expect(page.getByRole('heading', { name: 'Cena vazia' })).toBeVisible();

		// Sem overflow horizontal (especialmente importante no mobile)
		const overflow = await page.evaluate(
			() => document.documentElement.scrollWidth > window.innerWidth + 1
		);
		expect(overflow).toBe(false);

		// Gerar IA: sem texto ou imagem, os botões ficam desabilitados (nada de geração falsa)
		await page.getByRole('button', { name: 'Gerar IA' }).click();
		await expect(page.getByRole('button', { name: 'Gerar imagem e 3D' })).toBeDisabled();
		await expect(page.getByRole('button', { name: 'Gerar 3D desta imagem' })).toBeDisabled();
		await page.getByLabel('Descrição').fill('castelo dourado');
		await expect(page.getByRole('button', { name: 'Gerar imagem e 3D' })).toBeEnabled();

		// Cancelar interrompe a geração e devolve a cena como estava
		await page.route('https://huggingface.co/**', (route) => route.abort());
		await page.getByRole('button', { name: 'Gerar só a imagem' }).click();
		await page.getByRole('button', { name: 'Cancelar' }).click();
		await expect(page.getByRole('status')).toBeHidden();
		await expect(page.getByRole('heading', { name: 'Cena vazia' })).toBeVisible();

		// Testa botão Novo (zera a cena)
		await runAction(page, 'Novo');
		await expect(page.getByRole('heading', { name: 'Cena vazia' })).toBeVisible();

		// Alterna para Editar -> cria primitiva Esfera -> Auto-Rigging
		await page.getByRole('button', { name: 'Editar' }).click();
		await page.getByRole('button', { name: 'Esfera' }).click();
		await expect(page.locator('footer')).toContainText('tris');

		await page.getByRole('button', { name: /Rigging/ }).click();
		await page.getByRole('button', { name: /Criar Esqueleto/ }).click();
		await expect(page.getByRole('button', { name: 'Heatmap Pesos' })).toBeVisible();

		// Salva na Biblioteca Local e confere
		await runAction(page, 'Salvar');
		await runAction(page, 'Biblioteca');
		await expect(page.getByText('Primitiva sphere.glb')).toBeVisible();
		await page.getByRole('button', { name: 'Fechar Biblioteca' }).click();

		expect(pageErrors).toEqual([]);
	});
});
