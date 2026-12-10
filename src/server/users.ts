import { randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { query, transaction } from '@/lib/db';
import { ApiError } from '@/lib/errors';
import { permit, hash, type Context, type Role } from '@/lib/security';
import {
  assertModuleAccess,
  rolePermissionModules,
  type AccountPermissions,
} from '@/lib/account-permissions';
import { hashPassword } from '@/lib/password';
import { audit, managers } from './repository';
import { queueInvite } from './access-links';
import { deliverSoon, mailMode } from './mail';
const roles = ['ADMIN', 'MANAGEMENT', 'RECEPTION', 'CLINICIAN', 'AUDIT', 'FINANCE'] as const;

// Senha provisória legível (sem 0/O, 1/l/I), em três grupos, sempre com letras e números.
export function temporaryPassword() {
  const letters = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ',
    digits = '23456789',
    all = letters + digits;
  for (;;) {
    const raw = Array.from({ length: 12 }, () => all[randomInt(all.length)]).join('');
    if (/\d/.test(raw) && /[a-zA-Z]/.test(raw)) return raw.match(/.{4}/g)!.join('-');
  }
}

const input = z
  .object({
    name: z.string().trim().min(3, 'Informe o nome completo.').max(120),
    email: z.string().trim().toLowerCase().pipe(z.email('E-mail inválido.').max(200)),
    role: z.enum(roles),
    module_permissions: z
      .record(z.string(), z.enum(['read', 'write']))
      .nullable()
      .optional(),
    unit_ids: z.array(z.uuid()).max(50).default([]),
    professional_id: z.uuid().nullable().optional(),
    job_title: z
      .string()
      .trim()
      .max(80)
      .transform((v) => v || null)
      .optional(),
  })
  .strict();

function guardRole(ctx: Context, role: Role) {
  if (role === 'ADMIN' && ctx.role !== 'ADMIN')
    throw new ApiError(403, 'Somente a direção clínica concede o perfil de direção.');
}
function delegable(ctx: Context, role: Role, policy: AccountPermissions | null) {
  if (role === 'ADMIN' && ctx.role !== 'ADMIN') return false;
  if (!ctx.modulePermissions) return true;
  // Restoring the role default also grants future modules and cannot be delegated by a restricted account.
  if (policy === null) return false;
  return Object.entries(policy).every(
    ([key, level]) =>
      ctx.modulePermissions![key] === 'write' ||
      (level === 'read' && ctx.modulePermissions![key] === 'read'),
  );
}

function validatePolicy(ctx: Context, role: Role, policy: AccountPermissions | null) {
  const available = rolePermissionModules(role);
  if (policy && Object.keys(policy).some((key) => !available.includes(key)))
    throw new ApiError(422, 'Um dos módulos selecionados não está disponível para este perfil.');
  if (!delegable(ctx, role, policy))
    throw new ApiError(403, 'Você só pode conceder permissões que possui.');
}

// Include deactivated units still assigned to this administrator to allow correcting old accounts.
const scopedUnits = `ARRAY(SELECT DISTINCT unit_id FROM (
  SELECT unnest($SCOPE::uuid[]) AS unit_id UNION ALL
  SELECT i.id FROM memberships actor JOIN units i ON i.tenant_id=actor.tenant_id AND i.id=ANY(actor.unit_ids)
  WHERE actor.tenant_id=$1 AND actor.user_id=$2 AND NOT i.active) AS granted)`;
async function target(c: PoolClient, ctx: Context, id: string) {
  z.uuid().parse(id);
  if (id === ctx.userId)
    throw new ApiError(
      422,
      'Seus próprios dados e acessos são ajustados em Meu perfil ou por outro gestor.',
    );
  await c.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [ctx.tenantId]);
  await c.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [id]);
  const {
    rows: [row],
  } = await c.query(
    `SELECT u.id,u.name,u.email,u.job_title,m.role,m.unit_ids,m.active,m.module_permissions,
      EXISTS(SELECT 1 FROM memberships other WHERE other.user_id=u.id AND other.tenant_id<>m.tenant_id) AS shared_identity,
      m.unit_ids <@ ${scopedUnits.replace('$SCOPE', '$4')} AS in_scope FROM users u JOIN memberships m ON m.user_id=u.id AND m.tenant_id=$1 WHERE u.id=$3 FOR UPDATE OF m`,
    [ctx.tenantId, ctx.userId, id, ctx.unitIds],
  );
  if (!row) throw new ApiError(404, 'Usuário não encontrado.');
  if (!row.in_scope) throw new ApiError(403, 'A conta possui unidades fora do seu escopo.');
  guardRole(ctx, row.role);
  if (!delegable(ctx, row.role, row.module_permissions))
    throw new ApiError(403, 'A conta possui permissões fora do seu escopo.');
  return row;
}
async function assertOtherAdmin(
  c: PoolClient,
  ctx: Context,
  id: string,
  replacementUnits: string[] = [],
) {
  const {
    rows: [{ count }],
  } = await c.query(
    `SELECT count(*)::int AS count FROM memberships m WHERE m.tenant_id=$1 AND m.role='ADMIN' AND m.active AND m.module_permissions IS NULL AND NOT EXISTS(SELECT 1 FROM units u WHERE u.tenant_id=m.tenant_id AND u.active AND NOT u.id=ANY(CASE WHEN m.user_id=$2 THEN $3::uuid[] ELSE m.unit_ids END)) AND (m.user_id<>$2 OR cardinality($3::uuid[])>0)`,
    [ctx.tenantId, id, replacementUnits],
  );
  if (!count)
    throw new ApiError(
      422,
      'A clínica precisa de ao menos uma conta ativa de direção com acesso integral e a todas as unidades.',
    );
}
// Resolve unidades e vínculo profissional: o profissional define a unidade de quem atende.
async function access(
  c: PoolClient,
  ctx: Context,
  d: z.infer<typeof input>,
  userId: string | null,
) {
  let unitIds = [...new Set(d.unit_ids)],
    professional: any = null;
  if (d.role === 'CLINICIAN') {
    if (!d.professional_id)
      throw new ApiError(
        422,
        'Vincule o cadastro do profissional para liberar a agenda e os prontuários dele.',
      );
    const {
      rows: [p],
    } = await c.query(
      "SELECT p.id,p.name,p.unit_id,p.metadata->>'user_id' AS user_id,lu.email AS linked_email FROM professionals p LEFT JOIN users lu ON lu.id::text=p.metadata->>'user_id' WHERE p.tenant_id=$1 AND p.id=$2 AND p.active=true FOR UPDATE OF p",
      [ctx.tenantId, d.professional_id],
    );
    if (!p) throw new ApiError(422, 'Profissional inválido ou desligado.');
    if (p.user_id && p.user_id !== userId)
      throw new ApiError(409, 'Este profissional já está vinculado a outro usuário.');
    professional = p;
    unitIds = [p.unit_id];
  }
  if (!unitIds.length) throw new ApiError(422, 'Selecione ao menos uma unidade.');
  if (unitIds.some((u) => !ctx.unitIds.includes(u)))
    throw new ApiError(403, 'Você só concede acesso às unidades que administra.');
  return { unitIds, professional };
}
async function relink(c: PoolClient, ctx: Context, userId: string, professionalId: string | null) {
  await c.query(
    "UPDATE professionals SET metadata=metadata-'user_id',version=version+1 WHERE tenant_id=$1 AND metadata->>'user_id'=$2::text AND id IS DISTINCT FROM $3::uuid",
    [ctx.tenantId, userId, professionalId],
  );
  if (professionalId)
    await c.query(
      "UPDATE professionals SET metadata=metadata||jsonb_build_object('user_id',$3::text),version=version+1 WHERE tenant_id=$1 AND id=$2 AND metadata->>'user_id' IS DISTINCT FROM $3::text",
      [ctx.tenantId, professionalId, userId],
    );
}

