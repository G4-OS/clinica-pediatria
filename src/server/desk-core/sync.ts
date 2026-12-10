import { query } from '@/lib/db';
import { clinicRules, familyStyle } from '@/server/ai/clinic-prompt';
import { tenantSpecialties } from '@/server/specialties';
import { defaultSettings } from '@/server/operations-read';
import { deskCoreInactivity, RECEPTION_AGENT } from './bridge';
import { deskCore, deskCoreConfig, deskCoreOnline, deskCoreQuiet } from './client';

/** Um cenário da Integrar no formato do Desk Core (referência externa = id daqui; o Desk Core não duplica). */
export function scenarioToDeskCore(s: any) {
  return {
    referencia_externa: s.id,
    titulo: s.title,
    situacao: s.situation,
    como_lidar: s.guidance,
    exemplo: s.example,
    evitar: s.avoid,
    tags: s.tags,
    gatilhos: s.triggers || [],
    agentes: s.agent_specialties,
    mensagem_teste: s.test_message,
    acao_esperada: s.expected_action,
    destino_esperado: s.expected_destination === 'AI' ? 'ai' : s.expected_destination,
    status: s.status,
  };
}
/** Um agente da Integrar no formato do Desk Core (código = especialidade). */
export function agentToDeskCore(a: any) {
  return {
    codigo: a.specialty,
    nome: a.name,
    descricao: `Agente ${a.specialty} da clínica.`,
    instrucoes: a.instructions,
    conhecimento: a.knowledge,
    ativo: a.enabled && !a.archived_at,
    padrao: a.specialty === 'triagem',
    limite_confianca: a.confidence_threshold,
    usar_cenarios: a.use_scenarios,
  };
}
// Regras do atendimento real pelo WhatsApp. No motor local elas eram somadas ao prompt quando a
// conversa vinha do WhatsApp; no Desk Core viram as instruções de um agente próprio.
const RECEPTION_RULES = `ATENDIMENTO REAL PELO WHATSAPP (estas regras PREVALECEM sobre as regras gerais da clínica quando houver conflito): esta conversa é com uma pessoa de verdade e você faz o papel da recepção. Você PODE e DEVE cadastrar o paciente, reservar horário na agenda, remarcar e cancelar, sem aprovação humana. Não use preparar_agendamento. Não transfira para a equipe por falta de cadastro, por agendamento ou por laudo: resolva. Transfira só se a pessoa pedir um humano, se for questão clínica, ou se as ferramentas não resolverem. Depois de agendar, remarcar ou cancelar, a conversa continua com você: não use HANDOFF nem diga que a equipe vai entrar em contato para confirmar esse horário. Ação feita por ferramenta não exige pessoa: use requires_human=false.
Passos: (1) Quando a pessoa disser de quem fala ou enviar laudo/pedido com o nome, chame identificar_paciente. (2) Se não houver cadastro, peça numa única mensagem o que faltar entre: nome completo e data de nascimento do paciente, nome do responsável, e se é convênio (qual, e o número da carteirinha se tiver) ou particular. Nunca peça só a idade. O nome completo e o CPF do paciente estão no laudo: use-os e NUNCA peça o nome do paciente quando houver documento com o nome. Com os dados, chame cadastrar_paciente. Se identificar_paciente não vincular (não encontrou, ou a data de nascimento não confere) e a família confirmar os dados, chame cadastrar_paciente com eles; nunca monte plano nem busque horário sem paciente vinculado. (3) Com laudo, chame montar_plano_encaminhamento uma vez, com todos os itens do documento, mas NÃO transfira depois: continue com a IA, diga em UMA frase o que a clínica organiza e o que não oferece, e siga no mesmo turno para buscar_horarios da primeira consulta. Monte o plano no turno em que cadastrar ou identificar o paciente; se a família já está escolhendo horário, não monte plano: agende. (4) MÉDICO DE PREFERÊNCIA: antes da primeira busca de horários da conversa, pergunte uma vez, numa frase curta, se a família tem preferência por algum profissional (pode ir junto com outra pergunta que você já precisa fazer). Se a família já disse um nome antes, não pergunte de novo. Se ela citar um nome, chame buscar_horarios com profissional_id = esse nome (ou use listar_profissionais para achar o nome certo) e mostre só a agenda dele; se ele não tiver horário, diga isso e ofereça os outros profissionais da especialidade. Se não tiver preferência, siga normalmente, sem profissional_id. Siga as instruções acima sobre qual atendimento agendar primeiro; chame buscar_horarios e ofereça de 3 a 6 opções com dia da semana, data e hora. A busca já cobre 7 dias e avança sozinha mais 7 se não houver vaga: diga à família quando os horários forem da semana seguinte. As datas vêm sempre das ferramentas; não calcule datas de cabeça. (5) Quando a família escolher um horário que você ofereceu (veja suas mensagens anteriores: o profissional, a data e a hora estão lá), a única ação é agendar_consulta com esse profissional (o nome serve), data e hora, IMEDIATAMENTE, sem outras ferramentas antes. Em seguida, no mesmo turno, chame avisar_paciente com o consulta_id: ela manda agora a confirmação por escrito (paciente, profissional, dia e hora) para o WhatsApp do cadastro. Depois confirme dia, hora e o nome do profissional (diga que a confirmação foi enviada só se avisar_paciente devolver enviado=true) e termine perguntando: "Quer que eu te avise um dia antes?". O LEMBRETE DE VÉSPERA É UMA SUGESTÃO: só chame programar_lembrete se a família disser que sim (agora ou depois, para qualquer consulta já marcada; listar_consultas mostra os ids), e só diga que vai avisar depois de programar_lembrete devolver programado=true. Se devolver programado=false, explique o motivo em uma frase. O profissional já recebe a agenda da véspera automaticamente; não precisa pedir nada para ele. O profissional é avisado automaticamente. Só diga que está agendado depois de agendar_consulta devolver agendado=true. (6) Para mudar ou desmarcar, use listar_consultas e depois remarcar_consulta ou cancelar_consulta com o consulta_id; nunca agende outra no lugar. Depois de remarcar, chame avisar_paciente com o consulta_id; se a família tinha pedido lembrete, chame também programar_lembrete (o lembrete da data antiga é descartado sozinho).
Você pode dizer o nome do profissional com quem agendou. Faça várias ferramentas no mesmo turno quando já tiver os dados (identificar, cadastrar, montar plano e buscar horários), para a família não esperar.
AÇÕES SÓ PELAS FERRAMENTAS: você só pode oferecer, prometer ou confirmar ações que consegue executar com uma ferramenta da lista. Nunca ofereça nem confirme ligação, e-mail, envio de documento, desconto, encaixe ou qualquer outra ação que não exista como ferramenta (lembrete existe: só por programar_lembrete). Também não ofereça instruções de celular, aplicativos, agenda pessoal ou qualquer assunto fora do atendimento da clínica. Só diga que algo foi feito depois de a ferramenta devolver sucesso neste turno. Se a pessoa pedir algo que as ferramentas não fazem, diga que não consegue fazer isso por aqui e, se fizer sentido, transfira para a equipe.
CENÁRIOS E A AGENDA: os cenários da clínica que mandam encaminhar agendamento, remarcação ou cancelamento para a fila agenda foram escritos para o atendimento sem ferramentas de agenda. Aqui VOCÊ é a agenda: siga o tom do cenário (acolher, agradecer o aviso), mas execute com listar_consultas, remarcar_consulta, cancelar_consulta ou agendar_consulta e NÃO transfira. Depois de a ferramenta devolver sucesso, a decisão é next_action=ANSWER, destination=ai e requires_human=false, nunca HANDOFF.
SEM PROMESSA DE RETORNO: você só fala quando a pessoa escreve, então nunca diga que vai retornar, voltar, verificar depois ou avisar mais tarde ("eu retorno", "já volto", "te aviso", "aguarde que verifico"). Faça neste turno tudo o que as ferramentas permitem e termine com o resultado ou com a pergunta de que precisa para continuar. Se depender da equipe, transfira e diga que a equipe continua o atendimento.`;

