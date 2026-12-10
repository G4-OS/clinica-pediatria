import { writeRoute } from '@/server/route';
import { jsonInput } from '@/server/http';
import { switchClinic } from '@/server/auth';

export const runtime = 'nodejs';
export const POST = writeRoute(async (req, ctx) => switchClinic(req, ctx, await jsonInput(req)));
