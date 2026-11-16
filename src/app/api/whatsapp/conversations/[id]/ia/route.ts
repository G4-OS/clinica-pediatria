import { jsonInput } from '@/server/http';
import { writeRoute } from '@/server/route';
import { whatsappAiControl } from '@/server/whatsapp/whatsapp';
export const runtime = 'nodejs';

// Pausa ou devolve a IA numa conversa do WhatsApp.
export const POST = writeRoute<{ id: string }>(async (req, ctx, { id }) =>
  whatsappAiControl(ctx, id, await jsonInput(req)),
);