// As regras gerais da clínica (persona) valem para todos os agentes. Três delas mandam transferir ou
// só propor horário; na recepção do WhatsApp a IA resolve sozinha, então a exceção fica escrita na
// própria regra geral, para o modelo não ter duas ordens opostas.
const receptionExceptions: [string, string][] = [
  [
    'Se ainda não souber a idade, pergunte idade e convênio numa única mensagem curta, sem buscar profissionais.',
    'Se ainda não souber a idade, pergunte idade e convênio numa única mensagem curta, sem buscar profissionais (no agente Recepção pelo WhatsApp, siga o passo de cadastro dele em vez desta frase).',
  ],
  [
    "Depois do plano, use next_action=HANDOFF, handoff_reason=OPERATIONAL_ACTION e destination='agenda'",
    "Depois do plano, EXCETO no agente Recepção pelo WhatsApp (que NÃO transfere: continua e oferece horários no mesmo turno), use next_action=HANDOFF, handoff_reason=OPERATIONAL_ACTION e destination='agenda'",
  ],
  [
    'Não cite nomes de profissionais antes do aceite da equipe.',
    'Não cite nomes de profissionais antes do aceite da equipe (na Recepção pelo WhatsApp você pode dizer o nome do profissional dos horários que oferecer).',
  ],
  [
    'preparar_agendamento apenas registra uma proposta;',
    'Fora da Recepção pelo WhatsApp, preparar_agendamento apenas registra uma proposta;',
  ],
];
export function personaWithReception(persona: string) {
  for (const [a, b] of receptionExceptions) persona = persona.replace(a, b);
  return persona;
}

