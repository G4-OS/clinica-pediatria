import test from 'node:test';
import assert from 'node:assert/strict';
import { assertOperationPermissions, assertRequestPermissions, documentSection } from '../src/lib/request-permissions';
import type { AccountPermissions } from '../src/lib/account-permissions';

const user = (modulePermissions: AccountPermissions, allUnits = false) => ({ modulePermissions, allUnits });
const check = (scope: ReturnType<typeof user>, path: string, method = 'GET') => {
  const u = new URL('/api/' + path, 'https://clinica.example');
  assertRequestPermissions(scope, u.pathname, method, u.searchParams);
};

test('leitura não habilita alterações e compartilhamento de listas não habilita detalhe', () => {
  const account = user({ agenda:'read' });
  check(account,'appointments');
  check(account,'professionals?unit=selecionada');
  assert.throws(() => check(account,'appointments','POST'), /permissão/);
  assert.throws(() => check(account,'professionals/profissional'), /permissão/);
  assert.throws(() => check(account,'ledger'), /permissão/);
});

test('mutações por operação validam o setor do payload e a abrangência da configuração', () => {
  const account = user({ atendimento:'write', configuracoes:'write', guias:'read' });
  assertOperationPermissions(account, 'CONVERSATION_CONTROL','');
  assert.throws(() => assertOperationPermissions(account,'REQUEST','TOKEN'), /permissão/);
  assert.throws(() => assertOperationPermissions(account,'SETTINGS_SAVE',''), /unidades/);
  assertOperationPermissions(account,'UNIT_HOURS_SAVE','');
  assert.throws(() => check(account,'desk-core/sync','POST'), /unidades/);
});

test('mutação em rota indireta não herda outro módulo; perfil continua acessível sem módulos', () => {
  check(user({}), 'profile/password','POST');
  assert.throws(() => check(user({ financeiro:'write' }),'actions/adjustment-reverse','POST'), /permissão/);
  check(user({ repasses:'write' }), 'professionals/id/payout','POST');
  assert.equal(documentSection('id',null),'pacientes');
  assert.equal(documentSection(null,'id'),'profissionais');
  assert.equal(documentSection(null,null),'financeiro');
});
