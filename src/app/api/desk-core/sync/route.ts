import { permit } from '@/lib/security';
import { managers } from '@/server/repository';
import { syncTenantToDeskCore } from '@/server/desk-core/sync';
import { deskCoreConfig } from '@/server/desk-core/client';
import { ApiError } from '@/lib/errors';
import { writeRoute } from '@/server/route';
export const runtime = 'nodejs';

// Reenvia toda a configuração da clínica ao Desk Core (persona, filas, agentes, cenários, inatividade,
// servidor de ferramentas e webhook). O mesmo que `npm run desk-core:sync`, pela tela de Integrações.
export const POST = writeRoute(async (_req, ctx) => {
  permit(ctx, managers);
  if (!deskCoreConfig().configured)
    throw new ApiError(
      503,
      'O motor Desk Core não está configurado (AI_ENGINE=desk-core e as variáveis DESK_CORE_* no .env).',
    );
  return syncTenantToDeskCore(ctx.tenantId);
});
