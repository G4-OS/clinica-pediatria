import { handleDeskCoreEvent } from '@/server/desk-core/webhook';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Eventos do Desk Core (webhooks assinados).
export const POST = (req: Request) => handleDeskCoreEvent(req);