export async function listUsers(ctx: Context, params: URLSearchParams) {
  permit(ctx, managers);
  assertModuleAccess(ctx, ['usuarios'], false);
  const unit = params.get('unit') ? z.uuid().parse(params.get('unit')) : null;
  if (unit && !ctx.unitIds.includes(unit)) throw new ApiError(403, 'Unidade não autorizada.');
  const q = '%' + (params.get('q') || '').trim().slice(0, 100) + '%',
    role = params.get('role') || '',
    status = params.get('status') || 'active';
  const rows = await query(
    `SELECT u.id,u.name,u.email,u.job_title,u.last_login_at,(u.password_hash IS NOT NULL) AS has_password,u.must_change_password,m.role,m.unit_ids,m.module_permissions,EXISTS(SELECT 1 FROM memberships other WHERE other.user_id=u.id AND other.tenant_id<>m.tenant_id) AS shared_identity,m.active,m.created_at,m.deactivated_at,(u.id=$2) AS is_self,p.id AS professional_id,p.name AS professional_name
  FROM users u JOIN memberships m ON m.user_id=u.id AND m.tenant_id=$1 LEFT JOIN professionals p ON p.tenant_id=m.tenant_id AND p.metadata->>'user_id'=u.id::text
  WHERE m.unit_ids <@ ${scopedUnits.replace('$SCOPE', '$6')} AND ($7::uuid IS NULL OR $7=ANY(m.unit_ids)) AND (u.name ILIKE $3 OR u.email ILIKE $3) AND ($4='' OR m.role=$4) AND ($5='all' OR m.active=($5='active')) ORDER BY m.active DESC,u.name LIMIT 500`,
    [ctx.tenantId, ctx.userId, q, role, status, ctx.unitIds, unit],
  );
  const [summary] = await query(
    `SELECT count(*) FILTER (WHERE m.active)::int AS active,count(*) FILTER (WHERE NOT m.active)::int AS inactive,count(*) FILTER (WHERE m.active AND u.must_change_password)::int AS pending,count(*) FILTER (WHERE m.active AND u.password_hash IS NULL)::int AS without_password FROM users u JOIN memberships m ON m.user_id=u.id AND m.tenant_id=$1 WHERE m.unit_ids <@ ${scopedUnits.replace('$SCOPE', '$3')} AND ($4::uuid IS NULL OR $4=ANY(m.unit_ids))`,
    [ctx.tenantId, ctx.userId, ctx.unitIds, unit],
  );
  const units = await query(
    'SELECT id,name FROM units WHERE tenant_id=$1 AND id=ANY($2::uuid[]) ORDER BY name',
    [ctx.tenantId, ctx.unitIds],
  );
  const professionals = await query(
    `SELECT p.id,p.name,p.specialty,p.unit_id,p.registration->'modules' AS modules,lu.id AS user_id FROM professionals p LEFT JOIN users lu ON lu.id::text=p.metadata->>'user_id' WHERE p.tenant_id=$1 AND p.active=true AND p.unit_id=ANY($2::uuid[]) ORDER BY p.name`,
    [ctx.tenantId, ctx.unitIds],
  );
  const canWrite = !ctx.modulePermissions || ctx.modulePermissions.usuarios === 'write';
  const data = rows.map((row) => ({
    ...row,
    can_manage: canWrite && !row.is_self && delegable(ctx, row.role, row.module_permissions),
  }));
  const rolePermissions = Object.fromEntries(
    roles.map((role) => [role, rolePermissionModules(role)]),
  );
  return {
    data,
    summary,
    units,
    professionals,
    rolePermissions,
    canGrantAdmin: canWrite && ctx.role === 'ADMIN',
  };
}

