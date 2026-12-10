import { ApiError } from './errors';
import { sectionAllowed, sectionInfo } from './navigation';

export type AccessLevel = 'read' | 'write';
export type AccountPermissions = Partial<Record<string, AccessLevel>>;

export function rolePermissionModules(role: string): string[] {
  return Object.keys(sectionInfo).filter(
    (section) => section !== 'perfil' && sectionAllowed(section, role),
  );
}

export function assertModuleAccess(
  ctx: { modulePermissions?: AccountPermissions },
  sections: string[],
  write: boolean,
) {
  const permissions = ctx.modulePermissions;
  if (permissions === undefined) return;
  if (
    !sections.some(
      (section) => permissions[section] === 'write' || (!write && permissions[section] === 'read'),
    )
  )
    throw new ApiError(
      403,
      write
        ? 'Você não tem permissão para alterar este módulo.'
        : 'Você não tem permissão para consultar este módulo.',
    );
}
