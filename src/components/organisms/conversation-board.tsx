'use client';
import { useState, useEffect } from 'react';
import { z } from 'zod';
import { api, post } from '@/lib/client';
import { type Entity } from '@/lib/types';
import { useNotices } from '@/stores/workspace';
import { Button } from '../atoms/button';
import { Badge } from '../atoms/badge';
import { Dialog } from '../molecules/dialog';
import { SchemaForm } from './schema-form';
export function ConversationBoard({
  rows,
  onSaved,
  unitId,
}: {
  rows: Entity[];
  onSaved: () => void;
  unitId: string;
}) {
  const [selected, setSelected] = useState<string | null>(null),
    [conversation, setConversation] = useState<Entity | null>(null),
    [message, setMessage] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [transfer, setTransfer] = useState(false);
  const add = useNotices((s) => s.add);
  const [filters, setFilters] = useState({ q: '', priority: '', channel: '', stage: '' }),
    [filtered, setFiltered] = useState<Entity[] | null>(null),
    [tick, setTick] = useState(0);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      api<{ data: Entity[] }>(
        'conversations?' + new URLSearchParams({ unit: unitId, limit: '100', ...filters }),
      )
        .then((r) => {
          if (active) setFiltered(r.data);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [filters, unitId, rows, tick]);
  async function load(id: string) {
    try {
      setConversation(await api<Entity>('conversations/' + id));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  useEffect(() => {
    if (!selected) return;
    // Conversas do WhatsApp chegam a qualquer momento: atualiza a conversa aberta, uma consulta por vez.
    let active = true,
      t: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await load(selected);
      if (active) t = setTimeout(tick, 4000);
    };
    void tick();
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [selected]);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 8000);
    return () => clearInterval(t);
  }, []);
  const whatsapp = conversation?.channel === 'WHATSAPP';
  async function toggleAi(ativa: boolean) {
    if (!conversation) return;
    setBusy(true);
    try {
      await post('whatsapp/conversations/' + conversation.id + '/ia', { ativa });
      await load(conversation.id);
      onSaved();
      add(ativa ? 'Conversa devolvida para a IA.' : 'IA pausada. A equipe responde por aqui.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="note">
        Organize as conversas e os encaminhamentos da equipe. Com o WhatsApp conectado em
        Integrações, as mensagens dos clientes chegam aqui, a IA responde e a equipe pode assumir a
        qualquer momento.
      </div>
      <div className="operational-filters">
        <label className="field">
          Buscar família
          <input
            className="input"
            value={filters.q}
            onChange={(e) => setFilters({ ...filters, q: e.target.value })}
          />
        </label>
        <label className="field">
          Prioridade
          <select
            className="input"
            value={filters.priority}
            onChange={(e) => setFilters({ ...filters, priority: e.target.value })}
          >
            <option value="">Todas</option>
            <option value="HIGH">Alta</option>
            <option value="NORMAL">Normal</option>
          </select>
        </label>
        <label className="field">
          Etapa
          <select
            className="input"
            value={filters.stage}
            onChange={(e) => setFilters({ ...filters, stage: e.target.value })}
          >
            <option value="">Todas</option>
            {[
              ['TRIAGE', 'Triagem'],
              ['CLARIFYING', 'Complementando dados'],
              ['PROPOSAL', 'Proposta preparada'],
              ['ACCEPTED', 'Aceita pela família'],
              ['RESOLVED', 'Resolvida pela IA'],
              ['HUMAN', 'Com a equipe'],
              ['COMPLETED', 'Concluída'],
            ].map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="conversation-layout card">
        <aside className="conversation-list">
          {(filtered || rows).map((c) => (
            <button
              key={c.id}
              className={selected === c.id ? 'selected' : ''}
              onClick={() => setSelected(c.id)}
            >
              <div className="actions between">
                <strong>{c.guardian}</strong>
                {c.channel === 'WHATSAPP' ? (
                  <Badge
                    value={c.ai_mode === 'AI' ? 'APPROVED' : 'PENDING'}
                    label={c.ai_mode === 'AI' ? 'WhatsApp · IA' : 'WhatsApp · equipe'}
                  />
                ) : (
                  <Badge value={c.priority} />
                )}
              </div>
              <p>{c.summary || 'Atendimento local'}</p>
              <small>
                {c.wait_minutes || 0} min de espera · {c.queue_name || 'Sem fila'}
              </small>
              <Badge value={c.status} />
            </button>
          ))}
        </aside>
        <div className="conversation-main">
          {conversation ? (
            <>
              <div className="conversation-header">
                <div>
                  <h2>{conversation.guardian}</h2>
                  <small>
                    {whatsapp
                      ? `WhatsApp ${conversation.contact_phone ? '+' + conversation.contact_phone : ''} · ${conversation.ai_mode === 'AI' ? 'a IA está respondendo' : 'com a equipe'}`
                      : `${conversation.assigned_to || 'Sem responsável'} · canal ${conversation.channel}`}
                  </small>
                </div>
                <div className="actions wrap">
                  {whatsapp && conversation.status !== 'DONE' && (
                    <Button
                      variant={conversation.ai_mode === 'AI' ? 'primary' : 'secondary'}
                      disabled={busy}
                      onClick={() => toggleAi(conversation.ai_mode !== 'AI')}
                    >
                      {conversation.ai_mode === 'AI' ? 'Assumir (pausar IA)' : 'Devolver para a IA'}
                    </Button>
                  )}
                  <a
                    className="button secondary"
                    href={'/buscar-horarios?conversation=' + conversation.id}
                  >
                    Propor horários
                  </a>
                  <Button variant="secondary" onClick={() => setTransfer(true)}>
                    Transferir / priorizar
                  </Button>
                </div>
              </div>
              <div className="messages">
                {conversation.messages.map((m: Entity) => (
                  <div className={'message ' + m.direction.toLowerCase()} key={m.id}>
                    <small>
                      {m.direction === 'INBOUND'
                        ? 'Família'
                        : m.direction === 'SYSTEM'
                          ? 'Sistema'
                          : m.agent_name
                            ? 'IA · ' + m.agent_name
                            : m.author || 'Equipe'}
                      {whatsapp && m.direction === 'OUTBOUND' && (
                        <span
                          className={m.delivery_status === 'failed' ? 'error-text' : 'muted'}
                          title={m.delivery_error || ''}
                        >
                          {' · '}
                          {m.delivery_status === 'sent'
                            ? 'enviada ✓'
                            : m.delivery_status === 'failed'
                              ? 'não enviada'
                              : 'enviando…'}
                        </span>
                      )}
                    </small>
                    <p>{m.content}</p>
                    <time>
                      {new Date(m.created_at).toLocaleTimeString('pt-BR', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </time>
                  </div>
                ))}
              </div>
              <form
                className="message-compose"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!message.trim() || busy) return;
                  setBusy(true);
                  try {
                    await post('conversations/' + conversation.id + '/messages', {
                      content: message,
                    });
                    setMessage('');
                    await load(conversation.id);
                    add(
                      whatsapp
                        ? 'Mensagem enviada pelo WhatsApp. A IA ficou pausada nesta conversa.'
                        : 'Mensagem registrada no canal local.',
                    );
                  } catch (e) {
                    setError((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <label className="sr-only" htmlFor="local-message">
                  Mensagem local
                </label>
                <input
                  id="local-message"
                  className="input"
                  placeholder={
                    whatsapp
                      ? 'Responder pelo WhatsApp (pausa a IA nesta conversa)'
                      : 'Escreva uma mensagem para o histórico local'
                  }
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
                <Button type="submit" disabled={busy}>
                  {whatsapp ? 'Enviar' : 'Registrar'}
                </Button>
              </form>
            </>
          ) : (
            <div className="empty">
              <h2>Uma central para toda a equipe</h2>
              <p>Selecione uma conversa para consultar o histórico e organizar o atendimento.</p>
            </div>
          )}
          {error && <div className="error-banner">{error}</div>}
        </div>
      </div>
      {transfer && conversation && (
        <Dialog title="Transferir atendimento" onClose={() => setTransfer(false)}>
          <SchemaForm
            schema={z.object({
              version: z.number(),
              queue_id: z.uuid(),
              assigned_user_id: z.string().default(''),
              priority: z.enum(['NORMAL', 'HIGH']),
              status: z.enum(['HUMAN', 'REVIEW', 'DONE']),
              reason: z.string().min(10),
            })}
            fields={[
              {
                name: 'queue_id',
                label: 'Fila de destino',
                type: 'directory',
                directoryKind: 'queues',
                unitId,
              },
              {
                name: 'assigned_user_id',
                label: 'Responsável da equipe (opcional)',
                type: 'directory',
                directoryKind: 'users',
                unitId,
              },
              {
                name: 'priority',
                label: 'Prioridade',
                type: 'select',
                options: [
                  { value: 'NORMAL', label: 'Normal' },
                  { value: 'HIGH', label: 'Alta' },
                ],
              },
              {
                name: 'status',
                label: 'Etapa',
                type: 'select',
                options: [
                  { value: 'HUMAN', label: 'Com a equipe' },
                  { value: 'REVIEW', label: 'Em revisão' },
                  { value: 'DONE', label: 'Concluído' },
                ],
              },
              { name: 'reason', label: 'Motivo', type: 'textarea' },
            ]}
            defaults={{
              version: conversation.version,
              queue_id: conversation.queue_id || '',
              assigned_user_id: conversation.assigned_user_id || '',
              priority: conversation.priority,
              status: 'HUMAN',
              reason: '',
            }}
            onSubmit={async (d) => {
              await post('conversations/' + conversation.id + '/transfer', d);
              setTransfer(false);
              await load(conversation.id);
              onSaved();
              add('Transferência registrada.');
            }}
          />
        </Dialog>
      )}
    </>
  );
}
