import { route, unitParam } from '@/server/route';
import { whatsappStatus } from '@/server/whatsapp/whatsapp';
export const runtime = 'nodejs';

// Situação do número de WhatsApp da unidade (e o QR code enquanto não conecta).
export const GET = route((req, ctx) => whatsappStatus(ctx, unitParam(req, ctx)));
