import { ApiError } from '@/lib/errors';

// Cliente da Evolution API (WhatsApp não oficial, Baileys). Dois modos:
//  - servidor próprio (compose.whatsapp.yaml): EVOLUTION_API_KEY é a chave global e a clínica cria
//    uma instância por unidade;
//  - servidor compartilhado (multiempresa): EVOLUTION_INSTANCE é a instância que o operador criou e
//    EVOLUTION_API_KEY é a chave dela. A clínica não cria nem apaga instância.

type Json = Record<string, any>;

function config() {
  const url = process.env.EVOLUTION_URL?.replace(/\/$/, '');
  const key = process.env.EVOLUTION_API_KEY;
  if (!url || !key)
    throw new ApiError(
      503,
      'WhatsApp não configurado: defina EVOLUTION_URL e EVOLUTION_API_KEY no .env.',
    );
  return { url, key };
}

/** Nome da instância no servidor compartilhado; null quando a clínica tem servidor próprio. */
export function fixedInstance() {
  return process.env.EVOLUTION_INSTANCE?.trim() || null;
}

export function evolutionConfigured() {
  return !!(process.env.EVOLUTION_URL && process.env.EVOLUTION_API_KEY);
}

async function call<T = Json>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs = 20000,
): Promise<T> {
  const { url, key } = config();
  let res: Response;
  try {
    res = await fetch(url + path, {
      method,
      headers: { apikey: key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new ApiError(
      503,
      'O servidor de WhatsApp (Evolution API) não respondeu. Ele está rodando?',
    );
  }
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const msg = json?.response?.message ?? json?.message ?? json?.error ?? `HTTP ${res.status}`;
    throw new ApiError(
      res.status === 404 ? 404 : 502,
      `Evolution API: ${Array.isArray(msg) ? msg.join('; ') : String(msg)}`.slice(0, 400),
    );
  }
  return json as T;
}

// MESSAGES_UPDATE traz o recibo de cada mensagem enviada (entregue, lida).
const WEBHOOK_EVENTS = [
  'MESSAGES_UPSERT',
  'MESSAGES_UPDATE',
  'CONNECTION_UPDATE',
  'QRCODE_UPDATED',
];

export const evolution = {
  /** Cria a instância (um número) já com o webhook apontado para a clínica. */
  createInstance: (instance: string, webhookUrl: string) =>
    call('POST', '/instance/create', {
      instanceName: instance,
      integration: 'WHATSAPP-BAILEYS',
      qrcode: true,
      groupsIgnore: true,
      alwaysOnline: false,
      readMessages: false,
      webhook: {
        url: webhookUrl,
        byEvents: false,
        base64: true,
        events: WEBHOOK_EVENTS,
      },
    }),

  /** Reaponta o webhook (o endereço da clínica pode ter mudado). */
  setWebhook: (instance: string, webhookUrl: string) =>
    call('POST', `/webhook/set/${instance}`, {
      webhook: {
        enabled: true,
        url: webhookUrl,
        byEvents: false,
        base64: true,
        events: WEBHOOK_EVENTS,
      },
    }),

  /** QR code para parear (base64 da imagem) enquanto o número não está conectado. */
  connect: (instance: string) =>
    call<{ base64?: string; code?: string; pairingCode?: string | null; count?: number }>(
      'GET',
      `/instance/connect/${instance}`,
    ),

  state: (instance: string) =>
    call<{ instance: { instanceName: string; state: 'open' | 'connecting' | 'close' } }>(
      'GET',
      `/instance/connectionState/${instance}`,
    ),

  fetch: async (instance: string) => {
    const r = await call<any[]>(
      'GET',
      `/instance/fetchInstances?instanceName=${encodeURIComponent(instance)}`,
    );
    return Array.isArray(r) ? r[0] : null;
  },

  logout: (instance: string) => call('DELETE', `/instance/logout/${instance}`),

  remove: (instance: string) => call('DELETE', `/instance/delete/${instance}`),

  sendText: (instance: string, to: string, text: string) =>
    call<{ key?: { id?: string } }>(
      'POST',
      `/message/sendText/${instance}`,
      { number: to, text },
      30000,
    ),

  /** Mídia de uma mensagem recebida, quando o webhook não trouxe o base64. */
  mediaBase64: (instance: string, messageId: string) =>
    call<{ base64?: string; mimetype?: string; fileName?: string }>(
      'POST',
      `/chat/getBase64FromMediaMessage/${instance}`,
      { message: { key: { id: messageId } }, convertToMp4: false },
      60000,
    ),
};
