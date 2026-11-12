import { NextRequest, NextResponse } from 'next/server';
import { failure } from '@/lib/errors';
import { readLimited } from '@/server/http';
import { whatsappWebhook } from '@/server/whatsapp/whatsapp';
export const runtime = 'nodejs';

// Webhook público da Evolution API. Sem sessão: vale o token secreto da conexão na URL.
// Corpo até 25 MB (imagem e PDF chegam em base64).
export async function POST(req: NextRequest) {
  try {
    const body = JSON.parse((await readLimited(req, 25 * 1024 * 1024)).toString('utf8'));
    const r = await whatsappWebhook(req.nextUrl.searchParams.get('token'), body);
    return NextResponse.json(r, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}
