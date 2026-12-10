import { query } from '@/lib/db';
import type { Context } from '@/lib/security';
import { deskCore, deskCoreQuiet, deskCoreRef, deskCoreEnabled } from './client';

/** Agente do Desk Core que faz o papel da recepção no WhatsApp real (criado pelo desk-core:sync). */
export const RECEPTION_AGENT = 'recepcao_whatsapp';

// Ponte entre as conversas da Integrar e o desk-core: abrir, enviar mensagem da família,
// registrar mensagem da equipe e mudanças de controle (assumir, devolver, transferir, encerrar).

type Conv = {
  id: string;
  unit_id: string;
  patient_id: string | null;
  guardian: string;
  sandbox: boolean;
  include_clinical_context: boolean;
};

export async function openInDeskCore(ctx: Context, conv: Conv, agentSpecialty?: string | null) {
  return deskCore(ctx.tenantId, 'abrir_conversa', {
    referencia_externa: deskCoreRef(conv.id),
    canal: conv.sandbox ? 'sandbox' : 'whatsapp',
    nome_contato: conv.guardian,
    contexto: {
      tenant_id: ctx.tenantId,
      unit_id: conv.unit_id,
      conversation_id: conv.id,
      patient_id: conv.patient_id,
      include_clinical: conv.include_clinical_context,
      requested_by: ctx.userId,
    },
    teste: conv.sandbox,
    ...(agentSpecialty !== undefined ? { agente: agentSpecialty } : {}),
  });
}

/**
 * Manda a mensagem da família ao Desk Core e amarra a execução dele à linha de agent_runs
 * (lease_id guarda o id da execução no Desk Core; o webhook execucao.concluida fecha a linha).
 */
export async function sendToDeskCore(
  ctx: Context,
  conv: Conv,
  runId: string,
  text: string,
  attachmentIds: string[],
  agentSpecialty?: string | null,
) {
  try {
    await openInDeskCore(ctx, conv, agentSpecialty);
    const files = attachmentIds.length
      ? await query(
          'SELECT id,name,mime,content FROM sandbox_attachments WHERE tenant_id=$1 AND conversation_id=$2 AND id=ANY($3::uuid[])',
          [ctx.tenantId, conv.id, attachmentIds],
        )
      : [];
    const r = await deskCore(ctx.tenantId, 'enviar_mensagem', {
      referencia_externa: deskCoreRef(conv.id),
      texto: text,
      id_requisicao: runId,
      aguardar_resposta: false,
      anexos: files.map((f) => ({
        nome: f.name,
        mime: f.mime,
        base64: f.content.toString('base64'),
        referencia: f.id,
      })),
    });
    if (!r.execucao_id) {
      await query(
        "UPDATE agent_runs SET status='FAILED',error_code='DESK_CORE_NO_RUN',error_message=$2,finished_at=now() WHERE id=$1 AND status='QUEUED'",
        [
          runId,
          r.situacao === 'COM_EQUIPE'
            ? 'A conversa está com a equipe no Desk Core. Devolva para a IA.'
            : 'O Desk Core não iniciou a análise (automação desligada ou sem agente).',
        ],
      );
      return null;
    }
    await query(
      "UPDATE agent_runs SET status='RUNNING',lease_id=$2,started_at=now(),attempts=1 WHERE id=$1 AND status='QUEUED'",
      [runId, r.execucao_id],
    );
    return r.execucao_id as string;
  } catch (e) {
    await query(
      "UPDATE agent_runs SET status='FAILED',error_code='DESK_CORE_UNAVAILABLE',error_message=$2,finished_at=now() WHERE id=$1 AND status IN('QUEUED','RUNNING')",
      [runId, (e as Error).message.slice(0, 500)],
    );
    return null;
  }
}

/**
 * Nova tentativa de uma mensagem que o Desk Core já recebeu (a execução anterior falhou lá dentro):
 * pede ao Desk Core para responder de novo a última mensagem, sem reenviar o texto.
 */
