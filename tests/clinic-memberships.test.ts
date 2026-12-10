import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { pool, query, transaction } from '../src/lib/db';
import { issueSession, type Context } from '../src/lib/security';
import { profile, switchClinic } from '../src/server/auth';

after(() => pool.end());

test('perfil lista somente vínculos ativos e a troca de clínica renova a sessão no escopo de destino', async () => {
  const user = randomUUID(), clinic = randomUUID(), other = randomUUID(), inactive = randomUUID();
  const req = new NextRequest('http://localhost/api/profile/clinics');
  const session = await transaction(async (c) => {
    await c.query('INSERT INTO users(id,name,email) VALUES($1,$2,$3)', [user,'Pessoa de teste',user+'@test.invalid']);
    for (const tenant of [clinic, other, inactive]) {
      const unit = randomUUID();
      await c.query('INSERT INTO tenants(id,name) VALUES($1,$2)', [tenant, 'Clínica '+tenant]);
      await c.query('INSERT INTO units(id,name,tenant_id) VALUES($1,$2,$3)', [unit,'Unidade',tenant]);
      await c.query("INSERT INTO memberships(user_id,tenant_id,role,unit_ids,active) VALUES($1,$2,'RECEPTION',ARRAY[$3::uuid],$4)", [user,tenant,unit,tenant!==inactive]);
    }
    return issueSession(c,req,clinic,user,'PASSWORD');
  });
  const ctx: Context = {userId:user,tenantId:clinic,sessionId:session.id,role:'RECEPTION',unitIds:[],name:'Pessoa'};
  const data = await profile(ctx);
  assert.deepEqual(data.clinics.map(c=>c.id).sort(), [clinic,other].sort());
  await assert.rejects(switchClinic(req,ctx,{tenantId:inactive}), {status:403});
  await assert.rejects(switchClinic(req,ctx,{tenantId:randomUUID()}), {status:403});
  await assert.rejects(switchClinic(req,{...ctx,mustChangePassword:true},{tenantId:other}), {status:403});
  const changed = await switchClinic(req,ctx,{tenantId:other});
  assert.equal(changed.status,200);
  assert.ok(changed.cookies.get('integrar_access')?.value);
  const sessions = await query('SELECT tenant_id,revoked_at FROM sessions WHERE user_id=$1',[user]);
  assert.equal(sessions.length,2);
  assert.ok(sessions.find(s=>s.tenant_id===clinic)?.revoked_at);
  assert.equal(sessions.find(s=>s.tenant_id===other)?.revoked_at,null);
  const audit = await query("SELECT tenant_id,action FROM audit_events WHERE actor_id=$1 ORDER BY action",[user]);
  assert.deepEqual(audit,[{tenant_id:other,action:'auth.clinic_entered'},{tenant_id:clinic,action:'auth.clinic_left'}]);
});
