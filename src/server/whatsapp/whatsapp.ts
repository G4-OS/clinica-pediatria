import { deskCoreTenantId } from '@/server/desk-core/tenant';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { PoolClient } from 'pg';
import { PDFDocument } from 'pdf-lib';
import { z } from 'zod';
import { megabytes } from '@/lib/clinic-rules';
import { query, transaction } from '@/lib/db';
import { ApiError } from '@/lib/errors';
import { assertUnit, permit, type Context } from '@/lib/security';
import { aiConfiguration } from '../ai/providers';
import {
  deskCoreClose,
  deskCoreGiveBack,
  deskCoreTakeOver,
  RECEPTION_AGENT,
  retryInDeskCore,
  sendToDeskCore,
} from '../desk-core/bridge';
import { deskCore, deskCoreEnabled } from '../desk-core/client';
import { tenantRules } from '../clinic-rules';
import { scheduleProfessionalAgendas } from './reminders';
import { audit, managers, receptionRoles, scopeRow } from '../repository';
import { ensureQueues } from '../sandbox';
import { evolution, evolutionConfigured, fixedInstance } from './evolution';

// WhatsApp real por API não oficial (Evolution API). Caminho de uma mensagem:
//  1. o número é conectado pela tela Integrações (QR code) e fica ligado a uma unidade;
//  2. a Evolution chama POST /api/whatsapp/webhook?token=…; aqui só gravamos a mensagem
//     (conversa por contato, imagem e PDF como anexos, dedupe pelo id do WhatsApp);
//  3. o worker (whatsappTick) espera alguns segundos de silêncio, junta as mensagens seguidas
//     e chama a IA em nome de quem conectou o número: com AI_ENGINE=desk-core a mensagem vai para o
//     desk-core (agente de recepção) e a resposta volta pelo webhook; sem ele, roda o motor local;
//  4. toda mensagem de saída da conversa (resposta da IA ou da equipe) é enviada pela Evolution.

const instanceFor = (unitId: string) => 'integrar-' + unitId.slice(0, 8);
const webhookUrl = (token: string) =>
  `${(process.env.WHATSAPP_WEBHOOK_BASE || 'http://host.docker.internal:3005').replace(/\/$/, '')}/api/whatsapp/webhook?token=${token}`;
const phoneOf = (jid: string | null | undefined) => (jid ? jid.split('@')[0].split(':')[0] : null);

/* ------------------------------------------------------------------ Conexão (tela) */

async function connectionOf(tenantId: string, unitId: string) {
  const [row] = await query(
    'SELECT * FROM whatsapp_connections WHERE tenant_id=$1 AND unit_id=$2',
    [tenantId, unitId],
  );
  return row ?? null;
}

const publicView = (c: any, extra: Record<string, unknown> = {}) =>
  c
    ? {
        conectado: c.state === 'open',
        estado: c.state,
        instancia: c.instance,
        telefone: c.phone,
        nome: c.profile_name,
        ultimo_evento_em: c.last_event_at,
        ultimo_erro: c.last_error,
        ...extra,
      }
    : { conectado: false, estado: 'sem_conexao', ...extra };

/** Situação do número da unidade. Enquanto não conecta, devolve o QR code novo. */
export async function whatsappStatus(ctx: Context, unitId: string) {
  permit(ctx, managers);
  assertUnit(ctx, unitId);
  const configured = evolutionConfigured();
  const c = await connectionOf(ctx.tenantId, unitId);
  if (!c || !configured) return { configurado: configured, ...publicView(c) };
  // Leitura só do banco: o estado é mantido pelos eventos da Evolution e pelo worker (a cada 20 s).
  // A tela consulta isto a cada poucos segundos, então não pode chamar a Evolution aqui.
  const state = c.state;
  const fresh = c;
  // O QR vem do evento QRCODE_UPDATED guardado no banco. Nunca pedir à Evolution aqui: cada pedido
  // abre outra sessão do número e derruba a que está conectando ("conflict: replaced").
  const qr: string | null =
    state !== 'open' && fresh?.qr && Date.now() - new Date(fresh.qr_at).getTime() < 60000
      ? fresh.qr
      : null;
  const [stats] = await query(
    `SELECT count(*) FILTER (WHERE m.direction='INBOUND')::int AS recebidas,
       count(*) FILTER (WHERE m.direction='OUTBOUND' AND m.delivery_status='sent')::int AS enviadas,
       count(*) FILTER (WHERE m.direction='OUTBOUND' AND m.delivery_status='failed')::int AS falhas,
       count(DISTINCT m.conversation_id)::int AS conversas
     FROM messages m JOIN conversations c ON c.id=m.conversation_id AND c.tenant_id=m.tenant_id
     WHERE m.tenant_id=$1 AND c.unit_id=$2 AND c.channel='WHATSAPP' AND m.created_at>now()-interval '24 hours'`,
    [ctx.tenantId, unitId],
  );
  return { configurado: true, ...publicView(fresh, { qr, ultimas_24h: stats }) };
}

