import 'dotenv/config';
import { pool, transaction } from '../src/lib/db';
import { hashPassword, passwordRule, strongEnough } from '../src/lib/password';
import { provisionTenant } from '../src/server/provisioning';

// Usuário base de um ambiente novo: se o banco ainda não tem nenhuma clínica real, cria a clínica e
// a conta da direção com o e-mail e a senha do ambiente. Roda na subida do container, depois das
// migrações. Idempotente: com uma clínica já cadastrada, não faz nada.
// A senha nunca fica no código: vem de BOOTSTRAP_ADMIN_PASSWORD (variável secreta do servidor).
//   BOOTSTRAP_ADMIN_EMAIL, BOOTSTRAP_ADMIN_PASSWORD, BOOTSTRAP_CLINIC_NAME (opcional)

async function main() {
  const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!email || !password) return;
  if (!strongEnough(password)) throw new Error('BOOTSTRAP_ADMIN_PASSWORD fraca: ' + passwordRule);
  const passwordHash = await hashPassword(password);
  const created = await transaction(async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(hashtext('integrar-setup'))");
    const {
      rows: [{ n }],
    } = await c.query('SELECT count(*)::int AS n FROM tenants WHERE demo_admin_user_id IS NULL');
    if (n) return null;
    const r = await provisionTenant(c, {
      name: process.env.BOOTSTRAP_CLINIC_NAME?.trim() || 'Clínica',
      units: ['Matriz'],
      admin: { name: 'Administrador master', email },
    });
    await c.query(
      'UPDATE users SET password_hash=$2,must_change_password=false,password_changed_at=now() WHERE lower(email)=$1',
      [r.adminEmail, passwordHash],
    );
    await c.query(
      "INSERT INTO audit_events(tenant_id,unit_id,actor_id,action,entity_type,details) SELECT $1,NULL,id,'platform.setup','platform',$3 FROM users WHERE lower(email)=$2",
      [r.tenantId, r.adminEmail, JSON.stringify({ origem: 'bootstrap' })],
    );
    return r.adminEmail;
  });
  console.log(created ? `Usuário base criado: ${created}` : 'Já existe clínica cadastrada: usuário base não criado.');
}

main()
  .catch((e) => {
    console.error('Bootstrap do usuário base falhou:', (e as Error).message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
