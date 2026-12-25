import { defineConfig } from '@playwright/test';

export default defineConfig({
	// A GPU dos testes é emulada na CPU: a primeira iluminação leva segundos
	expect: { timeout: 20_000 },
	testDir: 'tests/e2e',
	timeout: 45_000,
	use: {
		baseURL: 'http://127.0.0.1:4173',
		headless: true,
		launchOptions: {
			args: [
				'--use-gl=angle',
				'--use-angle=swiftshader',
				'--enable-unsafe-swiftshader',
				'--ignore-gpu-blocklist'
			]
		}
	},
	webServer: {
		command: 'bun run preview -- --host 127.0.0.1 --port 4173 --strictPort',
		url: 'http://127.0.0.1:4173',
		reuseExistingServer: !process.env.CI,
		timeout: 30_000
	},
	projects: [
		{ name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
		{ name: 'mobile', use: { viewport: { width: 390, height: 844 } } }
	]
});
