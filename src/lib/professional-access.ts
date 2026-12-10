export const clinicianModules = [
  'inicio',
  'encaminhamentos',
  'agenda',
  'pacientes',
  'profissionais',
  'repasses',
] as const;
export type ClinicianModule = (typeof clinicianModules)[number];

// Shared reference lists are needed by more than one screen. Detail and write routes
// keep their own module and the usual role, unit and patient checks.
export function clinicianRequestAllowed(
  modules: ClinicianModule[],
  pathname: string,
  method: string,
  kind: string | null,
) {
  const [, , resource, id, action] = pathname.split('/');
  const has = (...allowed: ClinicianModule[]) => allowed.some((m) => modules.includes(m));
  if (['profile', 'meta', 'auth'].includes(resource)) return true;
  if (resource === 'records' && method === 'GET') {
    if (id === 'patients') return has('pacientes');
    if (id === 'professionals') return has('profissionais');
  }
  if (resource === 'dashboard' || resource === 'navigation') return has('inicio');
  if (resource === 'appointments' || resource === 'waitlist' || resource === 'rooms')
    return has('agenda');
  if (resource === 'professionals') {
    if (action?.startsWith('payout')) return has('repasses');
    if (!id && method === 'GET') return has('agenda', 'profissionais');
    return has('profissionais');
  }
  if (resource === 'professional-profiles' || resource === 'competencies')
    return has('profissionais');
  if (['patients', 'clinical', 'models', 'insurers', 'operations'].includes(resource))
    return has('pacientes');
  if (resource === 'documents') return has('pacientes', 'profissionais');
  if (resource === 'payouts') return has('repasses');
  if (resource === 'referrals' || resource === 'referral-plans') return has('encaminhamentos');
  if (resource === 'directory' && kind === 'professionals')
    return has('encaminhamentos', 'profissionais', 'agenda');
  if (resource === 'directory' && (!kind || kind === 'patients')) return has('pacientes');
  return false;
}
