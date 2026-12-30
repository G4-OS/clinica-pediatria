'use client';
import { useEffect, useState } from 'react';
import { useWorkspaceContext } from '../templates/workspace-context';
import { useApi } from '@/hooks/use-api';
import { clinicianModules } from '@/lib/professional-access';
import { sectionInfo } from '@/lib/navigation';
import { fetchAll } from '@/lib/client';
import { fromLocalInput } from '@/lib/timezone';
import { viewTimezone } from '@/lib/view-timezone';
import type { Entity, Lookups } from '@/lib/types';
import { RecordActions, ProceduresButton } from './record-lifecycle';
import { payoutMode, payoutModes } from '@/lib/payout-mode';
import * as schemas from '@/lib/schemas';
import { post, patch } from '@/lib/client';
import { useNotices } from '@/stores/workspace';
import { Dialog } from '../molecules/dialog';
import { SchemaForm, type Field } from './schema-form';
import { z } from 'zod';
import { hoursLabel, weekdayNames } from '@/lib/clinic-rules';
import { useClinicRules } from '@/hooks/use-clinic-rules';
import { offsetLabel } from '@/lib/timezone';
const options = (list: Entity[]) => list.map((r) => ({ value: r.id, label: r.name }));
export function EntityEditor({
  resource,
  entity,
  preset,
  unitId,
  lookups,
  onClose,
  onSaved,
}: {
  resource: string;
  entity?: Entity;
  preset?: Record<string, any>;
  unitId: string;
  lookups: Lookups;
  onClose: () => void;
  onSaved: () => void;
}) {
  const add = useNotices((s) => s.add);
  const { meta } = useWorkspaceContext();
  const access = meta.user.modulePermissions;
  const editRates = !access || access.financeiro === 'write' || access.repasses === 'write';
  const [mode, setMode] = useState<string>(payoutMode(entity || {}));
  const [selectedUnit, setSelectedUnit] = useState<string>(entity?.unit_id || preset?.unit_id || unitId);
  const [otherRooms, setOtherRooms] = useState<{ unit: string; rooms: Entity[] }>({
    unit: '',
    rooms: [],
  });
  const [roomsError, setRoomsError] = useState('');
  const catalog = useApi<{ data: { code: string; name: string; offered: boolean }[] }>(
    resource === 'professionals' ? 'competencies' : null,
  );
  useEffect(() => {
    let current = true;
    setRoomsError('');
    if (resource === 'professionals' && selectedUnit !== unitId)
      fetchAll<Entity>('rooms?unit=' + selectedUnit)
        .then((r) => {
          if (current) setOtherRooms({ unit: selectedUnit, rooms: r.data });
        })
        .catch((e) => {
          if (current) setRoomsError(e.message);
        });
    return () => {
      current = false;
    };
  }, [resource, selectedUnit, unitId]);
  const rooms =
    selectedUnit === unitId
      ? lookups.rooms
      : otherRooms.unit === selectedUnit
        ? otherRooms.rooms
        : [];
  const rules = useClinicRules(resource === 'professionals' ? selectedUnit : unitId);
  // Dias da semana em que a unidade abre (segunda primeiro), para as listas de dias.
  const openDays = [1, 2, 3, 4, 5, 6, 0]
    .filter((d) => rules.business_hours[d])
    .map((d) => ({
      value: String(d),
      label: weekdayNames[d][0].toUpperCase() + weekdayNames[d].slice(1),
    }));
  const specialtyOptions = schemas.specialtyOptions().map(([value, label]) => ({ value, label }));
  let schema: z.ZodType = schemas.patientSchema,
    fields: Field[] = [],
    defaults: Record<string, any> = {},
    title = '';
  if (resource === 'patients') {
    schema = schemas.patientSchema;
    title = 'paciente';
    fields = [
      { name: 'name', label: 'Nome completo' },
      { name: 'birth_date', label: 'Nascimento', type: 'date' },
      { name: 'guardian', label: 'Responsável' },
      { name: 'phone', label: 'Telefone' },
      {
        name: 'insurer_id',
        label: 'Convênio',
        type: 'select',
        options: options(
          lookups.insurers.filter((i: any) => i.active !== false || i.id === entity?.insurer_id),
        ),
      },
      { name: 'card_number', label: 'Carteirinha' },
      {
        name: 'cpf',
        label: 'CPF do paciente',
        hint: 'Identifica o paciente mesmo quando a carteirinha muda.',
      },
      {
        name: 'company',
        label: 'Empresa do plano (planos empresariais)',
        hint: 'Permite localizar todos os pacientes vinculados a uma empresa.',
      },
      { name: 'metadata.order_expires', label: 'Validade do pedido', type: 'date' },
      {
        name: 'metadata.specialties',
        label: 'Especialidades do pedido',
        type: 'multiselect',
        options: specialtyOptions,
      },
      { name: 'metadata.order_issued', label: 'Data de emissão do pedido', type: 'date' },
      {
        name: 'metadata.authorized_total',
        label: 'Quantidade total autorizada (0 = não informada)',
        type: 'number',
      },
      { name: 'metadata.interventions', label: 'Intervenções solicitadas', type: 'tags' },
      { name: 'metadata.demands', label: 'Demandas / observações do pedido', type: 'tags' },
      {
        name: 'metadata.preferred_days',
        label: 'Dias preferidos',
        type: 'multiselect',
        options: openDays,
      },
      {
        name: 'metadata.preferred_period',
        label: 'Período preferido',
        type: 'select',
        options: [
          { value: 'ANY', label: 'Qualquer período' },
          { value: 'MORNING', label: 'Manhã' },
          { value: 'AFTERNOON', label: 'Tarde' },
        ],
      },
      { name: 'metadata.coparticipation', label: 'Paciente paga coparticipação', type: 'checkbox' },
      {
        name: 'metadata.biometric_required',
        label: 'Exige confirmação biométrica presencial',
        type: 'checkbox',
      },
      ...specialtyOptions.map((o) => ({
        name: 'metadata.fixed_professionals.' + o.value,
        label: 'Profissional fixo · ' + o.label,
        type: 'select' as const,
        options: lookups.professionals
          .filter((p) => p.active && p.specialty === o.value)
          .map((p) => ({ value: p.id, label: p.name })),
      })),
      ...specialtyOptions.map((o) => ({
        name: 'metadata.weekly_limits.' + o.value,
        label: 'Limite semanal · ' + o.label,
        type: 'number' as const,
        hint: '0 = quantitativo não informado.',
      })),
    ];
    defaults = {
      unit_id: unitId,
      name: entity?.name || '',
      birth_date: entity?.birth_date?.slice(0, 10) || '',
      guardian: entity?.guardian || '',
      phone: entity?.phone || '',
      insurer_id: entity?.insurer_id || '',
      card_number: entity?.card_number || '',
      metadata: {
        ...entity?.metadata,
        weekly_limits: entity?.metadata?.weekly_limits || {},
        preferred_period: entity?.metadata?.preferred_period || 'ANY',
        specialties: entity?.metadata?.specialties || [],
        order_expires: entity?.metadata?.order_expires || '',
      },
    };
  }
  if (resource === 'professionals') {
    schema = z.preprocess((value) => {
      const { payout_mode, ...data } = value as Record<string, any>;
      if (!editRates) return { ...data, hourly_rate: 0 };
      return payout_mode && payout_mode !== 'HOURLY'
        ? {
            ...data,
            hourly_rate: 0,
            monthly_rate: payout_mode === 'SESSION' ? null : data.monthly_rate ?? 0,
            session_rate: payout_mode === 'MONTHLY' ? null : data.session_rate ?? 0,
            metadata: { ...data.metadata, session_rate_30: 0 },
          }
        : { ...data, monthly_rate: null, session_rate: null };
    }, schemas.professionalSchema);
    title = 'profissional';
    fields = [
      {
        name: 'name',
        label: 'Nome completo',
        heading: 'Dados cadastrais',
        readOnly: !!preset?.source_agenda_id,
        normalize: schemas.registryText,
      },
      { name: 'registration.tax_id', label: 'CPF ou CNPJ' },
      { name: 'registration.email', label: 'E-mail profissional', type: 'email' },
      { name: 'registration.company', label: 'Nome da empresa', normalize: schemas.registryText },
      {
        name: 'registration.council',
        label: 'Conselho de classe e número de registro',
        normalize: schemas.registryText,
      },
      { name: 'registration.admission', label: 'Data de admissão', type: 'date' },
      {
        name: 'registration.termination',
        label: 'Data de desligamento',
        type: 'date',
        readOnly: entity?.active !== false,
        hint:
          entity?.active !== false ? 'Preenchida ao desligar o profissional na ficha.' : undefined,
      },
      {
        name: 'unit_id',
        label: 'Unidade de atendimento desta agenda',
        hint: 'A sala, os dias e os horários deste cadastro valem para a unidade selecionada.',
        heading: 'Atuação profissional',
        type: 'select',
        options: meta.units
          .filter((u) =>
            preset?.source_agenda_id ? u.id === preset.unit_id : !entity || entity.unit_id === u.id,
          )
          .map((u) => ({ value: u.id, label: u.name })),
        changed: setSelectedUnit,
        clearOnChange: ['room_id'],
      },
      { name: 'specialty', label: 'Especialidade', type: 'select', options: specialtyOptions },
      {
        name: 'room_id',
        label: 'Sala',
        type: 'select',
        options: options(rooms.filter((r: any) => r.active !== false || r.id === entity?.room_id)),
      },
      {
        name: 'contract',
        label: 'Vínculo',
        type: 'select',
        options: [
          { value: 'PJ', label: 'Pessoa jurídica' },
          { value: 'CLT', label: 'CLT' },
        ],
      },
      {
        name: 'payout_mode',
        label: 'Modalidade de repasse',
        type: 'select',
        options: Object.entries(payoutModes).map(([value, label]) => ({ value, label })),
        changed: setMode,
      },
      {
        name: 'monthly_rate',
        label: 'Repasse fixo mensal (R$)',
        type: 'number',
        step: '0.01',
        hint: 'Pago uma vez por competência do PJ, inclusive quando atende em várias unidades. Cadastre o fixo na unidade responsável pelo pagamento.',
      },
      {
        name: 'session_rate',
        label: 'Repasse variável por sessão (R$)',
        type: 'number',
        step: '0.01',
        hint: 'Valor por atendimento elegível, independentemente da duração da sessão.',
      },
      { name: 'hourly_rate', label: 'Repasse por hora (R$)', type: 'number', step: '0.01' },
      {
        name: 'metadata.session_rate_30',
        label: 'Repasse por sessão de 30 min (R$)',
        type: 'number',
        step: '0.01',
        hint: '0 = metade do valor por hora.',
      },
      {
        name: 'competencies',
        label: 'Subespecialidades e competências',
        type: 'multiselect',
        options: [
          ...new Map<string, string>([
            ...(entity?.competencies || []).map((v: string) => [v, v]),
            ...(catalog.data?.data || [])
              .filter((c) => c.offered || entity?.competencies?.includes(c.code))
              .map((c) => [c.code, c.name]),
          ]).entries(),
        ].map(([value, label]) => ({ value, label })),
        hint: 'Cadastre as terapias em Configurações → Subespecialidades e competências.',
      },
      { name: 'metadata.min_age', label: 'Idade mínima atendida (anos)', type: 'number' },
      { name: 'metadata.max_age', label: 'Idade máxima atendida (anos)', type: 'number' },
      {
        name: 'metadata.work_days',
        label: 'Dias de atendimento',
        type: 'multiselect',
        options: openDays,
      },
      {
        name: 'metadata.work_hours',
        label: 'Horário próprio por dia',
        type: 'week-hours',
        hint:
          'Marque só os dias com horário diferente do expediente da unidade (' +
          hoursLabel(rules.business_hours[1]) +
          ' na segunda).',
      },
      {
        name: 'metadata.whatsapp',
        label: 'WhatsApp do profissional',
        hint: 'Com DDI e DDD, ex.: +55 11 91234-5678. A IA avisa por aqui quando agenda, remarca ou cancela.',
      },
      { name: 'metadata.assistant_names', label: 'Assistentes terapêuticas da sala', type: 'tags' },
      {
        name: 'registration.modules',
        label: 'Módulos liberados no G4',
        heading: 'Permissões de acesso',
        type: 'multiselect',
        options: clinicianModules.map((value) => ({ value, label: sectionInfo[value].title })),
        hint: 'Aplicado à conta clínica vinculada em Usuários e acessos. Meu perfil fica disponível para a gestão da conta.',
      },
      {
        name: 'registration.systems',
        label: 'Sistemas externos autorizados',
        type: 'tags',
        hint: 'Separe os nomes por vírgula. O provisionamento de contas é feito em cada sistema externo.',
      },
    ];
    fields = fields.filter((f) => {
      if (f.name === 'payout_mode') return editRates;
      if (f.name === 'monthly_rate') return editRates && (mode === 'MONTHLY' || mode === 'COMBINED');
      if (f.name === 'session_rate') return editRates && (mode === 'SESSION' || mode === 'COMBINED');
      if (['hourly_rate','metadata.session_rate_30'].includes(f.name)) return editRates && mode === 'HOURLY';
      return true;
    });
    if (access && access.usuarios !== 'write')
      fields = fields.filter(
        (field) => field.name !== 'registration.modules' && field.name !== 'registration.systems',
      );
    defaults = {
      unit_id: entity?.unit_id || unitId,
      name: entity?.name || '',
      specialty: entity?.specialty || '',
      room_id: entity?.room_id || '',
      registration: {
        modules: [...clinicianModules],
        systems: [],
        termination: '',
        ...entity?.registration,
      },
      contract: entity?.contract || 'PJ',
      payout_mode: payoutMode(entity || {}),
      session_rate: entity?.session_rate ?? undefined,
      monthly_rate: entity?.monthly_rate != null ? Number(entity.monthly_rate) : undefined,
      hourly_rate: editRates ? (entity?.hourly_rate ?? '') : 0,
      competencies: entity?.competencies || [],
      metadata: {
        session_rate_30: 0,
        min_age: 0,
        max_age: 18,
        work_days: openDays.map((d) => Number(d.value)),
        assistant_names: [],
        ...entity?.metadata,
      },
    };
  }
  if (resource === 'appointments') {
    schema = schemas.appointmentSchema;
    title = 'agendamento';
    fields = [
      {
        name: 'patient_id',
        label: 'Paciente',
        type: 'directory',
        directoryKind: 'patients',
        unitId,
        hint: 'Digite o nome do paciente ou do responsável.',
      },
      {
        name: 'professional_id',
        label: 'Profissional',
        type: 'directory',
        directoryKind: 'professionals',
        unitId,
        hint: 'Digite o nome ou a especialidade.',
      },
      {
        name: 'specialty',
        label: 'Especialidade do atendimento',
        type: 'professional-specialty',
        unitId,
      },
      {
        name: 'local_start',
        label: 'Data e hora (horário da unidade)',
        type: 'datetime-local',
        hint:
          'Fuso ' +
          offsetLabel(rules.timezone) +
          '. Expediente: ' +
          [1, 2, 3, 4, 5, 6, 0]
            .filter((d) => rules.business_hours[d])
            .map((d) => weekdayNames[d].slice(0, 3) + ' ' + hoursLabel(rules.business_hours[d]))
            .join(' · ') +
          '.',
      },
      {
        name: 'duration',
        label: 'Duração (minutos)',
        type: 'number',
        step: '1',
        hint:
          'De 15 a ' +
          rules.max_clinic_duration +
          ' minutos. Para exceções ao contrato, informe a justificativa.',
      },
      {
        name: 'occurrences',
        label: 'Ocorrências semanais',
        type: 'number',
        hint: '1 a 12. A série inteira será validada antes de salvar.',
      },
      {
        name: 'appointment_kind',
        label: 'Tipo de atendimento',
        type: 'select',
        options: [
          { value: 'SESSION', label: 'Sessão' },
          { value: 'EVALUATION', label: 'Avaliação' },
          { value: 'REPLACEMENT', label: 'Reposição' },
          { value: 'ANTICIPATION', label: 'Antecipação' },
        ],
      },
      {
        name: 'override_duration',
        label: 'Duração excepcional justificada (risco de glosa)',
        type: 'checkbox',
      },
      { name: 'reason', label: 'Justificativa de encaixe / exceção', type: 'textarea' },
    ];
    schema = schemas.appointmentSchema
      .omit({ starts_at: true })
      .extend({ local_start: z.string().min(16) })
      .transform(({ local_start, ...v }) => ({
        ...v,
        starts_at: fromLocalInput(local_start, viewTimezone()).toISOString(),
      }));
    defaults = {
      unit_id: unitId,
      patient_id: '',
      professional_id: '',
      specialty: '',
      duration: Math.min(60, rules.max_clinic_duration),
      occurrences: 1,
      appointment_kind: 'SESSION',
      override_duration: false,
      reason: '',
      local_start: '',
    };
  }
  if (resource === 'ledger') {
    schema = schemas.ledgerSchema;
    title = 'lançamento';
    fields = [
      { name: 'description', label: 'Descrição' },
      {
        name: 'kind',
        label: 'Tipo',
        type: 'select',
        options: [
          { value: 'INCOME', label: 'A receber' },
          { value: 'EXPENSE', label: 'A pagar' },
        ],
      },
      { name: 'amount', label: 'Valor (R$)', type: 'number', step: '0.01' },
      { name: 'due_date', label: 'Vencimento', type: 'date' },
      {
        name: 'category',
        label: 'Categoria',
        type: 'select',
        options: [
          'Convênios',
          'Particular',
          'Estrutura',
          'Materiais',
          'Pessoal',
          'Repasse PJ',
          'Outros',
        ].map((value) => ({ value, label: value })),
      },
      {
        name: 'counterparty_ref',
        label: 'Cliente / fornecedor / favorecido',
        type: 'directory',
        directoryKind: 'counterparties',
        unitId,
        hint: 'Selecione um cadastro existente. O nome será preenchido pelo servidor.',
      },
    ];
    defaults = {
      unit_id: unitId,
      kind: 'INCOME',
      amount: '',
      due_date: new Date().toLocaleDateString('sv-SE'),
      description: '',
      category: 'Outros',
      counterparty: '',
      counterparty_ref: '',
    };
  }
  if (resource === 'inventory') {
    schema = schemas.inventorySchema;
    title = 'material';
    // Na edição a quantidade não aparece: o saldo só muda por entrada/saída (fica registrado).
    fields = [
      { name: 'name', label: 'Material' },
      ...(entity
        ? []
        : [{ name: 'quantity', label: 'Quantidade inicial', type: 'number' } as const]),
      { name: 'minimum', label: 'Estoque mínimo', type: 'number' },
    ];
    defaults = {
      unit_id: entity?.unit_id || unitId,
      name: entity?.name || '',
      quantity: entity?.quantity ?? 0,
      minimum: entity?.minimum ?? 5,
    };
  }
  if (resource === 'agents') {
    schema = schemas.agentSchema;
    title = 'agente';
    fields = [
      { name: 'name', label: 'Nome' },
      {
        name: 'specialty',
        label: 'Responsabilidade / fila',
        type: 'select',
        options: [
          { value: 'triagem', label: 'Acolhimento e triagem' },
          { value: 'agenda', label: 'Agenda' },
          { value: 'convenios', label: 'Convênios e documentos' },
          { value: 'guias', label: 'Guias e autorizações' },
          { value: 'auditoria', label: 'Auditoria' },
          { value: 'retorno', label: 'Relacionamento e retorno' },
        ],
      },
      { name: 'instructions', label: 'Instruções', type: 'textarea' },
      { name: 'knowledge', label: 'Base de conhecimento', type: 'textarea' },
      { name: 'confidence_threshold', label: 'Confiança mínima (%)', type: 'number' },
      { name: 'enabled', label: 'Habilitado na configuração', type: 'checkbox' },
      { name: 'use_scenarios', label: 'Usar cenários da clínica', type: 'checkbox' },
    ];
    defaults = entity
      ? Object.fromEntries(
          [
            'name',
            'specialty',
            'instructions',
            'knowledge',
            'confidence_threshold',
            'enabled',
            'use_scenarios',
          ].map((k) => [k, entity[k]]),
        )
      : {
          name: '',
          specialty: 'triagem',
          instructions: 'Acolha a família e encaminhe a solicitação para revisão humana.',
          knowledge: 'Utilize apenas informações cadastradas e confirmadas pela clínica.',
          confidence_threshold: 80,
          enabled: true,
          use_scenarios: false,
        };
  }
  if (resource === 'rooms') {
    schema = schemas.roomSchema;
    title = 'sala';
    fields = [
      { name: 'name', label: 'Nome da sala' },
      {
        name: 'capacity',
        label: 'Capacidade simultânea',
        type: 'number',
        hint: 'Salas ABA podem receber mais de um paciente; assistentes não ganham acesso próprio.',
      },
    ];
    defaults = { unit_id: unitId, name: entity?.name || '', capacity: entity?.capacity || 1 };
  }
  if (resource === 'conversations') {
    schema = z.object({
      unit_id: schemas.uuid,
      patient_id: schemas.uuid,
      summary: z.string().max(1000),
    });
    title = 'conversa';
    fields = [
      {
        name: 'patient_id',
        label: 'Paciente / responsável',
        type: 'directory',
        directoryKind: 'patients',
        unitId,
      },
      { name: 'summary', label: 'Resumo da demanda', type: 'textarea' },
    ];
    defaults = { unit_id: unitId, patient_id: '', summary: '' };
  }
  if (resource === 'insurers') {
    schema = schemas.insurerSchema;
    title = 'convênio';
    fields = [
      { name: 'name', label: 'Operadora / plano' },
      { name: 'rules.duration', label: 'Duração contratual (min)', type: 'number' },
      { name: 'rules.session_value', label: 'Valor contratado (R$)', type: 'number' },
      { name: 'rules.token_required', label: 'Exige token / autorização', type: 'checkbox' },
      { name: 'rules.signature_required', label: 'Exige guia assinada', type: 'checkbox' },
      { name: 'rules.documents', label: 'Documentos obrigatórios', type: 'tags' },
      { name: 'rules.notes', label: 'Observações contratuais', type: 'textarea' },
      {
        name: 'rules.authorization_type',
        label: 'Como a operadora autoriza',
        type: 'select',
        options: [
          { value: 'TOKEN', label: 'Token por sessão' },
          { value: 'GUIDE', label: 'Guia assinada' },
          { value: 'QUOTA', label: 'Cota / autorização prévia' },
          { value: 'PRIVATE', label: 'Particular' },
        ],
      },
      { name: 'rules.tokens_per_session', label: 'Tokens por sessão', type: 'number' },
      {
        name: 'rules.tokens_per_30',
        label: 'Tokens a cada 30 minutos (0 = usar por sessão)',
        type: 'number',
      },
      {
        name: 'rules.token_minutes_before',
        label: 'Solicitar token quantos minutos antes',
        type: 'number',
      },
      { name: 'rules.co_payment', label: 'Coparticipação (%)', type: 'number' },
      { name: 'rules.contract_end', label: 'Fim do contrato com a operadora', type: 'date' },
      {
        name: 'rules.authorized_sessions',
        label: 'Quantidade de sessões autorizadas (0 = conferir pedido)',
        type: 'number',
      },
      { name: 'rules.procedure_code', label: 'Código do procedimento contratado' },
      { name: 'rules.ans_registry', label: 'Registro ANS da operadora' },
      {
        name: 'change_reason',
        label: 'Justificativa da mudança de regra',
        type: 'textarea',
        hint: 'Obrigatória ao editar regras existentes.',
      },
    ];
    schema = schemas.insurerSchema.extend({
      change_reason: entity ? z.string().min(10) : z.string().optional(),
      rules: schemas.insurerSchema.shape.rules.extend({
        duration: z.coerce.number().int().min(15).max(180),
        session_value: z.preprocess(
          (v) => (v === '' ? undefined : v),
          z.coerce.number({ error: 'Informe o valor da sessão.' }).min(0),
        ),
      }),
    });
    defaults = {
      name: entity?.name || '',
      change_reason: '',
      rules: {
        duration: 60,
        session_value: '',
        token_required: false,
        signature_required: false,
        documents: ['Pedido médico'],
        notes: '',
        tokens_per_session: 1,
        tokens_per_30: 0,
        token_minutes_before: 30,
        co_payment: 0,
        authorized_sessions: 0,
        procedure_code: '',
        ans_registry: '',
        ...entity?.rules,
        authorization_type:
          entity?.rules?.authorization_type ||
          (entity?.rules?.token_required
            ? 'TOKEN'
            : entity?.rules?.signature_required
              ? 'GUIDE'
              : 'QUOTA'),
      },
    };
  }
  return (
    <Dialog title={(entity ? 'Editar ' : 'Cadastrar ') + title} onClose={onClose} wide>
      {(roomsError || catalog.error) && (
        <p className="error-banner" role="alert">
          {roomsError || catalog.error}
        </p>
      )}
      <SchemaForm
        schema={schema}
        fields={fields}
        defaults={{
          ...defaults,
          ...Object.fromEntries(
            Object.entries(preset || {}).filter(([key]) => key !== 'proposal_conversation' && key !== 'source_agenda_id'),
          ),
        }}
        label={
          entity
            ? 'Salvar alterações'
            : preset?.proposal_conversation
              ? 'Preparar proposta para a família'
              : 'Cadastrar'
        }
        onSubmit={async (data) => {
          const { change_reason, ...record } = data;
          if (resource === 'professionals' && entity && !editRates) {
            delete record.hourly_rate;
            delete record.monthly_rate;
            delete record.session_rate;
            delete record.metadata.session_rate_30;
          }
          if (entity)
            await patch(resource + '/' + entity.id, {
              version: entity.version,
              data: record,
              ...(change_reason ? { reason: change_reason } : {}),
            });
          else if (resource === 'appointments' && preset?.proposal_conversation) {
            const appointments = Array.from({ length: record.occurrences || 1 }, (_, i) => ({
              professional_id: record.professional_id,
              starts_at: new Date(
                new Date(record.starts_at).getTime() + i * 7 * 86400000,
              ).toISOString(),
              duration: record.duration,
            }));
            await post('operations', {
              operation: 'PROPOSAL_CREATE',
              unit_id: unitId,
              conversation_id: preset.proposal_conversation,
              request_id: crypto.randomUUID(),
              patient_id: record.patient_id,
              appointments,
            });
          } else
            await post(
              resource,
              preset?.source_agenda_id
                ? { ...record, source_agenda_id: preset.source_agenda_id }
                : record,
            );
          add(
            preset?.proposal_conversation
              ? 'Proposta preparada. Registre o aceite e aprove em WhatsApp → Propostas.'
              : 'Registro salvo.',
          );
          onSaved();
          onClose();
        }}
      />
      {entity && (resource === 'insurers' || resource === 'rooms') && (
        <div className="record-admin">
          {resource === 'insurers' && <ProceduresButton insurer={entity} canManage />}
          <RecordActions
            resource={resource}
            entity={entity}
            role="ADMIN"
            onChanged={() => {
              onSaved();
              onClose();
            }}
          />
        </div>
      )}
    </Dialog>
  );
}
