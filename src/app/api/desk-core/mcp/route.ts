import { handleToolsRequest } from '@/server/desk-core/tools-server';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Ferramentas da clínica para o Desk Core (servidor MCP, Streamable HTTP sem sessão).
export const POST = (req: Request) => handleToolsRequest(req);
export const GET = () => Response.json({ error: 'Use POST.' }, { status: 405 });