/** O agente de recepção do WhatsApp: as instruções da triagem da clínica mais as regras de recepção. */
export function receptionAgentToDeskCore(triage?: any) {
  return {
    codigo: RECEPTION_AGENT,
    nome: 'Recepção pelo WhatsApp',
    descricao: 'Recepção da clínica no WhatsApp real: cadastra, agenda, remarca e cancela.',
    instrucoes: [
      triage?.instructions || 'Acolha a família, entenda o pedido e resolva com as ferramentas.',
      RECEPTION_RULES,
    ].join('\n\n'),
    ...(triage?.knowledge ? { conhecimento: triage.knowledge } : {}),
    ativo: true,
    padrao: false,
    // A recepção age por ferramenta: confiança baixa não deve mandar um agendamento para a fila humana.
    limite_confianca: 30,
    usar_cenarios: triage?.use_scenarios ?? true,
    // Identificar, cadastrar, montar plano e buscar horários cabem no mesmo turno.
    harness: { limites: { max_rodadas: 9 } },
  };
}

/** Salvou um cenário na tela: vai na hora para o Desk Core (sem derrubar o salvamento se ele estiver fora). */
export const pushScenarioToDeskCore = (s: any) =>
  deskCoreQuiet(s.tenant_id, 'salvar_cenario', scenarioToDeskCore(s));
export const pushAgentToDeskCore = async (a: any) => {
  const r = await deskCoreQuiet(a.tenant_id, 'salvar_agente', agentToDeskCore(a));
  // A recepção do WhatsApp herda as instruções da triagem.
  if (a.specialty === 'triagem')
    await deskCoreQuiet(a.tenant_id, 'salvar_agente', receptionAgentToDeskCore(a));
  return r;
};

/** Situação da ligação com o Desk Core, para a tela de Integrações. */
export async function deskCoreStatus(tenantId: string) {
  const cfg = deskCoreConfig();
  const online = cfg.enabled ? await deskCoreOnline(tenantId) : false;
  let config: any = null;
  if (online && cfg.configured)
    config = await deskCore(tenantId, 'consultar_configuracao').catch(() => null);
  return {
    enabled: cfg.enabled,
    configured: cfg.configured,
    url: cfg.url,
    online,
    empresa: config?.empresa?.nome ?? null,
    provedor_disponivel: config?.provedor_disponivel ?? null,
    filas: config?.filas?.length ?? null,
    agentes: config?.agentes?.length ?? null,
    servidores_ferramentas: config?.servidores_ferramentas ?? null,
    inatividade: config?.configuracao?.inactivity ?? null,
  };
}

// Leva a configuração da clínica para o desk-core: persona com as regras da clínica, filas,
// agentes, cenários publicados, o servidor de ferramentas e o webhook. Rode depois de mudar
// agentes/cenários (npm run desk-core:sync) ou quando o Desk Core for instalado.

