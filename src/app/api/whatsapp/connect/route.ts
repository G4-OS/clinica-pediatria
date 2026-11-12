import { jsonInput } from '@/server/http';
import { writeRoute } from '@/server/route';
import { whatsappConnect } from '@/server/whatsapp/whatsapp';
export const runtime = 'nodejs';

// Cria a instância na Evolution API e devolve o QR code para parear o número.
export const POST = writeRoute(async (req, ctx) => whatsappConnect(ctx, await jsonInput(req)));