export async function createUser(ctx: Context, raw: unknown) {
  permit(ctx, managers);
  assertModuleAccess(ctx, ['usuarios'], true);
  const d = input.parse(raw);
  guardRole(ctx, d.role);
  const policy = d.module_permissions ?? null;
  validatePolicy(ctx, d.role, policy);
  const password = temporaryPassword(),
    passwordHash = await hashPassword(password);
  const user = await transaction(async (c) => {
    const {
      rows: [existing],
    } = await c.query(
      'SELECT u.id,u.verified_email,u.password_hash IS NOT NULL AND NOT u.must_change_password AS activated,m.user_id IS NOT NULL AS member FROM users u LEFT JOIN memberships m ON m.user_id=u.id AND m.tenant_id=$2 WHERE lower(u.email)=$1 FOR UPDATE OF u',
      [d.email, ctx.tenantId],
    );
    if (existing?.member)
      throw new ApiError(
        409,
        'Já existe um usuário com este e-mail. Reative ou edite o cadastro existente.',
      );
    if (existing && (!existing.activated || existing.verified_email !== d.email))
      throw new ApiError(
        409,
        'Para autorizar esta conta, peça que o titular defina uma senha pessoal usando o link de recuperação enviado ao seu e-mail.',
      );
    const u =
      existing ||
      (
        await c.query(
          'INSERT INTO users(name,email,job_title,password_hash,must_change_password,password_changed_at) VALUES($1,$2,$3,$4,true,now()) RETURNING id',
          [d.name, d.email, d.job_title ?? null, passwordHash],
        )
      ).rows[0];
    if (existing) await invalidateAccessLinks(c, u.id);
    const { unitIds, professional } = await access(c, ctx, d, u.id);
    await c.query(
      'INSERT INTO memberships(tenant_id,user_id,role,unit_ids,active,created_by,module_permissions) VALUES($1,$2,$3,$4,true,$5,$6)',
      [ctx.tenantId, u.id, d.role, unitIds, ctx.userId, policy],
    );
    await relink(c, ctx, u.id, professional?.id || null);
    await audit(c, ctx, 'user.created', 'users', u.id, null, {
      email: d.email,
      role: d.role,
      modulePermissions: policy,
      unitIds,
      professionalId: professional?.id || null,
    });
    // Convite por e-mail com link para a pessoa definir a própria senha (72 h).
    const mailId = existing
      ? null
      : await queueInvite(c, ctx, { id: u.id, name: d.name, email: d.email });
    return { id: u.id, mailId };
  });
  if (!user.mailId)
    return {
      id: user.id,
      email: d.email,
      existingAccount: true,
      temporaryPassword: null,
      invite: null,
    } as const;
  await deliverSoon(user.mailId);
  return {
    id: user.id,
    existingAccount: false as const,
    email: d.email,
    temporaryPassword: password,
    invite: { mode: mailMode() },
  };
}

