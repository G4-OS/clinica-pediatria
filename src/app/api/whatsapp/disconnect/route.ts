import { jsonInput } from '@/server/http';
import { writeRoute } from '@/server/route';
import { whatsappDisconnect } from '@/server/whatsapp/whatsapp';
export const runtime = 'nodejs';

// Desconecta o número da unidade. As conversas continuam na clínica.
export const POST = writeRoute(async (req, ctx) => whatsappDisconnect(ctx, await jsonInput(req)));
