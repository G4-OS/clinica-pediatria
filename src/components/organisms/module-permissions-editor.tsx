'use client';
import type { AccountPermissions } from '@/lib/account-permissions';
import { navigation, sectionInfo } from '@/lib/navigation';
import { Button } from '../atoms/button';

export type ModuleLevels = AccountPermissions;
type Props = {
  modules: string[];
  value: ModuleLevels | null;
  ceiling?: ModuleLevels | null;
  locked: boolean;
  onChange: (value: ModuleLevels | null) => void;
};

export function ModulePermissionsEditor({ modules, value, ceiling, locked, onChange }: Props) {
  const custom = value !== null;
  const count = modules.filter((key) => !custom || value[key]).length;
  function update(key: string, level: string) {
    const next = { ...value };
    if (level === 'read' || level === 'write') next[key] = level;
    else delete next[key];
    onChange(next);
  }
  return (
    <section className="permissions-editor" aria-label="Permissões por módulo">
      <div className="actions between">
        <div>
          <h3>Permissões por módulo</h3>
          <small>
            {count} de {modules.length} módulos liberados
          </small>
        </div>
        {!locked && (!custom || !ceiling) && (
          <Button
            variant="secondary"
            onClick={() =>
              onChange(
                custom
                  ? null
                  : Object.fromEntries(
                      modules
                        .filter((key) => !ceiling || ceiling[key])
                        .map((key) => [key, ceiling?.[key] || 'write']),
                    ),
              )
            }
          >
            {custom ? 'Usar padrão do perfil' : 'Personalizar permissões'}
          </Button>
        )}
      </div>
      <p className="small muted">
        A consulta permite visualizar dados. A operação libera as ações previstas para o perfil. Meu
        perfil fica disponível para a gestão da própria conta.
      </p>
      {navigation.map((group) => {
        const items = group.items.filter((item) => modules.includes(item.section));
        if (!items.length) return null;
        return (
          <fieldset key={group.label} className="permission-group">
            <legend>{group.label}</legend>
            {items.map(({ section, label }) => {
              const level = custom ? value[section] : 'write';
              return (
                <div className="permission-row" key={section}>
                  <label htmlFor={'access-' + section}>{label}</label>
                  {custom && !locked ? (
                    <select
                      id={'access-' + section}
                      className="input"
                      aria-label={'Permissão para ' + sectionInfo[section].title}
                      value={level || ''}
                      onChange={(e) => update(section, e.target.value)}
                    >
                      <option value="">Bloqueado</option>
                      {(!ceiling || ceiling[section]) && (
                        <option value="read">Somente consulta</option>
                      )}
                      {(!ceiling || ceiling[section] === 'write') && (
                        <option value="write">Ações do perfil</option>
                      )}
                    </select>
                  ) : (
                    <small className="muted">
                      {level === 'write'
                        ? 'Ações do perfil'
                        : level === 'read'
                          ? 'Somente consulta'
                          : 'Bloqueado'}
                    </small>
                  )}
                </div>
              );
            })}
          </fieldset>
        );
      })}
    </section>
  );
}