export async function updateUser(ctx: Context, id: string, raw: unknown) {
  permit(ctx, managers);
  assertModuleAccess(ctx, ['usuarios'], true);
  const d = input.parse(raw);
  guardRole(ctx, d.role);
  return transaction(async (c) => {
    const before = await target(c, ctx, id);
    const policy =
      d.module_permissions === undefined ? before.module_permissions : d.module_permissions;
    validatePolicy(ctx, d.role, policy);
    if (
      before.shared_identity &&
      (d.email !== before.email ||
        d.name !== before.name ||
        (d.job_title !== undefined && d.job_title !== before.job_title))
    )
      throw new ApiError(
        403,
        'O titular da conta compartilhada administra seus próprios dados pessoais.',
      );
    const {
      rows: [clash],
    } = await c.query('SELECT id FROM users WHERE lower(email)=$1 AND id<>$2', [d.email, id]);
    if (clash) throw new ApiError(409, 'Outro usuário já usa este e-mail.');
    const { unitIds, professional } = await access(c, ctx, d, id);
    if (before.role === 'ADMIN' && before.module_permissions === null && before.active)
      await assertOtherAdmin(c, ctx, id, d.role === 'ADMIN' && policy === null ? unitIds : []);
    if (!before.shared_identity)
      await c.query(
        'UPDATE users SET verified_email=CASE WHEN email=$3 THEN verified_email END,name=$2,email=$3,job_title=$4,updated_at=now() WHERE id=$1',
        [id, d.name, d.email, d.job_title ?? null],
      );
    await c.query(
      'UPDATE memberships SET role=$3,unit_ids=$4,module_permissions=$5,updated_at=now() WHERE tenant_id=$1 AND user_id=$2',
      [ctx.tenantId, id, d.role, unitIds, policy],
    );
    await relink(c, ctx, id, professional?.id || null);
    // E-mail é a identidade de login: trocá-lo encerra as sessões abertas.
    if (before.email !== d.email) {
      await invalidateAccessLinks(c, id);
      await c.query(
        'UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',
        [id],
      );
    }
    await audit(c, ctx, 'user.updated', 'users', id, null, {
      before: {
        name: before.name,
        email: before.email,
        role: before.role,
        unitIds: before.unit_ids,
        modulePermissions: before.module_permissions,
      },
      after: {
        name: d.name,
        email: d.email,
        role: d.role,
        unitIds,
        modulePermissions: policy,
        professionalId: professional?.id || null,
      },
    });
    return { ok: true };
  });
}

