import { ApiError } from './errors';
import { assertModuleAccess, type AccountPermissions } from './account-permissions';

type Scope = { modulePermissions?: AccountPermissions; allUnits?: boolean };

export function assertClinicScope(ctx: Scope) {
  if (ctx.allUnits === false)
    throw new ApiError(
      403,
      'Esta operação afeta toda a clínica e exige acesso a todas as unidades.',
    );
}

export function canReadModule(ctx: Scope, section: string) {
  return (
    ctx.modulePermissions === undefined ||
    ctx.modulePermissions[section] === 'read' ||
    ctx.modulePermissions[section] === 'write'
  );
}

export function canAccessProfessionalFinance(ctx: Scope, write = false) {
  if (!ctx.modulePermissions) return true;
  return ['financeiro', 'repasses'].some(
    (section) =>
      ctx.modulePermissions?.[section] === 'write' ||
      (!write && ctx.modulePermissions?.[section] === 'read'),
  );
}

export function restrictProfessionalFields(ctx: Scope, row: Record<string, any>) {
  if (!canAccessProfessionalFinance(ctx)) {
    delete row.hourly_rate;
    delete row.monthly_rate;
    delete row.session_rate;
    if (row.metadata) {
      delete row.metadata.session_rate_30;
      delete row.metadata.pj_documents_confirmed;
      delete row.metadata.pj_documents_evidence;
    }
  }
  if (!canReadModule(ctx, 'pacientes')) {
    if ('transfers' in row) row.transfers = [];
    delete row.caseload_count;
  }
  if (!canReadModule(ctx, 'agenda')) delete row.future_sessions;
  return row;
}