async function refreshState(id: string, instance: string, state: string) {
  let phone: string | null = null,
    name: string | null = null;
  // Número e nome só são buscados uma vez, quando conecta (eventos de conexão chegam em rajada).
  const [known] = await query('SELECT state,phone FROM whatsapp_connections WHERE id=$1', [id]);
  if (known?.state === state && (state !== 'open' || known.phone)) return;
  if (state === 'open') {
    const info = await evolution.fetch(instance).catch(() => null);
    phone = phoneOf(info?.ownerJid ?? info?.owner) ?? null;
    name = info?.profileName ?? null;
  }
  await query(
    'UPDATE whatsapp_connections SET state=$2,phone=COALESCE($3,phone),profile_name=COALESCE($4,profile_name),updated_at=now() WHERE id=$1',
    [id, ['open', 'connecting', 'close'].includes(state) ? state : 'close', phone, name],
  );
  // Conectou: o QR não serve mais.
  if (state === 'open')
    await query('UPDATE whatsapp_connections SET qr=NULL,qr_at=NULL WHERE id=$1', [id]);
}

/** Cria (ou reaproveita) a instância da unidade e devolve o QR code para parear. */
export async function whatsappConnect(ctx: Context, input: unknown) {
  permit(ctx, managers);
  const { unit_id } = z.object({ unit_id: z.uuid() }).strict().parse(input);
  assertUnit(ctx, unit_id);
  const c = await connectionOf(ctx.tenantId, unit_id);
  // Servidor compartilhado: a instância é a que o operador criou para esta empresa (uma só).
  const fixed = fixedInstance();
  const instance = fixed ?? c?.instance ?? instanceFor(unit_id);
  if (fixed) {
    const [other] = await query<{ unit_id: string }>(
      'SELECT unit_id FROM whatsapp_connections WHERE instance=$1 AND unit_id<>$2',
      [fixed, unit_id],
    );
    if (other)
      throw new ApiError(
        409,
        'O número de WhatsApp desta empresa já está ligado a outra unidade. Remova a conexão de lá antes.',
      );
  }
  const token = c?.webhook_token ?? randomBytes(24).toString('hex');
  // A conexão é gravada antes de criar a instância: os primeiros eventos da Evolution já chegam
  // com o token e precisam achar a linha (antes disso o webhook respondia 401).
  await transaction(async (tx) => {
    await ensureQueues(tx, ctx.tenantId, unit_id);
    await tx.query(
      `INSERT INTO whatsapp_connections(tenant_id,unit_id,instance,webhook_token,requested_by,state)
       VALUES($1,$2,$3,$4,$5,'connecting')
       ON CONFLICT(tenant_id,unit_id) DO UPDATE SET instance=EXCLUDED.instance,requested_by=EXCLUDED.requested_by,last_error=NULL,updated_at=now()`,
      [ctx.tenantId, unit_id, instance, token, ctx.userId],
    );
    await audit(tx, ctx, 'whatsapp.connect_requested', 'whatsapp_connections', null, unit_id, {
      instance,
    });
  });
  const existing = await evolution.fetch(instance).catch(() => null);
  if (!existing && fixed)
    // A chave da empresa não cria instância: só o operador do servidor cria.
    throw new ApiError(
      409,
      `A instância "${fixed}" não foi encontrada no servidor de WhatsApp com a chave configurada. Confira EVOLUTION_INSTANCE e EVOLUTION_API_KEY com quem opera o servidor.`,
    );
  if (!existing) await evolution.createInstance(instance, webhookUrl(token));
  else await evolution.setWebhook(instance, webhookUrl(token));
  // Pedido explícito de conexão: só aqui a clínica pede o QR à Evolution (e só se não está conectado).
  const state = await evolution
    .state(instance)
    .then((r) => r.instance.state)
    .catch(() => 'close');
  if (state !== 'open') {
    const qr = (await evolution.connect(instance).catch(() => null))?.base64 ?? null;
    if (qr)
      await query(
        'UPDATE whatsapp_connections SET qr=$2,qr_at=now() WHERE tenant_id=$1 AND instance=$3',
        [ctx.tenantId, qr, instance],
      );
  }
  return whatsappStatus(ctx, unit_id);
}

/** Desconecta o número (logout no WhatsApp). As conversas ficam. */
export async function whatsappDisconnect(ctx: Context, input: unknown) {
  permit(ctx, managers);
  const { unit_id } = z.object({ unit_id: z.uuid() }).strict().parse(input);
  assertUnit(ctx, unit_id);
  const c = await connectionOf(ctx.tenantId, unit_id);
  if (!c) throw new ApiError(404, 'Nenhum número conectado nesta unidade.');
  await evolution.logout(c.instance).catch(() => null);
  await transaction(async (tx) => {
    await tx.query("UPDATE whatsapp_connections SET state='close',updated_at=now() WHERE id=$1", [
      c.id,
    ]);
    await audit(tx, ctx, 'whatsapp.disconnected', 'whatsapp_connections', null, unit_id, {
      instance: c.instance,
    });
  });
  return whatsappStatus(ctx, unit_id);
}

/* ------------------------------------------------------------------ Webhook (entrada) */

