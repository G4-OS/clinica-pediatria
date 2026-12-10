import { permit } from '@/lib/security';
import { managers } from '@/server/repository';
import { deskCoreStatus } from '@/server/desk-core/sync';
import { route } from '@/server/route';
export const runtime = 'nodejs';

// Situação da ligação com o Desk Core (motor de IA separado), para a tela de Integrações.
export const GET = route(async (_req, ctx) => {
  permit(ctx, managers);
  return deskCoreStatus(ctx.tenantId);
});
