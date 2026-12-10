import { query } from '@/lib/db';
import { ApiError } from '@/lib/errors';

export async function deskCoreTenantId() {
  const configured = process.env.DESK_CORE_TENANT_ID?.trim();
  const rows = await query<{ id: string }>(
    'SELECT id FROM tenants WHERE demo_admin_user_id IS NULL AND ($1::text IS NULL OR id::text=$1) ORDER BY id LIMIT 2',
    [configured?.toLowerCase() || null],
  );
  if (rows.length !== 1)
    throw new ApiError(
      503,
      'Defina DESK_CORE_TENANT_ID com o identificador da clínica vinculada a esta credencial do Desk Core.',
    );
  return rows[0].id;
}
export async function assertDeskCoreTenant(tenantId: string) {
  if (tenantId !== (await deskCoreTenantId()))
    throw new ApiError(403, 'O Desk Core não está vinculado a esta clínica.');
}
