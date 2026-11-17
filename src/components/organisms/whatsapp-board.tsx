'use client';
import { useEffect, useState } from 'react';
import { MessageCircle, Power, QrCode, RefreshCw } from 'lucide-react';
import { api, post } from '@/lib/client';
import { Badge } from '../atoms/badge';
import { Button } from '../atoms/button';
import { useWorkspaceContext } from '../templates/workspace-context';
import { useNotices } from '@/stores/workspace';

// Integrações → WhatsApp: conecta o número da unidade pelo QR code (Evolution API, não oficial).
// Depois de conectado, as mensagens chegam em Atendimento e a IA responde pelo mesmo número.

type Status = {
  configurado: boolean;
  conectado: boolean;
  estado: 'sem_conexao' | 'connecting' | 'open' | 'close';
  instancia?: string;
  telefone?: string | null;
  nome?: string | null;
  ultimo_evento_em?: string | null;
  erro_servidor?: string;
  qr?: string | null;
  ultimas_24h?: { recebidas: number; enviadas: number; falhas: number; conversas: number };
};

export function WhatsappBoard() {
  const { unitId, unitName } = useWorkspaceContext();
  const add = useNotices((s) => s.add);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      setStatus(await api<Status>('whatsapp?unit=' + unitId));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    // Uma consulta por vez: só agenda a próxima depois que a anterior responde.
    // Esperando o QR code, a cada 3 s; conectado, a cada 15 s.
    let active = true,
      t: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await load();
      if (active) t = setTimeout(tick, status?.conectado ? 15000 : 3000);
    };
    void tick();
    return () => {
      active = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitId, status?.conectado]);

  async function act(path: 'connect' | 'disconnect') {
    setBusy(true);
    setError('');
    try {
      setStatus(await post<Status>('whatsapp/' + path, { unit_id: unitId }));
      add(
        path === 'connect'
          ? 'Leia o QR code com o WhatsApp do número de teste.'
          : 'Número desconectado.',
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const s = status;
  const conectando = s && !s.conectado && s.estado !== 'sem_conexao';
  return (
    <section className="card email-board">
      <div className="toolbar">
        <h2>
          <MessageCircle size={20} /> WhatsApp · {unitName}
        </h2>
        {s && (
          <Badge
            value={s.conectado ? 'APPROVED' : conectando ? 'PENDING' : 'neutral'}
            label={
              s.conectado
                ? 'Conectado'
                : s.qr
                  ? 'Aguardando o QR code'
                  : conectando
                    ? 'Reconectando…'
                    : 'Desconectado'
            }
          />
        )}
      </div>
      <p className="note">
        Teste real com API não oficial (Evolution). Use um número secundário: a Meta pode bloquear
        números conectados assim. A IA responde qualquer pessoa que escrever para este número; a
        equipe acompanha e assume em Atendimento.
      </p>
      {error && <p className="error-banner">{error}</p>}
      {s && !s.configurado && (
        <p className="error-banner">
          Servidor de WhatsApp não configurado. Suba a Evolution API (compose.whatsapp.yaml) ou use
          o servidor compartilhado, e defina EVOLUTION_URL e EVOLUTION_API_KEY no .env.
        </p>
      )}
      {s?.erro_servidor && <p className="error-banner">{s.erro_servidor}</p>}
      {s?.conectado ? (
        <div className="actions between wrap">
          <div>
            <p>
              <b>{s.nome || 'Número conectado'}</b>
              {s.telefone ? ` · +${s.telefone}` : ''}
            </p>
            {s.ultimas_24h && (
              <p className="muted">
                Últimas 24 h: {s.ultimas_24h.conversas} conversas, {s.ultimas_24h.recebidas}{' '}
                mensagens recebidas, {s.ultimas_24h.enviadas} enviadas
                {s.ultimas_24h.falhas ? `, ${s.ultimas_24h.falhas} com falha` : ''}.
              </p>
            )}
          </div>
          <Button variant="secondary" disabled={busy} onClick={() => act('disconnect')}>
            <Power size={16} /> Desconectar
          </Button>
        </div>
      ) : conectando && s?.qr ? (
        <div className="actions wrap" style={{ alignItems: 'center', gap: 24 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={s.qr}
            alt="QR code para conectar o WhatsApp"
            width={240}
            height={240}
            style={{ borderRadius: 12, background: '#fff', padding: 8 }}
          />
          <ol className="muted" style={{ maxWidth: 360 }}>
            <li>No celular do número de teste, abra o WhatsApp.</li>
            <li>Toque em Mais opções → Aparelhos conectados → Conectar aparelho.</li>
            <li>Aponte a câmera para este QR code. Ele se renova sozinho.</li>
          </ol>
        </div>
      ) : (
        s?.configurado && (
          <Button disabled={busy} onClick={() => act('connect')}>
            {conectando ? <RefreshCw size={16} /> : <QrCode size={16} />}{' '}
            {conectando ? 'Gerar novo QR code' : 'Conectar número'}
          </Button>
        )
      )}
    </section>
  );
}
