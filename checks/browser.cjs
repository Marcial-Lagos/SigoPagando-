// Prueba de aceptación opcional. Playwright Core solo se instala en el runner de CI.
const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');

async function run() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ locale: 'es-CL', timezoneId: 'America/Santiago' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const button = name => page.getByRole('button', { name, exact: true });
    const card = page.locator('article.sub');
    async function mutate(name, route) {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/api/' + route) && r.request().method() === 'POST'),
        button(name).click()
      ]);
      assert.equal(response.status(), 200, route);
      return response.json();
    }
    await page.goto('http://localhost:3000');
    const imported = await mutate('Importar 2 copias', 'import');
    assert.deepEqual(imported.result, { added: 1, duplicates: 1 });
    await card.getByRole('heading', { name: 'Luma Studio' }).waitFor();
    assert.equal(await card.count(), 1);
    await mutate('+ 24 h', 'advance');
    await page.getByText('Primer aviso', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Actividad', exact: true }).click();
    await page.getByText('Luma Studio · correo · simulado', { exact: true }).waitFor();
    await page.getByRole('link', { name: 'Resumen', exact: true }).click();
    await mutate('+ 24 h', 'advance');
    await page.getByText('Luma Studio · móvil · simulado', { exact: true }).waitFor();

    async function authorize(outcome) {
      await card.getByRole('button', { name: 'Cancelar', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Resultado del proveedor simulado').selectOption(outcome);
      await dialog.getByRole('checkbox').check();
      await mutate('Autorizar orden simulada', 'act');
      await card.getByRole('button', { name: 'Revocar orden' }).waitFor();
      await mutate('+ 1 h', 'advance');
    }
    await authorize('éxito');
    await card.getByText('Cancelada', { exact: true }).waitFor();
    assert.match(await card.innerText(), /Comprobante SIM-/);

    await page.getByRole('link', { name: 'Ajustes' }).click();
    await button('Reiniciar demo').click();
    await mutate('Confirmar', 'reset');
    await page.getByRole('link', { name: 'Resumen', exact: true }).click();
    await mutate('Importar 2 copias', 'import');
    await authorize('fallo');
    await card.getByText('Orden fallida', { exact: true }).waitFor();
    assert.equal(await card.getByText('Cancelada', { exact: true }).count(), 0);
    assert.deepEqual(errors, []);
    console.log('Recorrido en navegador completado: duplicados, escalamiento, autorización, éxito y fallo.');
  } finally {
    await browser.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