export async function retryInDeskCore(tenantId: string, conversationId: string, runId: string) {
  try {
    const r = await deskCore(tenantId, 'reprocessar', {
      referencia_externa: deskCoreRef(conversationId),
    });
    await query(
      "UPDATE agent_runs SET status='RUNNING',lease_id=$2,started_at=now(),attempts=1 WHERE id=$1 AND status='QUEUED'",
      [runId, r.execucao_id],
    );
    return r.execucao_id as string;
  } catch (e) {
    await query(
      "UPDATE agent_runs SET status='FAILED',error_code='DESK_CORE_NO_RUN',error_message=$2,finished_at=now() WHERE id=$1 AND status IN('QUEUED','RUNNING')",
      [runId, (e as Error).message.slice(0, 500)],
    );
    return null;
  }
}

/** Execuções no Desk Core que não voltaram (ele caiu): marca como falha para a tela não esperar para sempre. */
export async function sweepStaleDeskCoreRuns(tenantId: string) {
  if (!deskCoreEnabled()) return;
  await query(
    "UPDATE agent_runs SET status='FAILED',error_code='DESK_CORE_TIMEOUT',error_message='O Desk Core não respondeu a tempo. Repita a análise.',finished_at=now() WHERE tenant_id=$1 AND provider='desk-core' AND status='RUNNING' AND started_at<now()-interval '5 minutes'",
    [tenantId],
  );
}

export const deskCoreTeamMessage = (
  tenantId: string,
  conversationId: string,
  text: string,
  who: string,
) =>
  deskCoreQuiet(tenantId, 'registrar_mensagem_equipe', {
    referencia_externa: deskCoreRef(conversationId),
    texto: text,
    atendente: who,
  });
export const deskCoreFamilyMessage = (
  tenantId: string,
  conversationId: string,
  text: string,
  requestId: string,
) =>
  deskCoreQuiet(tenantId, 'enviar_mensagem', {
    referencia_externa: deskCoreRef(conversationId),
    texto: text,
    id_requisicao: requestId,
    aguardar_resposta: false,
  });
export const deskCoreTakeOver = (
  tenantId: string,
  conversationId: string,
  who: string,
  queueCode?: string | null,
) =>
  deskCoreQuiet(tenantId, 'assumir_conversa', {
    referencia_externa: deskCoreRef(conversationId),
    atendente: who,
    ...(queueCode ? { fila: queueCode } : {}),
  });
export const deskCoreGiveBack = (tenantId: string, conversationId: string) =>
  deskCoreQuiet(tenantId, 'devolver_para_ia', {
    referencia_externa: deskCoreRef(conversationId),
    responder_agora: false,
  });
export const deskCoreReset = (tenantId: string, conversationId: string) =>
  deskCoreQuiet(tenantId, 'reiniciar_contexto', {
    referencia_externa: deskCoreRef(conversationId),
  });
export const deskCoreTransfer = (
  tenantId: string,
  conversationId: string,
  queueCode: string,
  reason: string,
) =>
  deskCoreQuiet(tenantId, 'transferir_conversa', {
    referencia_externa: deskCoreRef(conversationId),
    fila: queueCode,
    motivo: reason,
  });
/** Encerramento pela equipe: por padrão a demanda foi resolvida; o motivo vai como texto curto. */
export const deskCoreClose = (
  tenantId: string,
  conversationId: string,
  reason?: string,
  outcome: 'RESOLVED' | 'ABANDONED' | 'REDIRECTED' | 'SPAM' | 'OTHER' = 'RESOLVED',
) =>
  deskCoreQuiet(tenantId, 'encerrar_conversa', {
    referencia_externa: deskCoreRef(conversationId),
    desfecho: outcome,
    ...(reason ? { motivo: reason.slice(0, 200) } : {}),
  });

/** Política de inatividade da clínica → configuração do Desk Core (chamado ao salvar e no desk-core:sync). */
export const deskCoreInactivity = (
  tenantId: string,
  s: {
    enabled: boolean;
    reminder_minutes: number;
    reminder_text: string;
    close_minutes: number;
  },
) =>
  deskCoreQuiet(tenantId, 'atualizar_configuracao', {
    inatividade: s.enabled
      ? {
          lembrete_minutos: s.reminder_minutes,
          texto_lembrete: s.reminder_text || null,
          encerrar_minutos: s.close_minutes,
          inclui_equipe: false,
        }
      : { lembrete_minutos: null, texto_lembrete: null, encerrar_minutos: null },
  });
