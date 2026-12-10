import { permit } from '@/lib/security';
import { managers } from '@/server/repository';
import { askKnowledge } from '@/server/desk-core/knowledge';
import { writeRoute } from '@/server/route';
export const runtime = 'nodejs';
export const maxDuration = 60;

// Pergunta de teste à base de conhecimento: o Core responde só com os documentos e mostra os trechos.
export const POST = writeRoute(async (req, ctx) => {
  permit(ctx, managers);
  const { pergunta } = await req.json();
  return askKnowledge(ctx.tenantId, String(pergunta || ''));
});
