import { permit } from '@/lib/security';
import { managers } from '@/server/repository';
import { ingestKnowledge, listKnowledge, removeKnowledge } from '@/server/desk-core/knowledge';
import { route, writeRoute } from '@/server/route';
export const runtime = 'nodejs';
// A organização do documento pelo Core (títulos, assuntos, perguntas) leva alguns segundos.
export const maxDuration = 120;

// Base de conhecimento da clínica no Desk Core: listar, enviar (texto ou PDF) e remover documentos.
export const GET = route(async (_req, ctx) => {
  permit(ctx, managers);
  return listKnowledge(ctx.tenantId);
});

export const POST = writeRoute(async (req, ctx) => {
  permit(ctx, managers);
  return ingestKnowledge(ctx.tenantId, await req.json());
});

export const DELETE = writeRoute(async (req, ctx) => {
  permit(ctx, managers);
  return removeKnowledge(ctx.tenantId, new URL(req.url).searchParams.get('origem') || '');
});