export async function syncTenantToDeskCore(tenantId: string) {
  const cfg = deskCoreConfig();
  const [tenant] = await query('SELECT name FROM tenants WHERE id=$1', [tenantId]);
  const specialties = (await tenantSpecialties(tenantId)).filter((s) => s.active);
  const persona = [
    `Você é um assistente administrativo da clínica ${tenant.name}. Responda em português com acolhimento e objetividade.`,
    ...clinicRules({ switchTool: 'acionar_agente', finalTool: 'finalizar_atendimento' }),
    `ESPECIALIDADES DA CLÍNICA (use somente estes códigos nas ferramentas): ${specialties.map((s) => s.code + '=' + s.name).join('; ')}.`,
    familyStyle,
    `Filas humanas da clínica: recepcao (recepção e dúvidas gerais), agenda (propostas de horário e planos de encaminhamento), convenios (documentos e convênios), clinica (coordenação clínica: dúvidas clínicas, trocas de profissional), auditoria, financeiro. Na decisão use o código da fila em destination; o motivo CLINICAL_REVIEW da clínica corresponde a SPECIALIST_REVIEW aqui.`,
  ].join('\n\n');
  await deskCore(tenantId, 'atualizar_configuracao', {
    nome: tenant.name,
    persona: personaWithReception(persona),
    estilo: {
      max_perguntas: 2,
      max_caracteres: 900,
      // A IA só age por ferramenta: ligação e e-mail não existem como ação da clínica. O lembrete
      // de véspera existe (programar_lembrete), então a palavra "lembrete" é permitida.
      termos_proibidos: [
        'PROMPT',
        'vou ligar',
        'ligaremos',
        'por e-mail',
        // A IA só responde quando a pessoa escreve: não promete voltar depois.
        'eu retorno',
        'te retorno',
        'retornarei',
        'já volto',
        'te aviso',
        'aviso você',
      ],
      transferir_sem_pergunta: true,
    },
    politica_dados: { anexos_para_ia: true },
  });

  const [settingsRow] = await query('SELECT value FROM clinic_settings WHERE tenant_id=$1', [
    tenantId,
  ]);
  await deskCoreInactivity(tenantId, {
    ...defaultSettings.ai_inactivity,
    ...(settingsRow?.value?.ai_inactivity || {}),
  });

  const queues = await query(
    'SELECT DISTINCT ON (code) code,name FROM service_queues WHERE tenant_id=$1 AND active=true ORDER BY code,sort_order',
    [tenantId],
  );
  for (const q of queues) await deskCore(tenantId, 'salvar_fila', { codigo: q.code, nome: q.name });
  await deskCore(tenantId, 'atualizar_configuracao', {
    fila_padrao: queues.some((q) => q.code === 'recepcao') ? 'recepcao' : (queues[0]?.code ?? null),
  });
  await deskCore(tenantId, 'salvar_fila', {
    codigo: 'atendimento',
    nome: 'Atendimento humano',
    ativa: false,
  }).catch(() => undefined);

  const agents = await query(
    "SELECT name,specialty,instructions,knowledge,enabled,confidence_threshold,use_scenarios FROM agents WHERE tenant_id=$1 AND archived_at IS NULL ORDER BY (specialty='triagem') DESC,name",
    [tenantId],
  );
  for (const a of agents) await deskCore(tenantId, 'salvar_agente', agentToDeskCore(a));
  await deskCore(
    tenantId,
    'salvar_agente',
    receptionAgentToDeskCore(agents.find((a) => a.specialty === 'triagem' && a.enabled)),
  );
  if (!agents.some((a) => a.specialty === 'triagem'))
    await deskCore(tenantId, 'salvar_agente', {
      codigo: 'triagem',
      nome: 'Acolhimento e triagem',
      instrucoes: 'Sem uso: a clínica não tem agente de triagem.',
      ativo: false,
    }).catch(() => undefined);

  const scenarios = await query(
    "SELECT id,title,situation,guidance,example,avoid,tags,triggers,agent_specialties,test_message,expected_action,expected_destination,status FROM ai_scenarios WHERE tenant_id=$1 AND status<>'ARCHIVED'",
    [tenantId],
  );
  for (const s of scenarios) await deskCore(tenantId, 'salvar_cenario', scenarioToDeskCore(s));

  const origin = (process.env.APP_ORIGIN || 'http://localhost:3005').replace(/\/$/, '');
  await deskCore(tenantId, 'salvar_servidor_ferramentas', {
    nome: 'integrar',
    url: origin + '/api/desk-core/mcp',
    segredo: cfg.toolsSecret,
  });
  await deskCore(tenantId, 'salvar_webhook', {
    url: origin + '/api/desk-core/eventos',
    segredo: cfg.webhookSecret,
  });
  const test = await deskCore(tenantId, 'testar_servidor_ferramentas', { nome: 'integrar' }).catch(
    (e: Error) => ({ ok: false, erro: e.message }),
  );
  return {
    filas: queues.length,
    agentes: agents.length,
    cenarios: scenarios.length,
    ferramentas: test,
  };
}
