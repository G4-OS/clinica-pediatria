'use client';
import { useEffect, useState } from 'react';
import { BrainCircuit } from 'lucide-react';
import { api, post } from '@/lib/client';
import { useNotices } from '@/stores/workspace';
import { Badge } from '../atoms/badge';
import { Button } from '../atoms/button';

type Status = {
  enabled: boolean;
  configured: boolean;
  url: string;
  online: boolean;
  empresa: string | null;
  provedor_disponivel: boolean | null;
  filas: number | null;
  agentes: number | null;
  servidores_ferramentas: { name: string; last_error?: string | null }[] | null;
  inatividade: { reminder_minutes: number | null; close_minutes: number | null } | null;
};

/** Ligação com o desk-core: situação e botão para reenviar a configuração da clínica. */
export function DeskCoreCard() {
  const add = useNotices((s) => s.add);
  const [status, setStatus] = useState<Status | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const load = () =>
    api<Status>('desk-core/status')
      .then((s) => {
        setStatus(s);
        setError('');
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  const tone = !status
    ? 'PENDING'
    : !status.enabled
      ? 'EMPTY'
      : status.online && status.configured
        ? 'APPROVED'
        : 'RETURNED';
  const label = !status
    ? 'Consultando…'
    : !status.enabled
      ? 'Motor local (AI_ENGINE≠desk-core)'
      : !status.url
        ? 'Corrija DESK_CORE_URL'
        : !status.configured
          ? 'Variáveis DESK_CORE_* incompletas'
          : status.online
            ? 'Conectado'
            : 'Desk Core fora do ar';
  return (
    <div className="card agent-card">
      <span className="agent-icon">
        <BrainCircuit size={24} />
      </span>
      <h2>desk-core (motor de IA)</h2>
      <p>
        Núcleo de atendimento por IA separado, ligado por MCP. Persona, filas, agentes, cenários e a
        regra de inatividade saem daqui para lá; respostas, transferências e encerramentos voltam
        por webhook.
      </p>
      <Badge value={tone} label={label} />
      {status?.enabled && status.online && (
        <small className="muted">
          {status.empresa ? `Empresa no Desk Core: ${status.empresa} · ` : ''}
          {status.filas ?? '?'} filas · {status.agentes ?? '?'} agentes ·{' '}
          {status.provedor_disponivel ? 'provedor de IA pronto' : 'provedor de IA sem chave'}
          {status.inatividade?.close_minutes
            ? ` · inatividade: lembrete ${status.inatividade.reminder_minutes ?? '—'} min, encerra ${status.inatividade.close_minutes} min`
            : ' · inatividade desligada'}
          {status.servidores_ferramentas?.some((s) => s.last_error)
            ? ' · servidor de ferramentas com erro no último teste'
            : ''}
        </small>
      )}
      {error && <small className="field-error">{error}</small>}
      {status?.enabled && (
        <div className="actions">
          <Button
            variant="secondary"
            disabled={busy || !status.configured}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await post('desk-core/sync', {});
                add(
                  `Enviado ao Desk Core: ${r.filas} filas, ${r.agentes} agentes, ${r.cenarios} cenários.` +
                    (r.ferramentas?.ok
                      ? ''
                      : ` Atenção: o Desk Core não listou as ferramentas da clínica (${r.ferramentas?.erro || 'erro'}).`),
                );
                await load();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Sincronizando…' : 'Sincronizar com o Desk Core'}
          </Button>
        </div>
      )}
    </div>
  );
}
