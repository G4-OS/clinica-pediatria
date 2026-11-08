import { permit } from '@/lib/security';
import { managers } from '@/server/repository';
import { syncTenantToBrain } from '@/server/brain/sync';
import { brainConfig } from '@/server/brain/client';
import { ApiError } from '@/lib/errors';
import { writeRoute } from '@/server/route';
export const runtime = 'nodejs';

// Reenvia toda a configuração da clínica ao brain-desk (persona, filas, agentes, cenários, inatividade,
// servidor de ferramentas e webhook). O mesmo que `npm run brain:sync`, pela tela de Integrações.
export const POST = writeRoute(async (_req, ctx) => {
  permit(ctx, managers);
  if (!brainConfig().configured)
    throw new ApiError(
      503,
      'O motor brain-desk não está configurado (AI_ENGINE=brain e as variáveis BRAIN_* no .env).',
    );
  return syncTenantToBrain(ctx.tenantId);
});
