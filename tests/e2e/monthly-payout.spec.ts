import { expect, test } from '@playwright/test';
import { testAccounts } from '../../scripts/test-db';

test('cadastro e fechamento de um repasse fixo mensal sem sessões', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(testAccounts.ADMIN);
  await page.getByLabel('Senha', { exact: true }).fill(process.env.E2E_PASSWORD!);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/inicio');
  await page.goto('/profissionais');
  await page.getByRole('button', { name: 'Cadastrar profissional' }).click();
  const form = page.getByRole('dialog');
  const name = 'PROFISSIONAL MENSAL DE TESTE';
  await form.getByLabel('Nome completo').fill(name);
  await form.getByLabel('CPF ou CNPJ').fill('52998224725');
  await form.getByLabel('E-mail profissional').fill('mensal@example.test');
  await form.getByLabel('Nome da empresa').fill('Clínica Teste');
  await form.getByLabel('Conselho de classe e número de registro').fill('CRFa 1234');
  await form.getByLabel('Data de admissão').fill('2020-01-10');
  await form.getByLabel('Especialidade', { exact: true }).selectOption({ label: 'Fonoaudiologia' });
  await form.getByLabel('Sala', { exact: true }).selectOption({ index: 1 });
  await form.getByLabel('Vínculo').selectOption('PJ');
  const mode = form.getByLabel('Modalidade de repasse');
  await expect(mode).toHaveValue('HOURLY');
  await mode.selectOption('MONTHLY');
  await expect(form.getByLabel('Repasse por hora (R$)')).toHaveCount(0);
  await form.getByLabel('Repasse fixo mensal (R$)').fill('4200.50');
  await form.getByRole('button', { name: 'Cadastrar', exact: true }).click();
  await expect(form).toHaveCount(0);
  await page.goto('/repasses');
  const row = page
    .getByRole('row')
    .filter({ has: page.getByRole('button', { name, exact: true }) });
  await expect(row).toContainText('Selecione o período de fechamento mensal');
  await page.getByRole('button', { name: /Fechamento \d/ }).click();
  await expect(row).toContainText('4.200,50');
  await row.getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('Fixo mensal disponível');
  await expect(
    page.getByRole('dialog').getByRole('row').filter({ hasText: 'Fixo mensal' }),
  ).toContainText('4.200,50');
});
