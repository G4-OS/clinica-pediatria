import { permit } from '@/lib/security';
import { managers } from '@/server/repository';
import { deployScenarios, scenariosDeployment } from '@/server/desk-core/knowledge';
import { route, writeRoute } from '@/server/route';
export const runtime = 'nodejs';
export const maxDuration = 120;

// Cenários da clínica no Desk Core: situação de cada um e o botão de implantar todos.
export const GET = route(async (_req, ctx) => {
  permit(ctx, managers);
  return scenariosDeployment(ctx.tenantId);
});

export const POST = writeRoute(async (_req, ctx) => {
  permit(ctx, managers);
  return deployScenarios(ctx.tenantId);
});
