import { query } from '@/lib/db';
import { ApiError } from '@/lib/errors';
import { deskCore, deskCoreConfig } from './client';
import { scenarioToDeskCore } from './sync';

// Implantação no Desk Core pela tela da clínica: cenários (os da Integrar, levados ao Core) e a base
// de conhecimento (documentos e PDFs que a IA consulta). Tudo passa pelas ferramentas MCP do Core,
// então o que se vê aqui é o mesmo que o painel do Desk Core mostra.

const ORIGIN_PREFIX = 'integrar:';

function requireCore() {
  const cfg = deskCoreConfig();
  if (cfg.enabled && !cfg.url)
    throw new ApiError(
      503,
      'Confira DESK_CORE_URL. Informe a URL completa do endpoint MCP da clínica.',
    );
  if (!cfg.configured)
    throw new ApiError(
      503,
      'O Desk Core não está configurado (AI_ENGINE=desk-core e as variáveis DESK_CORE_* no .env).',
    );
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'documento';

/* ---------- Cenários ---------- */

/** Cenários da clínica e a situação de cada um no Desk Core. */
export async function scenariosDeployment(tenantId: string) {
  requireCore();
  const local = await query(
    "SELECT id,title,status,version,updated_at FROM ai_scenarios WHERE tenant_id=$1 AND status<>'ARCHIVED' ORDER BY updated_at DESC",
    [tenantId],
  );
  const remote: any[] = await deskCore(tenantId, 'listar_cenarios', {});
  const byRef = new Map(
    remote.filter((r) => r.referencia_externa).map((r) => [r.referencia_externa, r]),
  );
  return {
    cenarios: local.map((s) => {
      const r = byRef.get(s.id);
      return {
        id: s.id,
        titulo: s.title,
        status: s.status,
        no_core: !!r,
        status_no_core: r?.status ?? null,
        // O Core recebe o mesmo status; diferente = mudou aqui e ainda não foi implantado.
        atualizado: !!r && r.status === s.status && r.titulo === s.title,
      };
    }),
    // Cenários criados direto no painel do Desk Core (sem referência da clínica).
    so_no_core: remote.filter((r) => !r.referencia_externa).length,
  };
}

/** Leva todos os cenários da clínica (menos arquivados) para o Desk Core. */
export async function deployScenarios(tenantId: string) {
  requireCore();
  const rows = await query(
    "SELECT id,title,situation,guidance,example,avoid,tags,triggers,agent_specialties,test_message,expected_action,expected_destination,status FROM ai_scenarios WHERE tenant_id=$1 AND status<>'ARCHIVED'",
    [tenantId],
  );
  const erros: { titulo: string; erro: string }[] = [];
  for (const s of rows)
    await deskCore(tenantId, 'salvar_cenario', scenarioToDeskCore(s)).catch((e: Error) =>
      erros.push({ titulo: s.title, erro: e.message }),
    );
  return { implantados: rows.length - erros.length, erros };
}

/* ---------- Base de conhecimento ---------- */

export async function listKnowledge(tenantId: string) {
  requireCore();
  const r: any = await deskCore(tenantId, 'listar_conhecimento', {});
  return {
    documentos: (r.documentos || []).map((d: any) => ({
      origem: d.origem,
      titulo: d.titulo || d.origem,
      trechos: d.trechos,
      ingerido_em: d.ingerido_em,
      agentes: d.agentes || [],
      da_clinica: String(d.origem).startsWith(ORIGIN_PREFIX),
    })),
  };
}

/** Ingere um documento (texto ou PDF em base64). O mesmo título substitui o documento anterior. */
export async function ingestKnowledge(
  tenantId: string,
  input: {
    titulo: string;
    texto?: string;
    pdf_base64?: string;
    agentes?: string[];
  },
) {
  requireCore();
  const titulo = input.titulo?.trim();
  if (!titulo || titulo.length < 3) throw new ApiError(422, 'Dê um título ao documento.');
  if (!input.texto?.trim() && !input.pdf_base64)
    throw new ApiError(422, 'Cole o texto ou envie um PDF.');
  if (input.pdf_base64 && input.pdf_base64.length > 20_000_000)
    throw new ApiError(422, 'PDF grande demais (máximo de cerca de 15 MB).');
  const r: any = await deskCore(tenantId, 'ingerir_conhecimento', {
    origem: ORIGIN_PREFIX + slug(titulo),
    titulo,
    ...(input.pdf_base64 ? { pdf_base64: input.pdf_base64 } : { texto: input.texto }),
    ...(input.agentes?.length ? { agentes: input.agentes } : {}),
  });
  return r;
}

export async function removeKnowledge(tenantId: string, origem: string) {
  requireCore();
  if (!origem) throw new ApiError(422, 'Informe o documento.');
  return deskCore(tenantId, 'remover_conhecimento', { origem });
}

/** Pergunta de teste: responde só com o que está na base e mostra os trechos usados. */
export async function askKnowledge(tenantId: string, pergunta: string) {
  requireCore();
  if (!pergunta?.trim() || pergunta.trim().length < 3)
    throw new ApiError(422, 'Escreva a pergunta.');
  const r: any = await deskCore(tenantId, 'perguntar_conhecimento', { pergunta: pergunta.trim() });
  return {
    resposta: r.resposta ?? null,
    encontrou: r.encontrou !== false,
    aviso: r.aviso ?? null,
    trechos: (r.trechos || []).map((t: any) => ({
      titulo: [t.titulo, t.secao].filter(Boolean).join(' · ') || t.origem,
      origem: t.origem,
      similaridade: t.similaridade,
      usado: !!t.usado,
      texto: String(t.trecho || '').slice(0, 400),
    })),
  };
}
