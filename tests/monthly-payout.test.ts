import 'dotenv/config';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { pool, query, transaction } from '../src/lib/db';
import { type Context } from '../src/lib/security';
import { provisionTenant } from '../src/server/provisioning';
import { create, update, command, detail } from '../src/server/service';
import { payoutRows, payoutDetails, reviewPayout } from '../src/server/payouts';

test('repasse mensal é revisado e lançado uma única vez por competência, mesmo sem sessões', async () => {
  const clinic = await transaction((c) =>
    provisionTenant(c, {
      name: 'Clínica Repasse',
      units: ['Matriz', 'Filial'],
      admin: { name: 'Direção Teste', email: randomUUID() + '@test.invalid' },
    }),
  );
  const unit = clinic.unitIds[0];
  const ctx: Context = {
    tenantId: clinic.tenantId,
    userId: clinic.adminId,
    unitIds: clinic.unitIds,
    sessionId: randomUUID(),
    role: 'ADMIN',
    name: 'Direção',
  };
  const [room] = await query(
    "INSERT INTO rooms(tenant_id,unit_id,name,capacity) VALUES($1,$2,'Sala',1) RETURNING id",
    [ctx.tenantId, unit],
  );
  const [spec] = await query('SELECT code FROM specialties WHERE tenant_id=$1 LIMIT 1', [
    ctx.tenantId,
  ]);
  const data = {
    name: 'Pessoa Teste',
    unit_id: unit,
    room_id: room.id,
    specialty: spec.code,
    contract: 'PJ',
    monthly_rate: 4000.55,
    registration: {
      tax_id: '52998224725',
      email: 'ficha@test.invalid',
      company: 'Clínica',
      council: 'CRP 123',
      admission: '2025-01-01',
    },
    metadata: { pj_documents_confirmed: true, session_rate_30: 80 },
  };
  const fixed = await create(ctx, 'professionals', data);
  assert.equal(Number(fixed.hourly_rate), 0);
  assert.equal(Number(fixed.metadata.session_rate_30), 0);
  const restricted = { ...ctx, modulePermissions: { profissionais: 'write' as const } };
  assert.equal((await detail(restricted, 'professionals', fixed.id)).monthly_rate, undefined);
  const range = { from: '2026-01-21', to: '2026-02-20' };
  const secondUnit = clinic.unitIds[1];
  const [secondRoom] = await query(
    "INSERT INTO rooms(tenant_id,unit_id,name,capacity) VALUES($1,$2,'Sala',1) RETURNING id",
    [ctx.tenantId, secondUnit],
  );
  const linked = { ...data, unit_id: secondUnit, room_id: secondRoom.id, source_agenda_id: fixed.id };
  await assert.rejects(create(ctx, 'professionals', linked), { constraint: 'professionals_one_monthly_agenda' });
  await create(ctx, 'professionals', { ...linked, monthly_rate: null, hourly_rate: 120 });
  assert.equal((await payoutRows(ctx, secondUnit, undefined, range)).length, 0);
  const closing = { unit_id: unit, period_from: range.from, period_to: range.to };
  const current = async () =>
    (await payoutRows(ctx, unit, undefined, range)).find((r) => r.id === fixed.id)!;
  assert.equal((await payoutRows(ctx, unit))[0].review_status, 'SELECT_MONTH');
  assert.equal(
    (await payoutRows(ctx, unit, undefined, { from: '2026-02-01', to: range.to }))[0].amount,
    0,
  );
  assert.equal((await current()).amount, 4000.55);
  assert.equal((await current()).sessions, 0);
  await assert.rejects(command(ctx, 'professionals', fixed.id, 'payout', closing), /aprove/);
  const review = async (action: string, amount?: number) =>
    reviewPayout(ctx, fixed.id, {
      action,
      amount,
      period_from: range.from,
      period_to: range.to,
      snapshot: (await current()).snapshot,
      reason: 'Conferência do contrato mensal.',
    });
  await review('ADJUST', -100);
  await review('SEND');
  const [notice] = await query(
    "SELECT message FROM operation_requests WHERE tenant_id=$1 AND professional_id=$2 AND kind='PAYOUT'",
    [ctx.tenantId, fixed.id],
  );
  assert.match(notice.message, /repasse fixo mensal/);
  await review('CONFIRM');
  await review('APPROVE');
  const close = () => command(ctx, 'professionals', fixed.id, 'payout', closing);
  const requests = await Promise.allSettled([close(), close()]);
  assert.equal(requests.filter((r) => r.status === 'fulfilled').length, 1);
  const mirror = await payoutDetails(ctx, fixed.id, range);
  assert.equal(mirror.current.review_status, 'CLOSED');
  assert.equal(mirror.current.amount, 0);
  assert.equal(mirror.history.length, 1);
  assert.equal(mirror.history[0].amount, 3900.55);
  assert.equal(
    (await payoutRows(ctx, unit, undefined, { from: '2026-02-21', to: '2026-03-20' }))[0].amount,
    4000.55,
  );
  const hourly = await update(ctx, 'professionals', fixed.id, {
    version: fixed.version,
    data: { ...data, monthly_rate: null, hourly_rate: 100 },
  });
  assert.equal(hourly.monthly_rate, null);
  assert.equal(Number(hourly.hourly_rate), 100);
  const [plan] = await query(
    "INSERT INTO insurers(tenant_id,name) VALUES($1,'Plano Teste') RETURNING id",
    [ctx.tenantId],
  );
  const [patient] = await query(
    "INSERT INTO patients(tenant_id,unit_id,name,birth_date,guardian,phone,insurer_id) VALUES($1,$2,'Teste','2020-03-01','Família','11999999999',$3) RETURNING id",
    [ctx.tenantId, unit, plan.id],
  );
  const visit = async (start: string) =>
    query(
      `INSERT INTO appointments(tenant_id,unit_id,professional_id,patient_id,room_id,specialty,starts_at,ends_at,status,evolution,arrived_at,audit_status)
    VALUES($1,$2,$3,$4,$5,$6,$7::timestamptz,$7::timestamptz+interval '1 hour','COMPLETED','Sessão fictícia',$7::timestamptz,'APPROVED')`,
      [ctx.tenantId, unit, fixed.id, patient.id, room.id, spec.code, start],
    );
  await visit('2026-02-02T14:00:00Z');
  assert.equal((await current()).review_status, 'EMPTY');
  await visit('2026-03-02T14:00:00Z');
  const march = (
    await payoutRows(ctx, unit, undefined, { from: '2026-02-21', to: '2026-03-20' })
  )[0];
  assert.equal(march.sessions, 1);
  assert.equal(march.amount, 100);
  const marchDates = { period_from: '2026-02-21', period_to: '2026-03-20' };
  for (const action of ['SEND', 'CONFIRM', 'APPROVE'])
    await reviewPayout(ctx, fixed.id, {
      action,
      ...marchDates,
      snapshot: march.snapshot,
      reason: 'Conferência do repasse por hora.',
    });
  await command(ctx, 'professionals', fixed.id, 'payout', { unit_id: unit, ...marchDates });
  await update(ctx, 'professionals', fixed.id, { version: hourly.version, data });
  const afterSwitch = (
    await payoutRows(ctx, unit, undefined, {
      from: marchDates.period_from,
      to: marchDates.period_to,
    })
  )[0];
  assert.equal(afterSwitch.review_status, 'HOURLY_PAID');
  assert.equal(afterSwitch.amount, 0);
  assert.equal((await payoutDetails(ctx, fixed.id, range)).history.length, 2);
});
after(() => pool.end());