const resourceSections: Record<string, string[]> = {
  dashboard: ['inicio'],
  appointments: ['agenda'],
  availability: ['buscar-horarios'],
  waitlist: ['agenda'],
  patients: ['pacientes'],
  clinical: ['pacientes'],
  professionals: ['profissionais'],
  'professional-profiles': ['profissionais'],
  competencies: ['profissionais', 'configuracoes'],
  rooms: ['configuracoes'],
  insurers: ['configuracoes'],
  procedures: ['configuracoes'],
  models: ['configuracoes'],
  agents: ['agentes'],
  sandbox: ['atendimento'],
  scenarios: ['agentes'],
  conversations: ['atendimento'],
  'conversation-proposals': ['atendimento'],
  'team-queue': ['atendimento'],
  referrals: ['encaminhamentos'],
  'referral-plans': ['encaminhamentos'],
  guides: ['guias'],
  'signature-links': ['guias'],
  billing: ['auditoria'],
  payouts: ['repasses'],
  ledger: ['financeiro'],
  inventory: ['financeiro'],
  audit: ['auditoria-log'],
  email: ['integracoes'],
  whatsapp: ['integracoes'],
  settings: ['configuracoes'],
  registry: ['configuracoes'],
  users: ['usuarios'],
  permissions: ['usuarios'],
};
const referenceLists: Record<string, string[]> = {
  professionals: [
    'profissionais',
    'pacientes',
    'atendimento',
    'agenda',
    'encaminhamentos',
    'buscar-horarios',
    'usuarios',
  ],
  rooms: ['configuracoes', 'agenda', 'profissionais', 'buscar-horarios'],
  insurers: [
    'configuracoes',
    'pacientes',
    'profissionais',
    'agenda',
    'buscar-horarios',
    'auditoria',
  ],
  models: ['configuracoes', 'pacientes'],
};
const directorySections: Record<string, string[]> = {
  patients: ['pacientes', 'agenda', 'buscar-horarios', 'encaminhamentos', 'atendimento'],
  users: ['atendimento'],
  queues: ['atendimento'],
  professionals: referenceLists.professionals,
  counterparties: ['financeiro'],
};
const actionSections: Record<string, string[]> = {
  archive: ['agentes', 'configuracoes'],
  'restore-version': ['agentes', 'configuracoes'],
  'ledger-cancel': ['financeiro'],
  'absence-cancel': ['agenda'],
  'waitlist-update': ['agenda'],
  'batch-cancel': ['auditoria'],
  'batch-remove-item': ['auditoria'],
  'adjustment-reverse': ['repasses'],
  'referral-create': ['encaminhamentos'],
  'referral-item-edit': ['encaminhamentos'],
};
const operationSections: Record<string, string> = {
  PROPOSAL_CREATE: 'atendimento',
  PROPOSAL_DECIDE: 'atendimento',
  CONVERSATION_CONTROL: 'atendimento',
  RESERVE_SEQUENCE: 'agenda',
  PREPARE_AUTOMATIONS: 'configuracoes',
  RESCHEDULE: 'agenda',
  PROF_ABSENCE: 'agenda',
  PROF_TRANSFER: 'profissionais',
  REQUEST_SENT: 'atendimento',
  CONTACT_RESPONSE: 'atendimento',
  TOKEN_VALIDATE: 'guias',
  CONTEST: 'guias',
  RESOLVE_CONTEST: 'guias',
  BATCH_CREATE: 'auditoria',
  BATCH_SENT: 'auditoria',
  RETURN_IMPORT: 'auditoria',
  WAITLIST_ADD: 'agenda',
  WAITLIST_OFFER: 'agenda',
  WAITLIST_CANCEL: 'agenda',
  SETTINGS_SAVE: 'configuracoes',
  UNIT_HOURS_SAVE: 'configuracoes',
  PROF_CERTIFY: 'profissionais',
  PJ_DOCUMENTS: 'profissionais',
  ASSESSMENT_START: 'pacientes',
  ASSESSMENT_PROGRESS: 'pacientes',
};
export function requestKindSections(kind: string): string[] {
  if (['SIGNATURE', 'TOKEN'].includes(kind)) return ['guias'];
  if (kind === 'EVOLUTION') return ['auditoria'];
  if (kind === 'PAYOUT') return ['repasses'];
  if (kind === 'WAITLIST') return ['agenda'];
  return ['atendimento'];
}
export function assertOperationPermissions(ctx: Scope, operation: string, kind: string) {
  if (operation === 'SETTINGS_SAVE') assertClinicScope(ctx);
  if (operation === 'REQUEST_SENT') return; // Refined after loading the request and its kind.
  assertModuleAccess(
    ctx,
    operation === 'REQUEST' ? requestKindSections(kind) : [operationSections[operation]],
    true,
  );
}
export function documentSection(patient: unknown, professional: unknown) {
  return patient ? 'pacientes' : professional ? 'profissionais' : 'financeiro';
}
export function assertRequestPermissions(
  ctx: Scope,
  pathname: string,
  method: string,
  params: URLSearchParams,
) {
  const [, api, resource, id, action] = pathname.split('/');
  if (api !== 'api') return;
  const write = !['HEAD', 'GET', 'OPTIONS'].includes(method);
  if (['auth', 'meta', 'profile', 'navigation'].includes(resource)) return;
  const globalResources = ['agents', 'scenarios', 'models', 'insurers', 'procedures'];
  if (
    resource === 'email' ||
    resource === 'desk-core' ||
    (globalResources.includes(resource) && write) ||
    (resource === 'registry' && write && ['specialties', 'competencies'].includes(id)) ||
    (resource === 'records' && write && globalResources.includes(id)) ||
    (resource === 'actions' && ['archive', 'restore-version'].includes(id))
  )
    assertClinicScope(ctx);
  if (!ctx.modulePermissions) return;
  if (resource === 'operations' || resource === 'documents' || (resource === 'import' && write))
    return; // Payload/record checked by service.
  let sections = resourceSections[resource] || [];
  let modifying = write;
  if (resource === 'directory')
    sections = directorySections[params.get('kind') || 'patients'] || [];
  if (resource === 'records')
    sections =
      id === 'documents'
        ? ['pacientes', 'profissionais', 'financeiro']
        : resourceSections[id] || [];
  if (resource === 'actions') sections = actionSections[id] || [];
  if (resource === 'import') sections = resourceSections[params.get('kind') || ''] || [];
  if (resource === 'requests')
    sections = ['atendimento', 'guias', 'agenda', 'auditoria', 'repasses'];
  if (resource === 'desk-core') {
    sections =
      id === 'status' ? ['agentes', 'integracoes'] : id === 'sync' ? ['integracoes'] : ['agentes'];
    if (id === 'conhecimento' && action === 'perguntar') modifying = false;
  }
  if (resource === 'whatsapp' && id === 'conversations') sections = ['atendimento'];
  if (resource === 'whatsapp' && !write && !id) sections = ['integracoes', 'atendimento'];
  if (resource === 'professionals' && action?.startsWith('payout')) sections = ['repasses'];
  if (resource === 'appointments' && action === 'events') return; // Event type determines the section.
  if (!write && !id && referenceLists[resource]) sections = referenceLists[resource];
  if (!write && resource === 'registry' && id === 'queues')
    sections = ['atendimento', 'configuracoes'];
  if (!write && resource === 'insurers' && id)
    sections = ['configuracoes', 'buscar-horarios', 'pacientes'];
  assertModuleAccess(ctx, Array.isArray(sections) ? sections : [], modifying);
}
