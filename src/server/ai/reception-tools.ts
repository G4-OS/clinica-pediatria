import { z } from 'zod';
import { query, transaction } from '@/lib/db';
import { ApiError } from '@/lib/errors';
import { specialtyCode } from '@/lib/schemas';
import type { Context } from '@/lib/security';
import { addDaysTo, localDate, localTime, weekdayOf, zonedInstant } from '@/lib/timezone';
import { unitTimezone } from '@/server/clinic-rules';
import { availability } from '@/server/http';
import { rescheduleAppointment } from '@/server/scheduling';
import { appointmentEvent, createAppointments, createWithClient } from '@/server/service';
import { assertSpecialties, tenantSpecialties } from '@/server/specialties';
import type { ToolSpec } from './contracts';
import type { ToolScope } from './tools';

// Ferramentas de recepção: no WhatsApp real a IA faz o que a recepção faria — identifica ou
// cadastra o paciente, procura horários, agenda, remarca, cancela e avisa o profissional.
// Tudo passa pelas mesmas funções da tela (createWithClient, createAppointments…), com as mesmas
// regras, auditoria e conflito de agenda. Só existem em conversas do canal WHATSAPP.

const dias = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
];
const duracao = { type: 'integer', enum: [30, 60] };

export const receptionToolSpecs: ToolSpec[] = [
  {
    name: 'identificar_paciente',
    description:
      'Procura o paciente no cadastro da unidade pelo nome (e data de nascimento, se souber) e vincula a esta conversa. Use quando a família disser de quem está falando ou enviar um laudo com o nome. Se não encontrar, colete os dados e use cadastrar_paciente.',
    schema: {
      type: 'object',
      properties: {
        nome: { type: 'string', description: 'Nome completo do paciente.' },
        data_nascimento: {
          type: ['string', 'null'],
          description: 'YYYY-MM-DD, se a família informou.',
        },
      },
      required: ['nome', 'data_nascimento'],
      additionalProperties: false,
    },
  },
  {
    name: 'cadastrar_paciente',
    description:
      'Cadastra um paciente novo, como a recepção faria, e vincula a esta conversa. Só chame depois de identificar_paciente não encontrar e de a família informar: nome completo e data de nascimento do paciente, nome do responsável e se é convênio (qual) ou particular.',
    schema: {
      type: 'object',
      properties: {
        nome: { type: 'string' },
        data_nascimento: { type: 'string', description: 'YYYY-MM-DD.' },
        responsavel: { type: 'string', description: 'Nome de quem responde pelo paciente.' },
        parentesco: { type: 'string', description: 'Mãe, pai, avó… ou "Responsável".' },
        convenio: {
          type: 'string',
          description: 'Nome do convênio como a família disse, ou "particular".',
        },
        carteirinha: { type: ['string', 'null'] },
        cpf: {
          type: ['string', 'null'],
          description: 'CPF do paciente, se estiver no laudo ou a família informar.',
        },
        especialidades: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Códigos das especialidades da clínica pedidas no laudo (lista nas instruções). Vazio se não houver pedido.',
        },
        observacoes: {
          type: ['string', 'null'],
          description: 'Resumo curto do pedido, para a equipe.',
        },
      },
      required: [
        'nome',
        'data_nascimento',
        'responsavel',
        'parentesco',
        'convenio',
        'carteirinha',
        'cpf',
        'especialidades',
        'observacoes',
      ],
      additionalProperties: false,
    },
  },
  {
    name: 'listar_profissionais',
    description:
      'Lista os profissionais ativos da unidade (nome, especialidade e id), de uma especialidade ou de todas. Use quando a família disser que tem preferência por um profissional, para achar o nome certo, ou quando perguntar quem atende.',
    schema: {
      type: 'object',
      properties: {
        especialidade: {
          type: ['string', 'null'],
          description: 'Código da especialidade da clínica, ou null para todas.',
        },
      },
      required: ['especialidade'],
      additionalProperties: false,
    },
  },
  {
    name: 'buscar_horarios',
    description:
      'Procura horários livres de uma especialidade nos próximos 7 dias; se não houver nenhum, procura sozinha nos 7 dias seguintes (até 4 semanas). Devolve poucos horários por dia para oferecer à família. Com profissional_id, mostra só a agenda daquele profissional (a de preferência da família). Não reserva nada.',
    schema: {
      type: 'object',
      properties: {
        especialidade: { type: 'string', description: 'Código da especialidade da clínica.' },
        profissional_id: {
          type: ['string', 'null'],
          description:
            'Id ou nome do profissional de preferência da família: mostra só a agenda dele. null = todos da especialidade.',
        },
        duracao,
        a_partir_de: {
          type: ['string', 'null'],
          description: 'YYYY-MM-DD, se a família pediu a partir de um dia. null = hoje.',
        },
        periodo: { type: 'string', enum: ['ANY', 'MORNING', 'AFTERNOON'] },
      },
      required: ['especialidade', 'profissional_id', 'duracao', 'a_partir_de', 'periodo'],
      additionalProperties: false,
    },
  },
  {
    name: 'agendar_consulta',
    description:
      'Reserva de verdade na agenda um horário que buscar_horarios devolveu e que a família escolheu. Exige paciente vinculado. Avisa o profissional pelo WhatsApp. Use semanas>1 para repetir no mesmo dia e hora toda semana.',
    schema: {
      type: 'object',
      properties: {
        profissional_id: {
          type: 'string',
          description: 'Id do profissional (preferível) ou o nome dele.',
        },
        data: { type: 'string', description: 'YYYY-MM-DD.' },
        hora: { type: 'string', description: 'HH:MM.' },
        duracao,
        tipo: {
          type: 'string',
          enum: ['EVALUATION', 'SESSION'],
          description: 'EVALUATION para avaliação ou primeira consulta.',
        },
        semanas: { type: 'integer', minimum: 1, maximum: 12, description: '1 = só esta data.' },
        adicional: {
          type: 'boolean',
          description:
            'true só quando a família pediu MAIS UMA consulta com o mesmo profissional, além da que já tem. Para mudar o horário use remarcar_consulta.',
        },
      },
      required: ['profissional_id', 'data', 'hora', 'duracao', 'tipo', 'semanas', 'adicional'],
      additionalProperties: false,
    },
  },
  {
    name: 'listar_consultas',
    description:
      'Lista as próximas consultas do paciente vinculado, com o id para remarcar ou cancelar.',
    schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'remarcar_consulta',
    description:
      'Muda a data e a hora de uma consulta futura do paciente vinculado, com o mesmo profissional. Avisa o profissional.',
    schema: {
      type: 'object',
      properties: {
        consulta_id: { type: 'string' },
        data: { type: 'string' },
        hora: { type: 'string' },
        motivo: { type: 'string', description: 'O que a família disse.' },
      },
      required: ['consulta_id', 'data', 'hora', 'motivo'],
      additionalProperties: false,
    },
  },
  {
    name: 'cancelar_consulta',
    description:
      'Cancela uma consulta futura do paciente vinculado, a pedido da família. Avisa o profissional.',
    schema: {
      type: 'object',
      properties: { consulta_id: { type: 'string' }, motivo: { type: 'string' } },
      required: ['consulta_id', 'motivo'],
      additionalProperties: false,
    },
  },
  {
    name: 'avisar_paciente',
    description:
      'Envia ao WhatsApp do cadastro do paciente (o do responsável) a confirmação por escrito de uma consulta: paciente, profissional, dia e hora. O texto é montado pela clínica a partir da agenda. Use logo depois de agendar_consulta ou remarcar_consulta devolver sucesso, com o consulta_id.',
    schema: {
      type: 'object',
      properties: {
        consulta_id: { type: 'string', description: 'Id devolvido por agendar_consulta ou listar_consultas.' },
      },
      required: ['consulta_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'programar_lembrete',
    description:
      'Programa um lembrete da consulta para a véspera, às 10h, no WhatsApp do cadastro do paciente. Se a consulta for remarcada ou cancelada, o lembrete antigo não é enviado. Só use quando a família aceitar ("Quer que eu te avise um dia antes?") ou pedir para ser lembrada.',
    schema: {
      type: 'object',
      properties: {
        consulta_id: { type: 'string', description: 'Id devolvido por agendar_consulta ou listar_consultas.' },
      },
      required: ['consulta_id'],
      additionalProperties: false,
    },
  },
];
export const receptionToolNames = new Set(receptionToolSpecs.map((t) => t.name));

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const digits = (s: string | null | undefined) => (s || '').replace(/\D/g, '');
const brDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

function ctxOf(scope: ToolScope): Context {
  return {
    tenantId: scope.tenantId,
    userId: scope.requestedBy,
    unitIds: [scope.unitId],
    sessionId: 'agent-tool',
    name: 'Assistente',
    role: 'RECEPTION',
  };
}
function conversationOf(scope: ToolScope) {
  if (!scope.conversationId || scope.channel !== 'WHATSAPP')
    throw new ApiError(422, 'Ferramenta disponível só no atendimento pelo WhatsApp.');
  return scope.conversationId;
}
async function link(scope: ToolScope, patientId: string) {
  await query(
    'UPDATE conversations SET patient_id=$3,version=version+1 WHERE tenant_id=$1 AND id=$2',
    [scope.tenantId, conversationOf(scope), patientId],
  );
  scope.patientId = patientId;
}
/** Aviso ao profissional pelo WhatsApp (o worker envia). Devolve se havia número cadastrado. */
async function notifyProfessional(
  scope: ToolScope,
  prof: { name: string; metadata: any },
  content: string,
  appointmentId: string | null,
) {
  let to = digits(prof.metadata?.whatsapp);
  if (to.length === 10 || to.length === 11) to = '55' + to; // sem DDI: assume Brasil
  if (to.length < 12) return 'sem_whatsapp_cadastrado';
  await query(
    'INSERT INTO whatsapp_notifications(tenant_id,unit_id,to_phone,to_name,content,appointment_id) VALUES($1,$2,$3,$4,$5,$6)',
    [scope.tenantId, scope.unitId, to, prof.name, content, appointmentId],
  );
  return 'enviado_ao_profissional';
}
/** Telefone de WhatsApp com DDI (assume Brasil sem DDI). Vazio se não der para enviar. */
function whatsappNumber(raw: string | null | undefined) {
  let to = digits(raw);
  if (to.length === 10 || to.length === 11) to = '55' + to;
  return to.length >= 12 && !/^0+$/.test(to.slice(2)) ? to : '';
}

/** Profissional ativo da unidade pelo id ou pelo nome (a IA nem sempre guarda o id entre turnos). */
async function resolveProfessional(scope: ToolScope, ref: string) {
  const rows = await query(
    'SELECT id,name,specialty,metadata FROM professionals WHERE tenant_id=$1 AND unit_id=$2 AND active=true',
    [scope.tenantId, scope.unitId],
  );
  const clean = (s: string) => fold(s).replace(/^(dr|dra|doutor|doutora) /, '');
  const wanted = clean(ref);
  const found =
    rows.find((p) => p.id === ref) ||
    rows.find((p) => clean(p.name) === wanted) ||
    (rows.filter((p) => clean(p.name).includes(wanted) || wanted.includes(clean(p.name))).length ===
    1
      ? rows.find((p) => clean(p.name).includes(wanted) || wanted.includes(clean(p.name)))
      : undefined);
  if (!found)
    throw new ApiError(
      422,
      `Profissional "${ref}" não encontrado. Use o id ou o nome exato de um destes: ${rows.map((p) => p.name + ' (' + p.id + ')').join('; ')}.`,
    );
  return found;
}
async function patientOf(scope: ToolScope) {
  if (!scope.patientId)
    throw new ApiError(
      422,
      'Nenhum paciente vinculado. Use identificar_paciente ou cadastrar_paciente antes.',
    );
  const [p] = await query('SELECT * FROM patients WHERE tenant_id=$1 AND unit_id=$2 AND id=$3', [
    scope.tenantId,
    scope.unitId,
    scope.patientId,
  ]);
  if (!p) throw new ApiError(422, 'Paciente vinculado não encontrado nesta unidade.');
  return p;
}
const ageOn = (birth: string | Date, on: string) => {
  const b = new Date(birth),
    d = new Date(on + 'T12:00:00Z');
  return (
    d.getUTCFullYear() -
    b.getUTCFullYear() -
    (d.getUTCMonth() < b.getUTCMonth() ||
    (d.getUTCMonth() === b.getUTCMonth() && d.getUTCDate() < b.getUTCDate())
      ? 1
      : 0)
  );
};

export async function executeReceptionTool(scope: ToolScope, name: string, input: unknown) {
  const ctx = ctxOf(scope);
  conversationOf(scope);
  const tz = await unitTimezone(scope.tenantId, scope.unitId);

  if (name === 'identificar_paciente') {
    const d = z
      .object({ nome: z.string().trim().min(3).max(160), data_nascimento: z.iso.date().nullable() })
      .strict()
      .parse(input);
    const tokens = fold(d.nome)
      .split(' ')
      .filter((t) => t.length > 2);
    if (tokens.length < 2)
      return { encontrado: false, motivo: 'Peça o nome completo do paciente.' };
    const rows = await query(
      'SELECT id,name,birth_date,guardian,phone FROM patients WHERE tenant_id=$1 AND unit_id=$2 AND active=true LIMIT 5000',
      [scope.tenantId, scope.unitId],
    );
    // Mesmo primeiro e último nome (o resto pode variar na forma como a família escreve).
    const found = rows.filter((p) => {
      const n = fold(p.name).split(' ');
      return n[0] === tokens[0] && n.at(-1) === tokens.at(-1);
    });
    if (!found.length)
      return {
        encontrado: false,
        proximo_passo:
          'Paciente sem cadastro. Peça o que faltar (data de nascimento, nome do responsável, convênio ou particular) e chame cadastrar_paciente.',
      };
    const [conv] = await query(
      'SELECT contact_phone FROM conversations WHERE tenant_id=$1 AND id=$2',
      [scope.tenantId, scope.conversationId],
    );
    const phone = digits(conv?.contact_phone).slice(-8);
    const birth = (p: any) => new Date(p.birth_date).toISOString().slice(0, 10);
    // Confirma a identidade pelo telefone do cadastro ou pela data de nascimento informada.
    const sure = found.filter(
      (p) =>
        (phone && digits(p.phone).slice(-8) === phone) ||
        (d.data_nascimento && birth(p) === d.data_nascimento),
    );
    if (sure.length === 1) {
      await link(scope, sure[0].id);
      return {
        encontrado: true,
        vinculado: true,
        paciente: { nome: sure[0].name, data_nascimento: birth(sure[0]) },
      };
    }
    return {
      encontrado: true,
      vinculado: false,
      proximo_passo: d.data_nascimento
        ? 'Há cadastro com esse nome, mas a data de nascimento não confere. Confirme a data com a família; se for outra criança, cadastre com cadastrar_paciente.'
        : 'Há cadastro com esse nome. Para confirmar que é a mesma pessoa, peça a data de nascimento e chame identificar_paciente de novo.',
    };
  }

  if (name === 'cadastrar_paciente') {
    const d = z
      .object({
        nome: z.string().trim().min(5).max(160),
        data_nascimento: z.iso.date(),
        responsavel: z.string().trim().min(3).max(160),
        parentesco: z.string().trim().max(50),
        convenio: z.string().trim().min(2).max(80),
        carteirinha: z.string().trim().max(80).nullable(),
        cpf: z.string().trim().max(20).nullable(),
        especialidades: z.array(specialtyCode).max(20),
        observacoes: z.string().trim().max(1500).nullable(),
      })
      .strict()
      .parse(input);
    if (scope.patientId) throw new ApiError(422, 'Esta conversa já tem um paciente vinculado.');
    if (d.data_nascimento > localDate(new Date(), tz))
      throw new ApiError(422, 'Data de nascimento no futuro. Confirme com a família.');
    const insurers = await query('SELECT id,name FROM insurers WHERE tenant_id=$1 ORDER BY name', [
      scope.tenantId,
    ]);
    const wanted = fold(d.convenio);
    const insurer =
      insurers.find((i) => fold(i.name) === wanted) ||
      insurers.find(
        (i) => fold(i.name).includes(wanted) || wanted.includes(fold(i.name).split(' ')[0]),
      ) ||
      (/particular|sem convenio|nao tenho/.test(wanted)
        ? insurers.find((i) => /particular/.test(fold(i.name)))
        : undefined);
    if (!insurer)
      throw new ApiError(
        422,
        `A clínica não trabalha com "${d.convenio}". Opções: ${insurers.map((i) => i.name).join(', ')}. Pergunte à família qual delas (ou particular).`,
      );
    const active = new Set(
      (await tenantSpecialties(scope.tenantId)).filter((s) => s.active).map((s) => s.code),
    );
    const [conv] = await query(
      'SELECT contact_phone FROM conversations WHERE tenant_id=$1 AND id=$2',
      [scope.tenantId, scope.conversationId],
    );
    const phone = digits(conv?.contact_phone);
    const cpf = digits(d.cpf);
    const patient = await transaction(async (c) => {
      // Mesmo nome e nascimento já cadastrados: vincula. Se estava com alta, o paciente voltou: reativa.
      const { rows: same } = await c.query(
        'SELECT id,name,active FROM patients WHERE tenant_id=$1 AND unit_id=$2 AND birth_date=$3',
        [scope.tenantId, scope.unitId, d.data_nascimento],
      );
      const dup = same.find((p: any) => fold(p.name) === fold(d.nome));
      if (dup) {
        if (!dup.active)
          await c.query(
            "UPDATE patients SET active=true,discharged_at=NULL,discharge_reason='',guardian=$3,phone=$4,version=version+1 WHERE tenant_id=$1 AND id=$2",
            [scope.tenantId, dup.id, d.responsavel, phone ? '+' + phone : '(00) 00000-0000'],
          );
        return { ...dup, existente: true, reativado: !dup.active };
      }
      return createWithClient(c, ctx, 'patients', {
        name: d.nome,
        birth_date: d.data_nascimento,
        guardian: d.responsavel,
        phone: phone ? '+' + phone : '(00) 00000-0000',
        insurer_id: insurer.id,
        unit_id: scope.unitId,
        card_number: d.carteirinha || '',
        metadata: {
          specialties: d.especialidades.filter((s) => active.has(s)),
          parent_relationship: d.parentesco || 'Responsável',
          notes: [
            `Cadastro feito pela IA no WhatsApp em ${brDate(localDate(new Date(), tz))}.`,
            cpf.length === 11 ? `CPF ${cpf}.` : '',
            d.observacoes || '',
          ]
            .filter(Boolean)
            .join(' ')
            .slice(0, 2000),
        },
      });
    });
    await link(scope, patient.id);
    return {
      cadastrado: !patient.existente,
      ja_existia: !!patient.existente,
      paciente: { nome: patient.name, convenio: insurer.name },
      proximo_passo:
        'Paciente vinculado. Siga com o agendamento: buscar_horarios e, quando a família escolher, agendar_consulta.',
    };
  }

  if (name === 'buscar_horarios') {
    const d = z
      .object({
        especialidade: specialtyCode,
        profissional_id: z.string().trim().max(160).nullable(),
        duracao: z
          .number()
          .int()
          .refine((v) => v === 30 || v === 60),
        a_partir_de: z.iso.date().nullable(),
        periodo: z.enum(['ANY', 'MORNING', 'AFTERNOON']),
      })
      .strict()
      .parse(input);
    // Profissional de preferência: a agenda é a dele, na especialidade dele (a família pode ter dito
    // "a Dra. Fulana" sem saber a especialidade certa).
    const preferred = d.profissional_id
      ? await resolveProfessional(scope, d.profissional_id)
      : null;
    if (preferred) d.especialidade = preferred.specialty;
    await assertSpecialties(scope.tenantId, [d.especialidade]);
    const only = preferred?.id ?? null;
    const today = localDate(new Date(), tz);
    let from = d.a_partir_de && d.a_partir_de > today ? d.a_partir_de : today;
    const patient = scope.patientId ? await patientOf(scope) : null;
    for (let janela = 0; janela < 4; janela++, from = addDaysTo(from, 7)) {
      const days: any[] = [];
      for (let i = 0; i < 7; i++) {
        const date = addDaysTo(from, i);
        const r = await availability(
          ctx,
          new URLSearchParams({
            unit: scope.unitId,
            date,
            specialty: d.especialidade,
            duration: String(d.duracao),
            ...(patient ? { age: String(Math.max(0, ageOn(patient.birth_date, date))) } : {}),
          }),
        );
        const profs = r.data
          .filter((p) => !only || p.id === only)
          .map((p) => {
            const free = p.slots
              .filter((s: { time: string; available: boolean }) => s.available)
              .map((s: { time: string }) => s.time)
              .filter(
                (t: string) =>
                  d.periodo === 'ANY' || (d.periodo === 'MORNING' ? t < '12:00' : t >= '12:00'),
              );
            // Poucos horários por dia, espalhados (início, meio e fim), para a mensagem ficar curta.
            const pick =
              free.length <= 4
                ? free
                : [
                    free[0],
                    free[Math.floor(free.length / 3)],
                    free[Math.floor((2 * free.length) / 3)],
                    free.at(-1)!,
                  ];
            return {
              id: p.id,
              nome: p.name,
              horarios: [...new Set(pick)],
              total_livres: free.length,
            };
          })
          .filter((p) => p.horarios.length);
        for (const p of profs) scope.knownProfessionalIds.add(p.id);
        if (profs.length)
          days.push({ data: date, dia: dias[weekdayOf(date)], profissionais: profs });
      }
      if (days.length)
        return {
          janela: { de: from, ate: addDaysTo(from, 6) },
          estendida: janela > 0,
          observacao:
            janela > 0
              ? 'Não havia horário nos 7 dias anteriores; estes são os próximos.'
              : 'Horários dos próximos 7 dias.',
          dias: days.slice(0, 5),
          reservado: false,
          proximo_passo:
            'Ofereça à família de 3 a 6 opções (dia da semana, data e hora). Quando ela escolher, chame agendar_consulta.',
        };
    }
    if (preferred)
      return {
        dias: [],
        profissional: preferred.name,
        observacao: `${preferred.name} não tem horário livre nas próximas 4 semanas.`,
        proximo_passo:
          'Diga isso à família e pergunte se quer horários com outro profissional da mesma especialidade (buscar_horarios sem profissional_id) ou se prefere que a equipe da agenda veja um encaixe (fila agenda).',
      };
    return {
      dias: [],
      observacao:
        'Sem horário livre nas próximas 4 semanas para esta especialidade. Encaminhe para a fila agenda.',
    };
  }

  if (name === 'listar_profissionais') {
    const d = z
      .object({ especialidade: specialtyCode.nullable() })
      .strict()
      .parse(input);
    const rows = await query(
      'SELECT id,name,specialty FROM professionals WHERE tenant_id=$1 AND unit_id=$2 AND active=true AND ($3::text IS NULL OR specialty=$3) ORDER BY name LIMIT 60',
      [scope.tenantId, scope.unitId, d.especialidade],
    );
    const names = new Map(
      (await tenantSpecialties(scope.tenantId)).map((s) => [s.code, s.name] as const),
    );
    for (const p of rows) scope.knownProfessionalIds.add(p.id);
    return {
      profissionais: rows.map((p) => ({
        id: p.id,
        nome: p.name,
        especialidade: p.specialty,
        especialidade_nome: names.get(p.specialty) ?? p.specialty,
      })),
      proximo_passo: rows.length
        ? 'Se a família escolheu um destes, chame buscar_horarios com profissional_id para mostrar a agenda dele.'
        : 'Nenhum profissional ativo nessa especialidade nesta unidade.',
    };
  }

  if (name === 'programar_lembrete') {
    const d = z.object({ consulta_id: z.uuid() }).strict().parse(input);
    const patient = await patientOf(scope);
    const [a] = await query(
      "SELECT a.id,a.starts_at,p.name AS prof_name FROM appointments a JOIN professionals p ON p.id=a.professional_id AND p.tenant_id=a.tenant_id WHERE a.tenant_id=$1 AND a.id=$2 AND a.patient_id=$3 AND a.status='SCHEDULED' AND a.starts_at>now()",
      [scope.tenantId, d.consulta_id, patient.id],
    );
    if (!a)
      throw new ApiError(
        422,
        'Consulta não encontrada entre as próximas deste paciente. Use listar_consultas.',
      );
    const to = whatsappNumber(patient.phone);
    if (!to)
      return {
        programado: false,
        motivo: 'O cadastro do paciente não tem um WhatsApp válido.',
      };
    const data = localDate(a.starts_at, tz);
    const hora = localTime(a.starts_at, tz);
    const sendAt = zonedInstant(addDaysTo(data, -1), '10:00', tz);
    if (sendAt.getTime() <= Date.now())
      return {
        programado: false,
        motivo:
          'A consulta é amanhã ou hoje: a hora do lembrete de véspera (10h do dia anterior) já passou. A confirmação por escrito já serve de lembrete.',
      };
    const [already] = await query(
      "SELECT 1 FROM whatsapp_notifications WHERE tenant_id=$1 AND appointment_id=$2 AND kind='REMINDER' AND reminder_for=$3 AND status IN('pending','sending','sent')",
      [scope.tenantId, a.id, a.starts_at],
    );
    const quando = `${dias[weekdayOf(data)]}, ${brDate(data)} às ${hora}`;
    const envio = `${dias[weekdayOf(addDaysTo(data, -1))]}, ${brDate(addDaysTo(data, -1))} às 10:00`;
    if (already) return { programado: true, ja_programado: true, envio };
    const [tenant] = await query('SELECT name FROM tenants WHERE id=$1', [scope.tenantId]);
    const first = String(patient.guardian || '').trim().split(/\s+/)[0];
    await query(
      `INSERT INTO whatsapp_notifications(tenant_id,unit_id,to_phone,to_name,content,kind,appointment_id,send_after,reminder_for)
       VALUES($1,$2,$3,$4,$5,'REMINDER',$6,$7,$8)`,
      [
        scope.tenantId,
        scope.unitId,
        to,
        patient.guardian || patient.name,
        `Olá${first ? ', ' + first : ''}! Passando para lembrar: amanhã tem consulta na ${tenant?.name || 'clínica'}.\n\n• Paciente: ${patient.name}\n• Profissional: ${a.prof_name}\n• Quando: ${quando}\n\nSe precisar remarcar ou cancelar, é só responder esta mensagem.`,
        a.id,
        sendAt.toISOString(),
        a.starts_at,
      ],
    );
    return { programado: true, envio, consulta: quando, profissional: a.prof_name };
  }

  if (name === 'avisar_paciente') {
    const d = z.object({ consulta_id: z.uuid() }).strict().parse(input);
    const patient = await patientOf(scope);
    const [a] = await query(
      "SELECT a.id,a.starts_at,a.ends_at,p.name AS prof_name FROM appointments a JOIN professionals p ON p.id=a.professional_id AND p.tenant_id=a.tenant_id WHERE a.tenant_id=$1 AND a.id=$2 AND a.patient_id=$3 AND a.status='SCHEDULED' AND a.starts_at>now()",
      [scope.tenantId, d.consulta_id, patient.id],
    );
    if (!a)
      throw new ApiError(
        422,
        'Consulta não encontrada entre as próximas deste paciente. Use listar_consultas.',
      );
    const to = whatsappNumber(patient.phone);
    if (!to)
      return {
        enviado: false,
        motivo: 'O cadastro do paciente não tem um WhatsApp válido.',
        proximo_passo: 'Confirme o dia e a hora por aqui mesmo, na resposta.',
      };
    const data = localDate(a.starts_at, tz);
    const quando = `${dias[weekdayOf(data)]}, ${brDate(data)} às ${localTime(a.starts_at, tz)}`;
    // Mesma consulta, mesmo horário, já avisada: não manda de novo.
    const [sent] = await query(
      "SELECT 1 FROM whatsapp_notifications WHERE tenant_id=$1 AND appointment_id=$2 AND to_phone=$3 AND kind<>'REMINDER' AND content LIKE '%' || $4 || '%' AND status<>'failed'",
      [scope.tenantId, a.id, to, quando],
    );
    if (sent) return { enviado: true, ja_avisado: true, quando };
    const [tenant] = await query('SELECT name FROM tenants WHERE id=$1', [scope.tenantId]);
    const first = String(patient.guardian || '').trim().split(/\s+/)[0];
    await query(
      'INSERT INTO whatsapp_notifications(tenant_id,unit_id,to_phone,to_name,content,appointment_id) VALUES($1,$2,$3,$4,$5,$6)',
      [
        scope.tenantId,
        scope.unitId,
        to,
        patient.guardian || patient.name,
        `Olá${first ? ', ' + first : ''}! Consulta confirmada na ${tenant?.name || 'clínica'}:\n\n• Paciente: ${patient.name}\n• Profissional: ${a.prof_name}\n• Quando: ${quando}\n\nSe precisar remarcar ou cancelar, é só responder esta mensagem.`,
        a.id,
      ],
    );
    return {
      enviado: true,
      para: 'WhatsApp do cadastro (final ' + to.slice(-4) + ')',
      quando,
      profissional: a.prof_name,
    };
  }

  if (name === 'agendar_consulta') {
    const d = z
      .object({
        profissional_id: z.string().trim().min(2).max(160),
        data: z.iso.date(),
        hora: z.string().regex(/^\d{2}:\d{2}$/),
        duracao: z
          .number()
          .int()
          .refine((v) => v === 30 || v === 60),
        tipo: z.enum(['EVALUATION', 'SESSION']),
        semanas: z.number().int().min(1).max(12),
        adicional: z.boolean().default(false),
      })
      .strict()
      .parse(input);
    const patient = await patientOf(scope);
    const prof = await resolveProfessional(scope, d.profissional_id);
    if (!prof)
      throw new ApiError(
        422,
        'Profissional não disponível. Use um id devolvido por buscar_horarios.',
      );
    // Já tem consulta futura com este profissional: mudar de horário é remarcar, não agendar outra.
    if (!d.adicional) {
      const [existing] = await query(
        "SELECT id,starts_at FROM appointments WHERE tenant_id=$1 AND patient_id=$2 AND professional_id=$3 AND status='SCHEDULED' AND starts_at>now() ORDER BY starts_at LIMIT 1",
        [scope.tenantId, patient.id, prof.id],
      );
      if (existing)
        throw new ApiError(
          409,
          `O paciente já tem consulta com ${prof.name} em ${brDate(localDate(existing.starts_at, tz))} às ${localTime(existing.starts_at, tz)} (consulta_id ${existing.id}). Para mudar o horário chame remarcar_consulta com esse consulta_id. Só agende outra se a família pediu uma consulta a mais (adicional=true).`,
        );
    }
    // A recepção incluiria a especialidade no pedido do paciente ao receber o laudo; a IA faz o mesmo.
    if (!(patient.metadata?.specialties || []).includes(prof.specialty))
      await query(
        "UPDATE patients SET metadata=jsonb_set(metadata,'{specialties}',coalesce(metadata->'specialties','[]'::jsonb)||to_jsonb($3::text)),version=version+1 WHERE tenant_id=$1 AND id=$2",
        [scope.tenantId, patient.id, prof.specialty],
      );
    const rows = await createAppointments(ctx, {
      unit_id: scope.unitId,
      patient_id: patient.id,
      professional_id: prof.id,
      starts_at: zonedInstant(d.data, d.hora, tz).toISOString(),
      duration: d.duracao,
      occurrences: d.semanas,
      appointment_kind: d.tipo,
      conversation_id: scope.conversationId,
      reason: 'Agendado pela IA no WhatsApp, a pedido da família.',
      override_duration: true,
    });
    scope.knownProfessionalIds.add(prof.id);
    const quando = `${dias[weekdayOf(d.data)]}, ${brDate(d.data)} às ${d.hora}`;
    const aviso = await notifyProfessional(
      scope,
      prof as { name: string; metadata: any },
      `Olá, ${prof.name.split(' ')[0]}! Novo agendamento na sua agenda:\n\n• Paciente: ${patient.name}\n• Responsável: ${patient.guardian}\n• Quando: ${quando} (${d.duracao} min)${d.semanas > 1 ? `\n• Repete por ${d.semanas} semanas, mesmo dia e hora` : ''}\n• Tipo: ${d.tipo === 'EVALUATION' ? 'avaliação' : 'sessão'}\n\nAgendado pelo atendimento da clínica no WhatsApp.`,
      rows[0].id,
    );
    await query("UPDATE conversations SET stage='ACCEPTED' WHERE tenant_id=$1 AND id=$2", [
      scope.tenantId,
      scope.conversationId,
    ]);
    return {
      agendado: true,
      consulta_id: rows[0].id,
      profissional: prof.name,
      quando,
      ocorrencias: rows.length,
      aviso_ao_profissional: aviso,
      proximo_passo:
        'A reserva já está feita. Chame avisar_paciente com este consulta_id, confirme à família o dia, a hora e o nome do profissional e pergunte se ela quer ser avisada um dia antes (só então use programar_lembrete).',
    };
  }

  if (name === 'listar_consultas') {
    const patient = await patientOf(scope);
    const rows = await query(
      "SELECT a.id,a.starts_at,a.ends_at,p.name AS profissional,a.status FROM appointments a JOIN professionals p ON p.id=a.professional_id AND p.tenant_id=a.tenant_id WHERE a.tenant_id=$1 AND a.patient_id=$2 AND a.status='SCHEDULED' AND a.starts_at>now() ORDER BY a.starts_at LIMIT 12",
      [scope.tenantId, patient.id],
    );
    return {
      consultas: rows.map((a) => {
        const data = localDate(a.starts_at, tz);
        return {
          consulta_id: a.id,
          data,
          dia: dias[weekdayOf(data)],
          hora: localTime(a.starts_at, tz),
          profissional: a.profissional,
        };
      }),
    };
  }

  if (name === 'remarcar_consulta' || name === 'cancelar_consulta') {
    const patient = await patientOf(scope);
    const base = z.object({ consulta_id: z.uuid(), motivo: z.string().trim().min(3).max(500) });
    const d = (
      name === 'remarcar_consulta'
        ? base.extend({ data: z.iso.date(), hora: z.string().regex(/^\d{2}:\d{2}$/) })
        : base
    )
      .strict()
      .parse(input) as {
      consulta_id: string;
      motivo: string;
      data?: string;
      hora?: string;
    };
    const [a] = await query(
      "SELECT a.*,p.name AS prof_name,p.metadata AS prof_metadata FROM appointments a JOIN professionals p ON p.id=a.professional_id AND p.tenant_id=a.tenant_id WHERE a.tenant_id=$1 AND a.id=$2 AND a.patient_id=$3 AND a.status='SCHEDULED' AND a.starts_at>now()",
      [scope.tenantId, d.consulta_id, patient.id],
    );
    if (!a)
      throw new ApiError(
        422,
        'Consulta não encontrada entre as próximas deste paciente. Use listar_consultas.',
      );
    const antes = `${brDate(localDate(a.starts_at, tz))} às ${localTime(a.starts_at, tz)}`;
    const reason = `Pedido da família pelo WhatsApp: ${d.motivo}`.slice(0, 500);
    const prof = { name: a.prof_name, metadata: a.prof_metadata };
    if (name === 'cancelar_consulta') {
      await appointmentEvent(ctx, a.id, { version: a.version, action: 'cancel', reason });
      const aviso = await notifyProfessional(
        scope,
        prof,
        `Olá, ${prof.name.split(' ')[0]}! A consulta de ${patient.name} em ${antes} foi cancelada a pedido da família.\n\nMotivo: ${d.motivo}`,
        a.id,
      );
      return { cancelada: true, era: antes, aviso_ao_profissional: aviso };
    }
    await rescheduleAppointment(ctx, scope.unitId, {
      appointment_id: a.id,
      version: a.version,
      professional_id: a.professional_id,
      starts_at: zonedInstant(d.data!, d.hora!, tz).toISOString(),
      duration: Math.round(
        (new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60000,
      ),
      reason,
    });
    const depois = `${dias[weekdayOf(d.data!)]}, ${brDate(d.data!)} às ${d.hora}`;
    const aviso = await notifyProfessional(
      scope,
      prof,
      `Olá, ${prof.name.split(' ')[0]}! A consulta de ${patient.name} foi remarcada.\n\n• Antes: ${antes}\n• Agora: ${depois}\n\nMotivo: ${d.motivo}`,
      a.id,
    );
    return {
      remarcada: true,
      consulta_id: a.id,
      de: antes,
      para: depois,
      profissional: prof.name,
      aviso_ao_profissional: aviso,
      proximo_passo:
        'Chame avisar_paciente com este consulta_id (a nova data por escrito) e confirme à família; se ela tinha pedido lembrete, chame programar_lembrete para a nova data.',
    };
  }
  throw new ApiError(422, 'Ferramenta indisponível.');
}

/** Consultas futuras do paciente vinculado, para as instruções da IA (ela precisa saber o que já existe). */
export async function upcomingForPrompt(scope: ToolScope) {
  if (!scope.patientId) return 'nenhuma (paciente ainda não vinculado)';
  const tz = await unitTimezone(scope.tenantId, scope.unitId);
  const rows = await query(
    "SELECT a.id,a.starts_at,p.name FROM appointments a JOIN professionals p ON p.id=a.professional_id AND p.tenant_id=a.tenant_id WHERE a.tenant_id=$1 AND a.patient_id=$2 AND a.status='SCHEDULED' AND a.starts_at>now() ORDER BY a.starts_at LIMIT 8",
    [scope.tenantId, scope.patientId],
  );
  if (!rows.length) return 'nenhuma';
  return rows
    .map((a) => {
      const data = localDate(a.starts_at, tz);
      return `${dias[weekdayOf(data)]} ${brDate(data)} às ${localTime(a.starts_at, tz)} com ${a.name} (consulta_id ${a.id})`;
    })
    .join('; ');
}

/** Profissionais ativos da unidade, com id, para as instruções da IA. */
export async function professionalsForPrompt(scope: ToolScope) {
  const rows = await query(
    'SELECT id,name,specialty FROM professionals WHERE tenant_id=$1 AND unit_id=$2 AND active=true ORDER BY name LIMIT 60',
    [scope.tenantId, scope.unitId],
  );
  for (const p of rows) scope.knownProfessionalIds.add(p.id);
  return rows.map((p) => `${p.name} [${p.specialty}] id=${p.id}`).join('; ');
}
