import { assertDeskCoreTenant } from './tenant';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ApiError } from '@/lib/errors';

// Ligação com o Desk Core (motor de atendimento por IA separado).
// AI_ENGINE=desk-core liga; DESK_CORE_URL/DESK_CORE_API_KEY identificam a clínica no Desk Core;
// DESK_CORE_TOOLS_SECRET protege as ferramentas que a Integrar expõe; DESK_CORE_WEBHOOK_SECRET confere os eventos.

export function deskCoreConfig() {
  const enabled = process.env.AI_ENGINE === 'desk-core';
  const raw =
    process.env.DESK_CORE_URL?.trim() ||
    (process.env.NODE_ENV === 'production' ? '' : 'http://127.0.0.1:4100/mcp');
  let url = '';
  try {
    const parsed = new URL(raw);
    if (
      ['https:', 'http:'].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    )
      url = parsed.href.replace(/\/$/, '');
  } catch {
    /* O painel indica o campo que precisa de correção. */
  }
  return {
    enabled,
    url,
    apiKey: process.env.DESK_CORE_API_KEY?.trim() || '',
    toolsSecret: process.env.DESK_CORE_TOOLS_SECRET?.trim() || '',
    webhookSecret: process.env.DESK_CORE_WEBHOOK_SECRET?.trim() || '',
    configured:
      enabled &&
      !!url &&
      !!process.env.DESK_CORE_API_KEY?.trim() &&
      !!process.env.DESK_CORE_TOOLS_SECRET?.trim() &&
      !!process.env.DESK_CORE_WEBHOOK_SECRET?.trim(),
  };
}

export const deskCoreEnabled = () => deskCoreConfig().enabled;

/** Referência da conversa da Integrar dentro do Desk Core. */
export const deskCoreRef = (conversationId: string) => 'integrar:' + conversationId;

let cached: { key: string; client: Client } | null = null;
async function connection() {
  const cfg = deskCoreConfig();
  if (!cfg.url)
    throw new ApiError(
      503,
      'Confira DESK_CORE_URL. Informe a URL completa do endpoint MCP da clínica.',
    );
  if (!cfg.configured)
    throw new ApiError(
      503,
      'Configure DESK_CORE_API_KEY, DESK_CORE_TOOLS_SECRET e DESK_CORE_WEBHOOK_SECRET.',
    );
  const key = cfg.url + '|' + cfg.apiKey;
  if (cached?.key === key) return cached.client;
  const client = new Client({ name: 'integrar', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(cfg.url), {
      requestInit: { headers: { Authorization: 'Bearer ' + cfg.apiKey } },
    }),
  );
  cached = { key, client };
  return client;
}

/** Chama uma ferramenta do Desk Core. Erros do Desk Core viram ApiError com a mensagem dele. */
export async function deskCore<T = any>(
  tenantId: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  await assertDeskCoreTenant(tenantId);
  let r: any;
  try {
    r = await (
      await connection()
    ).callTool({ name, arguments: args }, undefined, {
      timeout: 150000,
    });
  } catch (e) {
    cached = null;
    if (e instanceof ApiError) throw e;
    throw new ApiError(503, 'O Desk Core não respondeu: ' + (e as Error).message.slice(0, 200));
  }
  if (r.isError) {
    const text = r.content?.[0]?.text || 'Erro no desk-core.';
    throw new ApiError(/não encontrad/i.test(text) ? 404 : 422, text);
  }
  return (r.structuredContent?.resultado ?? r.structuredContent) as T;
}

/** Chama o Desk Core sem derrubar a operação da clínica se ele estiver fora (ações de equipe). */
export async function deskCoreQuiet(
  tenantId: string,
  name: string,
  args: Record<string, unknown> = {},
) {
  if (!deskCoreEnabled()) return null;
  try {
    return await deskCore(tenantId, name, args);
  } catch (e) {
    if (e instanceof ApiError && [403, 404].includes(e.status)) return null;
    console.error('[desk-core]', name, (e as Error).message);
    return null;
  }
}

let healthAt = 0,
  healthOk = false;
export async function deskCoreOnline(tenantId: string) {
  await assertDeskCoreTenant(tenantId);
  if (Date.now() - healthAt < 15000) return healthOk;
  healthAt = Date.now();
  try {
    const r = await fetch(deskCoreConfig().url.replace(/\/mcp$/, '/health'), {
      signal: AbortSignal.timeout(3000),
    });
    healthOk = r.ok;
  } catch {
    healthOk = false;
  }
  return healthOk;
}