export async function setUserActive(ctx: Context, id: string, raw: unknown) {
  permit(ctx, managers);
  assertModuleAccess(ctx, ['usuarios'], true);
  const { active, reason } = z
    .object({ active: z.boolean(), reason: z.string().trim().max(300).optional() })
    .strict()
    .parse(raw);
  return transaction(async (c) => {
    const before = await target(c, ctx, id);
    if (before.active === active) return { ok: true };
    if (!active && before.role === 'ADMIN') await assertOtherAdmin(c, ctx, id);
    if (!active && !reason) throw new ApiError(422, 'Informe o motivo da desativação.');
    await c.query(
      'UPDATE memberships SET active=$3,deactivated_at=CASE WHEN $3 THEN NULL ELSE now() END,updated_at=now() WHERE tenant_id=$1 AND user_id=$2',
      [ctx.tenantId, id, active],
    );
    let revoked = 0;
    if (!active)
      revoked =
        (
          await c.query(
            'UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND tenant_id=$2 AND revoked_at IS NULL',
            [id, ctx.tenantId],
          )
        ).rowCount || 0;
    await audit(c, ctx, active ? 'user.reactivated' : 'user.deactivated', 'users', id, null, {
      reason: reason || null,
      revokedSessions: revoked,
    });
    return { ok: true, revoked };
  });
}

export async function assertLinkedAccountManageable(
  c: PoolClient,
  ctx: Context,
  userId: string | undefined,
) {
  if (!userId) return;
  const {
    rows: [member],
  } = await c.query(
    "SELECT role,module_permissions,unit_ids FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND role='CLINICIAN' FOR SHARE",
    [ctx.tenantId, userId],
  );
  if (!member) return;
  assertModuleAccess(ctx, ['usuarios'], true);
  if (
    userId === ctx.userId ||
    !delegable(ctx, member.role, member.module_permissions) ||
    member.unit_ids.some((id: string) => !ctx.unitIds.includes(id))
  )
    throw new ApiError(403, 'O acesso desta conta só pode ser ajustado por um gestor autorizado.');
}

async function invalidateAccessLinks(c: PoolClient, userId: string) {
  await c.query('UPDATE access_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL', [
    userId,
  ]);
}
function guardCredentials(sharedIdentity: boolean) {
  if (sharedIdentity)
    throw new ApiError(
      403,
      'O titular da conta compartilhada redefine a senha pela tela de entrada.',
    );
}

export async function resetUserPassword(ctx: Context, id: string) {
  permit(ctx, managers);
  assertModuleAccess(ctx, ['usuarios'], true);
  const password = temporaryPassword(),
    passwordHash = await hashPassword(password);
  return transaction(async (c) => {
    const before = await target(c, ctx, id);
    guardCredentials(before.shared_identity);
    if (!before.active) throw new ApiError(422, 'Reative o acesso antes de redefinir a senha.');
    await invalidateAccessLinks(c, id);
    await c.query(
      'UPDATE users SET verified_email=NULL,password_hash=$2,must_change_password=true,password_changed_at=now(),updated_at=now() WHERE id=$1',
      [id, passwordHash],
    );
    const revoked =
      (
        await c.query(
          'UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',
          [id],
        )
      ).rowCount || 0;
    await c.query('DELETE FROM rate_limits WHERE key=$1', [
      'login-account:' + hash(before.email).slice(0, 32),
    ]);
    await audit(c, ctx, 'user.password_reset', 'users', id, null, { revokedSessions: revoked });
    return { id, email: before.email, temporaryPassword: password };
  });
}

/** Reenvia o convite por e-mail (novo link; os anteriores deixam de valer). */
export async function resendInvite(ctx: Context, id: string) {
  permit(ctx, managers);
  assertModuleAccess(ctx, ['usuarios'], true);
  const r = await transaction(async (c) => {
    const user = await target(c, ctx, id);
    guardCredentials(user.shared_identity);
    if (!user.active) throw new ApiError(422, 'Reative o acesso antes de reenviar o convite.');
    const mailId = await queueInvite(c, ctx, user);
    await audit(c, ctx, 'user.invite_sent', 'users', id, null, { email: user.email });
    return { mailId, email: user.email };
  });
  await deliverSoon(r.mailId);
  return { id, email: r.email, invite: { mode: mailMode() } };
}