function sameToken(a: string, b: string) {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

type Extracted = {
  text: string;
  media?: { kind: 'image' | 'document'; mime?: string; name?: string; base64?: string };
};

/** Texto e mídia de uma mensagem do Baileys. Áudio, vídeo e figurinha viram um aviso em texto. */
export function extractMessage(m: any): Extracted | null {
  if (!m) return null;
  const inner =
    m.ephemeralMessage?.message ?? m.viewOnceMessage?.message ?? m.viewOnceMessageV2?.message ?? m;
  if (inner.conversation) return { text: inner.conversation };
  if (inner.extendedTextMessage?.text) return { text: inner.extendedTextMessage.text };
  if (inner.imageMessage)
    return {
      text: inner.imageMessage.caption || '',
      media: { kind: 'image', mime: inner.imageMessage.mimetype, base64: m.base64 },
    };
  if (inner.documentMessage || inner.documentWithCaptionMessage) {
    const d = inner.documentMessage ?? inner.documentWithCaptionMessage.message.documentMessage;
    return {
      text: d.caption || '',
      media: { kind: 'document', mime: d.mimetype, name: d.fileName, base64: m.base64 },
    };
  }
  if (inner.buttonsResponseMessage)
    return { text: inner.buttonsResponseMessage.selectedDisplayText || '' };
  if (inner.listResponseMessage) return { text: inner.listResponseMessage.title || '' };
  if (inner.audioMessage)
    return {
      text: '[O cliente enviou um áudio. A clínica ainda não ouve áudios: peça para escrever.]',
    };
  if (inner.videoMessage)
    return {
      text:
        '[O cliente enviou um vídeo, que não é analisado.]' +
        (inner.videoMessage.caption ? ' ' + inner.videoMessage.caption : ''),
    };
  if (inner.stickerMessage) return { text: '[figurinha]' };
  if (inner.locationMessage) return { text: '[O cliente enviou uma localização.]' };
  if (inner.contactMessage)
    return {
      text: '[O cliente enviou um contato: ' + (inner.contactMessage.displayName || '') + ']',
    };
  if (inner.reactionMessage || inner.protocolMessage || inner.senderKeyDistributionMessage)
    return null;
  return { text: '[Mensagem de um tipo que a clínica ainda não lê.]' };
}

/** Confere o arquivo como o upload da Sandbox: PDF, PNG, JPEG ou WEBP, tamanho e páginas. */
async function sniff(content: Buffer, maxPages: number) {
  if (content.subarray(0, 5).toString() === '%PDF-') {
    try {
      const pdf = await PDFDocument.load(content);
      if (pdf.getPageCount() > maxPages) return { error: `PDF com mais de ${maxPages} páginas.` };
      return { mime: 'application/pdf', pages: pdf.getPageCount() };
    } catch {
      return { error: 'PDF inválido ou protegido por senha.' };
    }
  }
  if (content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return { mime: 'image/png' };
  if (content[0] === 255 && content[1] === 216 && content[2] === 255) return { mime: 'image/jpeg' };
  if (content.subarray(0, 4).toString() === 'RIFF' && content.subarray(8, 12).toString() === 'WEBP')
    return { mime: 'image/webp' };
  return { error: 'Formato não suportado (use PDF, PNG, JPEG ou WEBP).' };
}

export async function whatsappWebhook(token: string | null, body: any) {
  if (!token) throw new ApiError(401, 'Token ausente.');
  const [conn] = await query('SELECT * FROM whatsapp_connections WHERE instance=$1', [
    String(body?.instance ?? ''),
  ]);
  if (!conn || !sameToken(token, conn.webhook_token)) throw new ApiError(401, 'Token inválido.');
  await query('UPDATE whatsapp_connections SET last_event_at=now() WHERE id=$1', [conn.id]);
  const event = String(body?.event ?? '')
    .toLowerCase()
    .replace('_', '.');
  if (event === 'connection.update') {
    await refreshState(conn.id, conn.instance, body?.data?.state ?? 'close');
    return { ok: true };
  }
  if (event === 'qrcode.updated') {
    const qr = body?.data?.qrcode?.base64 ?? body?.data?.base64 ?? null;
    if (qr)
      await query('UPDATE whatsapp_connections SET qr=$2,qr_at=now() WHERE id=$1', [conn.id, qr]);
    return { ok: true };
  }
  if (event === 'messages.update') {
    for (const d of Array.isArray(body?.data) ? body.data : [body?.data])
      if (d) await applyReceipt(conn.tenant_id, d);
    return { ok: true };
  }
  if (event !== 'messages.upsert') return { ok: true, ignorado: event };
  const items = Array.isArray(body?.data) ? body.data : [body?.data];
  let gravadas = 0;
  for (const d of items) if (d && (await ingest(conn, d))) gravadas++;
  return { ok: true, gravadas };
}

// Recibo de uma mensagem enviada pela clínica. O status só avança (enviada → entregue → lida);
// recibo atrasado ou repetido não volta atrás.
const receiptStatus: Record<string, [string, number]> = {
  SERVER_ACK: ['sent', 1],
  DELIVERY_ACK: ['delivered', 2],
  READ: ['read', 3],
  PLAYED: ['read', 3],
  ERROR: ['failed', 2],
  '0': ['failed', 2],
  '2': ['sent', 1],
  '3': ['delivered', 2],
  '4': ['read', 3],
  '5': ['read', 3],
};
async function applyReceipt(tenantId: string, d: any) {
  const externalId = String(d.keyId ?? d.key?.id ?? '');
  const to = receiptStatus[String(d.status ?? d.update?.status ?? '').toUpperCase()];
  if (!externalId || !to) return;
  await query(
    `UPDATE messages SET delivery_status=$3 WHERE tenant_id=$1 AND external_id=$2 AND direction='OUTBOUND'
       AND (CASE delivery_status WHEN 'read' THEN 3 WHEN 'delivered' THEN 2 WHEN 'failed' THEN 2 ELSE 1 END) < $4`,
    [tenantId, externalId, to[0], to[1]],
  );
}

async function ingest(conn: any, d: any) {
  const key = d.key ?? {};
  const jid: string = key.remoteJid ?? '';
  if (
    key.fromMe ||
    !jid ||
    jid.endsWith('@g.us') ||
    jid === 'status@broadcast' ||
    jid.endsWith('@newsletter') ||
    jid.endsWith('@broadcast')
  )
    return false;
  const ex = extractMessage({ ...(d.message ?? {}), base64: d.message?.base64 ?? d.base64 });
  if (!ex) return false;
  const externalId = String(key.id ?? '');
  if (!externalId) return false;
  // Mensagem antiga (histórico sincronizado ao conectar, ou evento reenviado depois de uma queda):
  // não entra como mensagem nova, para a IA não responder conversa velha.
  const sentAt = Number(d.messageTimestamp);
  if (sentAt && Date.now() / 1000 - sentAt > 180) return false;
  // Telefone para exibir: o jid novo (@lid) não é o número; a Evolution manda o número em senderPn/remoteJidAlt.
  const phone = phoneOf(
    key.senderPn ?? key.remoteJidAlt ?? (jid.endsWith('@s.whatsapp.net') ? jid : null),
  );
  const name =
    String(d.pushName || '')
      .trim()
      .slice(0, 120) || (phone ? '+' + phone : 'Contato do WhatsApp');
  const rules = await tenantRules(conn.tenant_id);

  // Mídia antes da transação (download pode demorar).
  let file: { content: Buffer; mime: string; pages?: number; name: string } | null = null;
  let mediaNote = '';
  if (ex.media) {
    let b64 = ex.media.base64;
    if (!b64)
      b64 = (await evolution.mediaBase64(conn.instance, externalId).catch(() => null))?.base64;
    if (!b64) mediaNote = '[Não foi possível baixar o arquivo enviado.]';
    else {
      const content = Buffer.from(b64, 'base64');
      if (content.length > megabytes(rules.upload_max_mb))
        mediaNote = `[Arquivo acima de ${rules.upload_max_mb} MB não foi analisado.]`;
      else {
        const s = await sniff(content, rules.upload_max_pages);
        if ('error' in s) mediaNote = `[${s.error}]`;
        else
          file = {
            content,
            mime: s.mime!,
            pages: s.pages,
            name: (
              ex.media.name ||
              (ex.media.kind === 'image' ? 'imagem-whatsapp' : 'documento-whatsapp')
            ).slice(0, 180),
          };
      }
    }
  }
  const text =
    [ex.text, mediaNote].filter(Boolean).join(' ').trim() ||
    (file ? 'Analise o arquivo enviado.' : '');
  if (!text && !file) return false;

  return transaction(async (c) => {
    // Dedupe: a Evolution pode reenviar o mesmo evento.
    if (
      (
        await c.query('SELECT 1 FROM messages WHERE tenant_id=$1 AND external_id=$2', [
          conn.tenant_id,
          externalId,
        ])
      ).rowCount
    )
      return false;
    const conv = await conversationFor(c, conn, jid, name, phone);
    const {
      rows: [msg],
    } = await c.query(
      "INSERT INTO messages(tenant_id,conversation_id,direction,content,external_id) VALUES($1,$2,'INBOUND',$3,$4) ON CONFLICT DO NOTHING RETURNING id",
      [conn.tenant_id, conv.id, text, externalId],
    );
    if (!msg) return false;
    if (file) {
      const {
        rows: [att],
      } = await c.query(
        'INSERT INTO sandbox_attachments(tenant_id,unit_id,conversation_id,name,mime,content,sha256,created_by,page_count) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
        [
          conn.tenant_id,
          conn.unit_id,
          conv.id,
          file.name,
          file.mime,
          file.content,
          createHash('sha256').update(file.content).digest('hex'),
          conn.requested_by,
          file.pages ?? null,
        ],
      );
      // Ler laudo ou imagem leva dezenas de segundos: avisa na hora que o documento chegou.
      if (conv.ai_mode === 'AI')
        await c.query(
          `INSERT INTO messages(tenant_id,conversation_id,direction,content,agent_name)
           SELECT $1,$2,'OUTBOUND','Recebi o documento. Só um instante enquanto leio e organizo o atendimento.','Assistente'
           WHERE NOT EXISTS (SELECT 1 FROM messages WHERE tenant_id=$1 AND conversation_id=$2 AND direction='OUTBOUND'
             AND content LIKE 'Recebi o documento.%' AND created_at>now()-interval '3 minutes')`,
          [conn.tenant_id, conv.id],
        );
      await c.query(
        'INSERT INTO message_attachments(tenant_id,message_id,attachment_id) VALUES($1,$2,$3)',
        [conn.tenant_id, msg.id, att.id],
      );
    }
    return true;
  });
}

/** Conversa aberta do contato na unidade; encerrada ou inexistente vira uma nova, com a IA. */
async function conversationFor(
  c: PoolClient,
  conn: any,
  jid: string,
  name: string,
  phone: string | null,
) {
  const {
    rows: [open],
  } = await c.query(
    "SELECT * FROM conversations WHERE tenant_id=$1 AND unit_id=$2 AND whatsapp_jid=$3 AND deleted_at IS NULL AND status<>'DONE' ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
    [conn.tenant_id, conn.unit_id, jid],
  );
  if (open) return open;
  const {
    rows: [conv],
  } = await c.query(
    "INSERT INTO conversations(tenant_id,unit_id,guardian,channel,sandbox,ai_mode,consent_at,whatsapp_jid,contact_phone) VALUES($1,$2,$3,'WHATSAPP',false,'AI',now(),$4,$5) RETURNING *",
    [conn.tenant_id, conn.unit_id, name, jid, phone],
  );
  await c.query(
    "INSERT INTO audit_events(tenant_id,unit_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,'whatsapp.conversation_opened','conversations',$4,$5)",
    [conn.tenant_id, conn.unit_id, conn.requested_by, conv.id, JSON.stringify({ phone })],
  );
  return conv;
}

/* ------------------------------------------------------------------ Worker */

/** Uma volta do worker: enfileira a IA para quem já parou de escrever e envia o que saiu. */
let lastStateSync = 0;
export async function whatsappTick() {
  if (!evolutionConfigured()) return;
  // A cada 20 s confere o estado real de cada número (um evento de conexão pode ter se perdido).
  if (Date.now() - lastStateSync > 20000) {
    lastStateSync = Date.now();
    for (const c of await query('SELECT id,instance,state FROM whatsapp_connections')) {
      const state = await evolution
        .state(c.instance)
        .then((r) => r.instance.state)
        .catch(() => null);
      if (state && state !== c.state) await refreshState(c.id, c.instance, state);
    }
  }
  const remoteAI = deskCoreEnabled();
  const coreTenantId = remoteAI
    ? await deskCoreTenantId().catch((e) => {
        if (e instanceof ApiError && e.status === 503) return null;
        throw e;
      })
    : null;
  if (coreTenantId)
    // Execução que não chegou ao Desk Core ou que ele não devolveu: vira falha, para ser tentada de novo.
    await query(
      "UPDATE agent_runs SET status='FAILED',finished_at=now(),error_code=CASE WHEN status='QUEUED' THEN 'DESK_CORE_UNAVAILABLE' ELSE 'DESK_CORE_TIMEOUT' END,error_message='O Desk Core não respondeu a tempo.' WHERE tenant_id=$1 AND provider='desk-core' AND ((status='QUEUED' AND created_at<now()-interval '2 minutes') OR (status='RUNNING' AND started_at<now()-interval '5 minutes')) AND conversation_id IN (SELECT id FROM conversations WHERE channel='WHATSAPP')",
      [coreTenantId],
    );
  if (!remoteAI || coreTenantId) await enqueueDue(coreTenantId);
  await closeIdle();
  await deliverOutbox();
  await scheduleProfessionalAgendas().catch((e) =>
    console.error('Agenda de véspera:', e instanceof Error ? e.message : 'erro'),
  );
  await deliverNotifications();
  if (coreTenantId) await reportDeliveryToDeskCore(coreTenantId);
}

/**
 * Conta ao Desk Core o que aconteceu com cada resposta da IA (enviada, entregue, lida, falhou). O canal
 * é da clínica, então só ela sabe; o Desk Core usa isso nas métricas e nos alertas de entrega.
 */
async function reportDeliveryToDeskCore(tenantId: string) {
  const rows = await query(
    `SELECT m.id,m.delivery_status,m.external_id,m.delivery_error,r.desk_core_message_id
     FROM messages m JOIN agent_runs r ON r.id=m.agent_run_id AND r.tenant_id=m.tenant_id
     WHERE m.tenant_id=$1 AND m.direction='OUTBOUND' AND m.agent_run_id IS NOT NULL
       AND m.delivery_status IN('sent','delivered','read','failed')
       AND m.desk_core_reported IS DISTINCT FROM m.delivery_status
       AND r.provider='desk-core' AND r.desk_core_message_id IS NOT NULL
       AND m.created_at > now() - interval '2 days'
     ORDER BY m.created_at LIMIT 20`,
    [tenantId],
  );
  for (const r of rows) {
    try {
      await deskCore(tenantId, 'informar_status_entrega', {
        mensagem_id: r.desk_core_message_id,
        status: r.delivery_status,
        ...(r.external_id ? { id_externo: r.external_id } : {}),
        ...(r.delivery_status === 'failed'
          ? {
              motivo: /desconectado|not connected|connection closed/i.test(r.delivery_error || '')
                ? 'canal_indisponivel'
                : 'outro',
              erro_mensagem: String(r.delivery_error || 'Falha no envio.').slice(0, 500),
            }
          : {}),
      });
    } catch (e) {
      // Desk Core fora do ar: tenta na próxima volta. Outro erro (mensagem que o Desk Core não conhece) não se repete.
      if (e instanceof ApiError && e.status === 503) return;
      console.error('[desk-core] informar_status_entrega', (e as Error).message);
    }
    await query('UPDATE messages SET desk_core_reported=$2 WHERE id=$1', [r.id, r.delivery_status]);
  }
}

/**
 * Encerra conversas com a IA que ficaram sem mensagem do cliente pelo tempo configurado em
 * Configurações → Horários e regras (whatsapp_close_minutes; 0 desliga). Só encerra quando a última
 * palavra foi da clínica: cliente esperando resposta nunca é encerrado. Conversa com a equipe fica
 * para a equipe encerrar. Uma mensagem nova depois disso abre outra conversa.
 */
async function closeIdle() {
  const idle = await query(
    `SELECT c.id,c.tenant_id,c.unit_id,w.requested_by,last.created_at AS last_at
     FROM conversations c
     JOIN whatsapp_connections w ON w.tenant_id=c.tenant_id AND w.unit_id=c.unit_id
     JOIN LATERAL (SELECT direction,created_at FROM messages WHERE tenant_id=c.tenant_id AND conversation_id=c.id AND direction<>'SYSTEM'
                   ORDER BY created_at DESC,id DESC LIMIT 1) last ON true
     WHERE c.channel='WHATSAPP' AND c.ai_mode='AI' AND c.deleted_at IS NULL AND c.status<>'DONE'
       AND last.direction='OUTBOUND' AND last.created_at < now() - interval '1 minute'
       AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.tenant_id=c.tenant_id AND r.conversation_id=c.id AND r.status IN('QUEUED','RUNNING'))
     LIMIT 50`,
  );
  const minutesOf = new Map<string, number>();
  for (const c of idle) {
    if (!minutesOf.has(c.tenant_id))
      minutesOf.set(c.tenant_id, (await tenantRules(c.tenant_id)).whatsapp_close_minutes ?? 5);
    const minutes = minutesOf.get(c.tenant_id)!;
    if (!minutes || Date.now() - new Date(c.last_at).getTime() < minutes * 60000) continue;
    let closed = false;
    await transaction(async (tx) => {
      const { rowCount } = await tx.query(
        "UPDATE conversations SET status='DONE',stage='COMPLETED',automation_epoch=automation_epoch+1,version=version+1 WHERE tenant_id=$1 AND id=$2 AND status<>'DONE' AND ai_mode='AI'",
        [c.tenant_id, c.id],
      );
      if (!rowCount) return;
      closed = true;
      await tx.query(
        "INSERT INTO messages(tenant_id,conversation_id,direction,content) VALUES($1,$2,'SYSTEM',$3)",
        [
          c.tenant_id,
          c.id,
          `Conversa encerrada automaticamente após ${minutes} min sem mensagem do cliente.`,
        ],
      );
      await tx.query(
        "INSERT INTO audit_events(tenant_id,unit_id,actor_id,action,entity_type,entity_id,details) VALUES($1,$2,$3,'whatsapp.conversation_closed_idle','conversations',$4,$5)",
        [c.tenant_id, c.unit_id, c.requested_by, c.id, JSON.stringify({ minutes })],
      );
    });
    // O Desk Core encerra a conversa dele também; uma mensagem nova abre outra dos dois lados.
    if (closed) await deskCoreClose(c.tenant_id, c.id, 'Sem mensagem do cliente', 'OTHER');
  }
}

async function enqueueDue(coreTenantId: string | null) {
  const config = aiConfiguration();
  if (!config.configured) return;
  const debounce = Math.max(0, Number(process.env.WHATSAPP_DEBOUNCE_SECONDS ?? 1.5));
  // Conversas com a IA cuja última mensagem do cliente ainda não foi respondida nem está em análise.
  const due = await query(
    `SELECT c.id,c.tenant_id,c.unit_id,c.automation_epoch,w.requested_by,last.id AS input_id
     FROM conversations c
     JOIN whatsapp_connections w ON w.tenant_id=c.tenant_id AND w.unit_id=c.unit_id
     JOIN LATERAL (SELECT id,created_at FROM messages WHERE tenant_id=c.tenant_id AND conversation_id=c.id AND direction='INBOUND'
                   ORDER BY created_at DESC,id DESC LIMIT 1) last ON true
     WHERE c.channel='WHATSAPP' AND c.ai_mode='AI' AND c.deleted_at IS NULL AND c.status<>'DONE'
       AND ($2::uuid IS NULL OR c.tenant_id=$2)
       AND last.created_at < now() - make_interval(secs => $1)
       AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.tenant_id=c.tenant_id AND r.conversation_id=c.id AND r.status IN('QUEUED','RUNNING'))
       -- Já respondida (ou cancelada porque a equipe assumiu)? Não repete. Falhou? Tenta de novo, até 3 vezes.
       AND NOT EXISTS (SELECT 1 FROM agent_runs r JOIN messages im ON im.id=r.input_message_id
                       WHERE r.tenant_id=c.tenant_id AND r.conversation_id=c.id AND im.created_at>=last.created_at
                         AND r.status<>'FAILED')
       AND (SELECT count(*) FROM agent_runs r JOIN messages im ON im.id=r.input_message_id
            WHERE r.tenant_id=c.tenant_id AND r.conversation_id=c.id AND im.created_at>=last.created_at
              AND r.status='FAILED') < 3
     LIMIT 10`,
    [debounce, coreTenantId],
  );
  for (const conv of due) {
    try {
      let runId: string | null = null;
      await transaction(async (c) => {
        const { rows: profiles } = await c.query(
          'SELECT id,name,specialty,instructions,knowledge,version,confidence_threshold,use_scenarios FROM agents WHERE tenant_id=$1 AND enabled=true ORDER BY name',
          [conv.tenant_id],
        );
        const selected = profiles.find((p) => p.specialty === 'triagem') || profiles[0];
        if (!selected) return;
        const {
          rows: [run],
        } = await c.query(
          'INSERT INTO agent_runs(tenant_id,unit_id,conversation_id,input_message_id,requested_by,provider,model,agent_snapshot,automation_epoch) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
          [
            conv.tenant_id,
            conv.unit_id,
            conv.id,
            conv.input_id,
            conv.requested_by,
            config.provider,
            config.model,
            JSON.stringify({ selected, profiles }),
            conv.automation_epoch,
          ],
        );
        runId = run.id;
      });
      // Motor desk-core: a execução acontece lá; a resposta volta pelo webhook e sai pela caixa de saída.
      if (runId && deskCoreEnabled())
        await dispatchToDeskCore(
          conv as { id: string; tenant_id: string; requested_by: string },
          runId,
        );
    } catch (e) {
      // Índice one_active_agent_run: outra volta do worker já enfileirou.
      if (!/one_active_agent_run|duplicate/i.test((e as Error).message))
        console.error('WhatsApp: não enfileirou', (e as Error).message);
    }
  }
}

/**
 * Entrega ao Desk Core o que o cliente escreveu desde a última vez que o Desk Core recebeu algo desta
 * conversa (mensagens seguidas vão juntas, com os anexos). Se não há nada novo, a execução anterior
 * falhou dentro do Desk Core: pede para ele responder de novo, sem reenviar o texto.
 */
async function dispatchToDeskCore(
  conv: { id: string; tenant_id: string; requested_by: string },
  runId: string,
) {
  const [row] = await query(
    'SELECT id,unit_id,patient_id,guardian,sandbox,include_clinical_context FROM conversations WHERE tenant_id=$1 AND id=$2',
    [conv.tenant_id, conv.id],
  );
  if (!row) return;
  const [last] = await query(
    `SELECT max(im.created_at) AS at FROM agent_runs r JOIN messages im ON im.id=r.input_message_id
     WHERE r.tenant_id=$1 AND r.conversation_id=$2 AND r.provider='desk-core' AND r.id<>$3
       AND (r.status<>'FAILED' OR r.error_code NOT IN('DESK_CORE_UNAVAILABLE','DESK_CORE_NO_RUN'))`,
    [conv.tenant_id, conv.id, runId],
  );
  const pending = await query(
    "SELECT id,content FROM messages WHERE tenant_id=$1 AND conversation_id=$2 AND direction='INBOUND' AND ($3::timestamptz IS NULL OR created_at>$3) ORDER BY created_at,id",
    [conv.tenant_id, conv.id, last?.at ?? null],
  );
  if (!pending.length) return retryInDeskCore(conv.tenant_id, conv.id, runId);
  const attachmentIds = (
    await query(
      'SELECT attachment_id FROM message_attachments WHERE tenant_id=$1 AND message_id=ANY($2::uuid[])',
      [conv.tenant_id, pending.map((p) => p.id)],
    )
  ).map((r) => r.attachment_id as string);
  await sendToDeskCore(
    { tenantId: conv.tenant_id, userId: conv.requested_by } as Context,
    row as Parameters<typeof sendToDeskCore>[1],
    runId,
    pending
      .map((p) => String(p.content || '').trim())
      .filter(Boolean)
      .join('\n'),
    attachmentIds,
    RECEPTION_AGENT,
  );
}

/** Avisos a números fora da conversa (o WhatsApp do profissional, quando a IA agenda). */
async function deliverNotifications() {
  // Aviso preso por mais de 10 minutos da hora de envio (número desconectado) não sai atrasado.
  // Lembrete de véspera tem uma janela maior: vale até 3 horas depois da hora marcada.
  await query(
    `UPDATE whatsapp_notifications SET status='failed',error='Número desconectado na hora do envio.'
     WHERE status='pending' AND coalesce(send_after,created_at) <
       now() - CASE WHEN send_after IS NULL THEN interval '10 minutes' ELSE interval '3 hours' END`,
  );
  const rows = await query(
    `UPDATE whatsapp_notifications n SET status='sending'
     FROM whatsapp_connections w
     WHERE n.id IN (SELECT n2.id FROM whatsapp_notifications n2
         JOIN whatsapp_connections w2 ON w2.tenant_id=n2.tenant_id AND w2.unit_id=n2.unit_id AND w2.state='open'
         WHERE n2.status='pending' AND (n2.send_after IS NULL OR n2.send_after<=now())
         ORDER BY coalesce(n2.send_after,n2.created_at) LIMIT 10 FOR UPDATE OF n2 SKIP LOCKED)
       AND w.tenant_id=n.tenant_id AND w.unit_id=n.unit_id
     RETURNING n.id,n.to_phone,n.content,n.kind,n.appointment_id,n.reminder_for,w.instance`,
  );
  for (const r of rows) {
    // Lembrete: só sai se a consulta continua marcada para o mesmo horário.
    if (r.kind === 'REMINDER') {
      const [a] = await query(
        "SELECT 1 FROM appointments WHERE id=$1 AND status='SCHEDULED' AND starts_at=$2",
        [r.appointment_id, r.reminder_for],
      );
      if (!a) {
        await query(
          "UPDATE whatsapp_notifications SET status='cancelled',error='Consulta remarcada ou cancelada antes do lembrete.' WHERE id=$1",
          [r.id],
        );
        continue;
      }
    }
    try {
      await evolution.sendText(r.instance, r.to_phone, r.content);
      await query(
        "UPDATE whatsapp_notifications SET status='sent',sent_at=now(),error=NULL WHERE id=$1",
        [r.id],
      );
    } catch (e) {
      await query("UPDATE whatsapp_notifications SET status='failed',error=$2 WHERE id=$1", [
        r.id,
        (e as Error).message.slice(0, 500),
      ]);
    }
  }
}

async function deliverOutbox() {
  // Resposta que ficou mais de 10 minutos sem sair (número desconectado) não é enviada atrasada.
  await query(
    `UPDATE messages m SET delivery_status='failed',delivery_error='Número desconectado na hora do envio.'
     FROM conversations c WHERE c.id=m.conversation_id AND c.tenant_id=m.tenant_id AND c.channel='WHATSAPP'
       AND m.direction='OUTBOUND' AND m.delivery_status IS NULL AND m.created_at < now() - interval '10 minutes'`,
  );
  // Só envia com o número conectado; desconectado, a mensagem espera (até 10 minutos).
  const rows = await query(
    `UPDATE messages m SET delivery_status='sending'
     FROM conversations c, whatsapp_connections w
     WHERE m.id IN (
       SELECT m2.id FROM messages m2 JOIN conversations c2 ON c2.id=m2.conversation_id AND c2.tenant_id=m2.tenant_id
       JOIN whatsapp_connections w2 ON w2.tenant_id=c2.tenant_id AND w2.unit_id=c2.unit_id AND w2.state='open'
       WHERE m2.direction='OUTBOUND' AND m2.delivery_status IS NULL AND c2.channel='WHATSAPP'
       ORDER BY m2.created_at LIMIT 10 FOR UPDATE OF m2 SKIP LOCKED)
       AND c.id=m.conversation_id AND c.tenant_id=m.tenant_id AND w.tenant_id=c.tenant_id AND w.unit_id=c.unit_id
     RETURNING m.id,m.content,c.whatsapp_jid,w.instance`,
  );
  for (const r of rows) {
    try {
      const sent = await evolution.sendText(r.instance, r.whatsapp_jid, r.content);
      await query(
        "UPDATE messages SET delivery_status='sent',external_id=COALESCE($2,external_id),delivery_error=NULL WHERE id=$1",
        [r.id, sent?.key?.id ?? null],
      );
    } catch (e) {
      const msg = (e as Error).message.slice(0, 500);
      // Conexão caiu no meio do envio: a mensagem volta para a fila e sai quando o número reconectar
      // (até 10 minutos). Outros erros são definitivos.
      if (/connection closed|not connected|does not exist|não respondeu|timed out/i.test(msg)) {
        await query('UPDATE messages SET delivery_status=NULL,delivery_error=$2 WHERE id=$1', [
          r.id,
          msg,
        ]);
        await query(
          "UPDATE whatsapp_connections SET state='connecting' WHERE instance=$1 AND state='open'",
          [r.instance],
        );
      } else
        await query("UPDATE messages SET delivery_status='failed',delivery_error=$2 WHERE id=$1", [
          r.id,
          msg,
        ]);
    }
  }
}

/* ------------------------------------------------------------------ Controle da IA na conversa */

/** Pausa a IA (a equipe responde pelo atendimento) ou devolve a conversa para ela. */
export async function whatsappAiControl(ctx: Context, id: string, input: unknown) {
  permit(ctx, receptionRoles);
  const d = z.object({ ativa: z.boolean() }).strict().parse(input);
  let changed = false;
  const result = await transaction(async (c) => {
    const conv = await scopeRow(c, ctx, 'conversations', z.uuid().parse(id), true);
    if (conv.channel !== 'WHATSAPP')
      throw new ApiError(422, 'Só conversas do WhatsApp têm IA automática.');
    if (conv.deleted_at || conv.status === 'DONE') throw new ApiError(422, 'Conversa encerrada.');
    if ((conv.ai_mode === 'AI') === d.ativa) return { ai_mode: conv.ai_mode };
    changed = true;
    await c.query(
      "UPDATE agent_runs SET status='CANCELLED',finished_at=now(),error_message='Controle da conversa alterado.' WHERE tenant_id=$1 AND conversation_id=$2 AND status IN('QUEUED','RUNNING')",
      [ctx.tenantId, id],
    );
    const {
      rows: [row],
    } = await c.query(
      'UPDATE conversations SET ai_mode=$3,status=$4,automation_epoch=automation_epoch+1,version=version+1 WHERE tenant_id=$1 AND id=$2 RETURNING id,ai_mode,version',
      [ctx.tenantId, id, d.ativa ? 'AI' : 'HUMAN', d.ativa ? 'WAITING' : 'HUMAN'],
    );
    await c.query(
      "INSERT INTO messages(tenant_id,conversation_id,direction,content,created_by) VALUES($1,$2,'SYSTEM',$3,$4)",
      [
        ctx.tenantId,
        id,
        d.ativa
          ? 'Atendimento devolvido à IA. Ela responde a próxima mensagem do cliente.'
          : 'Equipe assumiu o atendimento. IA pausada.',
        ctx.userId,
      ],
    );
    await audit(
      c,
      ctx,
      d.ativa ? 'whatsapp.ai_resumed' : 'whatsapp.ai_paused',
      'conversations',
      id,
      conv.unit_id,
    );
    return row;
  });
  // O Desk Core acompanha quem está com a conversa (sem derrubar a ação se ele estiver fora).
  if (changed)
    await (d.ativa
      ? deskCoreGiveBack(ctx.tenantId, id)
      : deskCoreTakeOver(ctx.tenantId, id, 'Equipe'));
  return result;
}
