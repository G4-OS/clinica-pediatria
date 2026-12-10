'use client';
import { z } from 'zod';
import { fromLocalInput, weekdayOf, zonedInstant } from '@/lib/timezone';
import { viewTimezone } from '@/lib/view-timezone';
import { useEffect, useState } from 'react';
import { addDays, startOfWeek, startOfMonth, addMonths, format } from 'date-fns';
import { api, fetchAll, post } from '@/lib/client';
import { labels, specialtyOptions, specialtyCode, sharedSpecialty } from '@/lib/schemas';
import { dateLabel, timeLabel, type Entity } from '@/lib/types';
import { Button } from '../atoms/button';
import { Badge } from '../atoms/badge';
import { clock, dayRows, dayTimes, fitsDay, inBreak } from '@/lib/clinic-rules';
import { canOperateFrontDesk } from '@/lib/navigation';
import { useSectionWrite, useWorkspaceContext } from '../templates/workspace-context';
import { useClinicRules } from '@/hooks/use-clinic-rules';
import { useNotices } from '@/stores/workspace';
import { Dialog } from '../molecules/dialog';
import { SchemaForm } from './schema-form';
export function AgendaBoard({
  unitId,
  mode,
  refreshKey,
  onOpen,
  onBook,
}: {
  unitId: string;
  mode: 'day' | 'week' | 'month';
  refreshKey: number;
  onOpen: (a: Entity) => void;
  onBook: (preset: Record<string, any>) => void;
}) {
  const canWrite = useSectionWrite('agenda');
  const rules = useClinicRules(unitId);
  const { role } = useWorkspaceContext();
  const [date, setDate] = useState(
      new Date().toLocaleDateString('sv-SE', { timeZone: viewTimezone() }),
    ),
    [events, setEvents] = useState<Entity[]>([]),
    [professionals, setProfessionals] = useState<Entity[]>([]),
    [rooms, setRooms] = useState<Entity[]>([]),
    [professional, setProfessional] = useState(''),
    [room, setRoom] = useState(''),
    [specialty, setSpecialty] = useState(''),
    [status, setStatus] = useState(''),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(false),
    // Bloqueios e eventos da agenda (ausência do profissional: reunião, folga, feriado…).
    [blocks, setBlocks] = useState<Entity[]>([]),
    [blockForm, setBlockForm] = useState<Record<string, string> | null>(null),
    [openBlock, setOpenBlock] = useState<Entity | null>(null),
    [blockRev, setBlockRev] = useState(0);
  const add = useNotices((s) => s.add);
  useEffect(() => {
    api<{ absences: Entity[] }>('waitlist?unit=' + unitId)
      .then((r) => setBlocks((r.absences || []).filter((b) => b.status !== 'CANCELLED')))
      .catch(() => setBlocks([]));
  }, [unitId, refreshKey, blockRev]);
  /** Bloqueio do profissional que cobre o intervalo. */
  const blockAt = (professionalId: string, from: Date, to: Date) =>
    blocks.find(
      (b) =>
        b.professional_id === professionalId &&
        new Date(b.starts_at) < to &&
        new Date(b.ends_at) > from,
    );
  const dayBlocks = (professionalId: string | null, ds: string) => {
    const from = zonedInstant(ds, '00:00', viewTimezone()),
      to = new Date(from.getTime() + 86400000);
    return blocks.filter(
      (b) =>
        (!professionalId || b.professional_id === professionalId) &&
        new Date(b.starts_at) < to &&
        new Date(b.ends_at) > from,
    );
  };
  const blockChip = (b: Entity) => (
    <button key={b.id} className="panorama-event status-cancelled" onClick={() => setOpenBlock(b)}>
      <strong>
        Bloqueado · {timeLabel(b.starts_at)}–{timeLabel(b.ends_at)}
      </strong>
      <small>
        {b.professional_name} · {b.reason}
      </small>
    </button>
  );
  const anchor = new Date(date + 'T12:00:00'),
    start =
      mode === 'day'
        ? anchor
        : mode === 'week'
          ? startOfWeek(anchor, { weekStartsOn: 1 })
          : startOfWeek(startOfMonth(anchor), { weekStartsOn: 1 }),
    days = Array.from({ length: mode === 'day' ? 1 : mode === 'week' ? 7 : 42 }, (_, i) =>
      addDays(start, i),
    );
  useEffect(() => {
    Promise.all([
      fetchAll<Entity>('professionals?unit=' + unitId),
      fetchAll<Entity>('rooms?unit=' + unitId),
    ])
      .then(([p, r]) => {
        setProfessionals(p.data.filter((p) => p.active));
        setRooms(r.data);
      })
      .catch((e) => setError(e.message));
  }, [unitId]);
  useEffect(() => {
    let active = true;
    setLoading(true);
    const params = new URLSearchParams({
      unit: unitId,
      from: format(start, 'yyyy-MM-dd'),
      to: format(days.at(-1)!, 'yyyy-MM-dd'),
      limit: '500',
      ...(professional ? { professional_id: professional } : {}),
      ...(room ? { room_id: room } : {}),
      ...(specialty ? { specialty } : {}),
      ...(status ? { status } : {}),
    });
    api<{ data: Entity[]; total: number }>('appointments?' + params)
      .then((r) => {
        if (active) {
          setEvents(r.data);
          setError(
            r.total > 500
              ? 'Há mais de 500 sessões neste intervalo. Refine os filtros para consultar a grade.'
              : '',
          );
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [unitId, date, mode, professional, room, specialty, status, refreshKey]);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.get('date') || '')) setDate(q.get('date')!);
  }, []);
  function bookable(p: Entity, ds: string, time: string) {
    const at = zonedInstant(ds, time, viewTimezone()),
      day = weekdayOf(ds),
      min = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    // Expediente da unidade e horário do profissional, conforme Configurações → Horários e regras.
    return (
      at > new Date() &&
      !blockAt(p.id, at, new Date(at.getTime() + rules.slot_minutes * 60000)) &&
      (!p.metadata?.work_days?.length || p.metadata.work_days.map(Number).includes(day)) &&
      fitsDay(rules, day, min, rules.slot_minutes, false, p.metadata?.work_hours)
    );
  }
  /** Primeiro horário livre do dia na grade, para o atalho "Vago · agendar" da semana. */
  function firstTime(p: Entity, ds: string) {
    const day = weekdayOf(ds);
    const first = dayTimes(rules, day, rules.slot_minutes, 'ANY', false, p.metadata?.work_hours)[0];
    return first === undefined ? null : clock(first);
  }
  const visible = professionals.filter(
    (p) =>
      (!professional || p.id === professional) &&
      (!room || p.room_id === room) &&
      // Pelo filtro de especialidade entram a principal do profissional e as alternativas que ele
      // atende na data (ex.: fisioterapeuta com sessão de psicomotricidade).
      (!specialty ||
        p.specialty === specialty ||
        events.some((a) => a.professional_id === p.id && a.specialty === specialty)),
  );
  function go(delta: number) {
    setDate(
      format(
        mode === 'month'
          ? addMonths(anchor, delta)
          : addDays(anchor, delta * (mode === 'week' ? 7 : 1)),
        'yyyy-MM-dd',
      ),
    );
  }
  const event = (a: Entity) => (
    <button
      key={a.id}
      className={'panorama-event status-' + a.status.toLowerCase()}
      onClick={() => onOpen(a)}
    >
      <strong>
        {timeLabel(a.starts_at)} · {a.patient_name}
      </strong>
      <small>{a.professional_name}</small>
      <span>
        <Badge value={a.status} />
      </span>
      <div className="evidence-dots">
        <span title="Chegada" className={a.arrived_at ? 'ok' : 'pending'}>
          C
        </span>
        <span
          title="Autorização"
          className={a.authorization_status === 'MANUAL' || a.signature_evidence ? 'ok' : 'pending'}
        >
          A
        </span>
        <span title="Evolução" className={a.status === 'COMPLETED' ? 'ok' : 'pending'}>
          E
        </span>
      </div>
    </button>
  );
  return (
    <>
      <div className="toolbar wrap">
        <div className="actions wrap">
          <Button variant="secondary" onClick={() => go(-1)}>
            ← Anterior
          </Button>
          <label className="field">
            Data da agenda
            <input
              className="input"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <Button variant="secondary" onClick={() => go(1)}>
            Próxima →
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              setDate(new Date().toLocaleDateString('sv-SE', { timeZone: viewTimezone() }))
            }
          >
            Hoje
          </Button>
        </div>
        <div className="actions wrap">
          <small>{events.length} atendimentos no período</small>
          <Button
            variant="secondary"
            disabled={!canWrite}
            onClick={() =>
              setBlockForm({
                professional_id: professional || '',
                start: date + 'T08:00',
                end: date + 'T18:00',
                reason: '',
              })
            }
          >
            Bloquear agenda / evento
          </Button>
        </div>
      </div>
      <div className="operational-filters">
        <label className="field">
          Profissional
          <select
            className="input"
            value={professional}
            onChange={(e) => setProfessional(e.target.value)}
          >
            <option value="">Todos os profissionais</option>
            {professionals.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Sala
          <select className="input" value={room} onChange={(e) => setRoom(e.target.value)}>
            <option value="">Todas as salas</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Especialidade
          <select
            className="input"
            value={specialty}
            onChange={(e) => setSpecialty(e.target.value)}
          >
            <option value="">Todas as áreas</option>
            {specialtyOptions().map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          Situação
          <select className="input" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todas as situações</option>
            <option value="SCHEDULED">Agendados</option>
            <option value="ARRIVED">Na recepção</option>
            <option value="IN_PROGRESS">Em atendimento</option>
            <option value="COMPLETED">Realizados</option>
            <option value="ABSENT">Faltas</option>
            <option value="CANCELLED">Cancelados</option>
          </select>
        </label>
      </div>
      {error && <p className="error-banner">{error}</p>}
      {loading && <p className="loading">Atualizando grade…</p>}
      {mode === 'month' ? (
        <div className="calendar-scroll">
          <div className="calendar">
            {['SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB', 'DOM'].map((d) => (
              <div className="calendar-day-label" key={d}>
                {d}
              </div>
            ))}
            {days.map((day) => {
              const items = events.filter(
                (a) =>
                  new Date(a.starts_at).toLocaleDateString('sv-SE', {
                    timeZone: viewTimezone(),
                  }) === format(day, 'yyyy-MM-dd'),
              );
              return (
                <div className="calendar-day" key={day.toISOString()}>
                  <div className="actions between">
                    <strong>{day.getDate()}</strong>
                    <small>{items.length} sessões</small>
                  </div>
                  {dayBlocks(professional || null, format(day, 'yyyy-MM-dd')).map(blockChip)}
                  {items.map(event)}
                </div>
              );
            })}
          </div>
        </div>
      ) : mode === 'week' ? (
        <div className="panorama-scroll">
          <table className="panorama-table">
            <thead>
              <tr>
                <th>Profissional / sala</th>
                {days.map((d) => (
                  <th key={d.toISOString()}>
                    {d.toLocaleDateString('pt-BR', {
                      weekday: 'short',
                      day: '2-digit',
                      month: '2-digit',
                    })}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((p) => (
                <tr key={p.id}>
                  <th>
                    <strong>{p.name}</strong>
                    <small>
                      {labels[p.specialty]} · {rooms.find((r) => r.id === p.room_id)?.name}
                    </small>
                  </th>
                  {days.map((d) => {
                    const ds = format(d, 'yyyy-MM-dd'),
                      items = events.filter(
                        (a) =>
                          a.professional_id === p.id &&
                          new Date(a.starts_at).toLocaleDateString('sv-SE', {
                            timeZone: viewTimezone(),
                          }) === ds,
                      );
                    return (
                      <td key={ds}>
                        {dayBlocks(p.id, ds).map(blockChip)}
                        {items.map(event)}
                        {!items.length && !dayBlocks(p.id, ds).length && (
                          <button
                            className="panorama-free"
                            disabled={
                              !canWrite || !firstTime(p, ds) || !bookable(p, ds, firstTime(p, ds)!)
                            }
                            onClick={() =>
                              onBook({
                                professional_id: p.id,
                                local_start: ds + 'T' + firstTime(p, ds),
                              })
                            }
                          >
                            Vago · agendar
                          </button>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && <p className="empty">Nenhum profissional corresponde aos filtros.</p>}
        </div>
      ) : (
        <div className="panorama-scroll">
          <table className="panorama-table day">
            <thead>
              <tr>
                <th>Horário</th>
                {visible.map((p) => (
                  <th key={p.id}>
                    {p.name}
                    <small>
                      {labels[p.specialty]} · {rooms.find((r) => r.id === p.room_id)?.name}
                    </small>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {dayRows(rules, weekdayOf(date)).map((min) => {
                const time = clock(min);
                return (
                  <tr key={min}>
                    <th>{time}</th>
                    {visible.map((p) => {
                      const items = events.filter((a) => {
                        const t = timeLabel(a.starts_at),
                          m = Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
                        return (
                          a.professional_id === p.id && m >= min && m < min + rules.slot_minutes
                        );
                      });
                      const group = items.find(
                        (a) =>
                          a.location === 'CLINIC' &&
                          sharedSpecialty(a.specialty) &&
                          !['CANCELLED', 'ABSENT'].includes(a.status),
                      );
                      const duration = group
                        ? (+new Date(group.ends_at) - +new Date(group.starts_at)) / 60000
                        : 0;
                      const canJoin =
                        group &&
                        canOperateFrontDesk(role) &&
                        !status &&
                        !error &&
                        !loading &&
                        bookable(p, date, time) &&
                        events.filter(
                          (a) =>
                            a.room_id === group.room_id &&
                            a.location === 'CLINIC' &&
                            !['CANCELLED', 'ABSENT'].includes(a.status) &&
                            +new Date(a.starts_at) < +new Date(group.ends_at) &&
                            +new Date(a.ends_at) > +new Date(group.starts_at),
                        ).length < (rooms.find((r) => r.id === group.room_id)?.capacity || 1);
                      const occupied = events.some(
                        (a) =>
                          a.professional_id === p.id &&
                          new Date(a.starts_at) < zonedInstant(date, time, viewTimezone()) &&
                          new Date(a.ends_at) > zonedInstant(date, time, viewTimezone()),
                      );
                      return (
                        <td key={p.id}>
                          {items.map(event)}
                          {canWrite && canJoin && (
                            <button
                              className="panorama-free"
                              onClick={() =>
                                onBook({
                                  professional_id: p.id,
                                  specialty: group.specialty,
                                  duration,
                                  local_start: date + 'T' + timeLabel(group.starts_at),
                                })
                              }
                            >
                              Adicionar paciente ao grupo
                            </button>
                          )}
                          {!items.length &&
                            (inBreak(rules, weekdayOf(date), min) ? (
                              <small>Intervalo</small>
                            ) : blockAt(
                                p.id,
                                zonedInstant(date, time, viewTimezone()),
                                new Date(
                                  zonedInstant(date, time, viewTimezone()).getTime() +
                                    rules.slot_minutes * 60000,
                                ),
                              ) ? (
                              <button
                                className="panorama-free"
                                onClick={() =>
                                  setOpenBlock(
                                    blockAt(
                                      p.id,
                                      zonedInstant(date, time, viewTimezone()),
                                      new Date(
                                        zonedInstant(date, time, viewTimezone()).getTime() +
                                          rules.slot_minutes * 60000,
                                      ),
                                    )!,
                                  )
                                }
                              >
                                Bloqueado
                              </button>
                            ) : occupied ? (
                              <small>Em sessão</small>
                            ) : (
                              <button
                                className="panorama-free"
                                disabled={!canWrite || !bookable(p, date, time)}
                                onClick={() =>
                                  onBook({ professional_id: p.id, local_start: date + 'T' + time })
                                }
                              >
                                Vago
                              </button>
                            ))}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="agenda-legend">
        <span>
          <i className="legend-dot scheduled" />
          Agendado
        </span>
        <span>
          <i className="legend-dot arrived" />
          Na recepção
        </span>
        <span>
          <i className="legend-dot in-progress" />
          Em atendimento
        </span>
        <span>
          <i className="legend-dot completed" />
          Realizado
        </span>
        <span>
          <i className="legend-dot absent" />
          Falta / cancelado
        </span>
      </div>
      {blockForm && (
        <Dialog title="Bloquear agenda ou cadastrar evento" onClose={() => setBlockForm(null)}>
          <p className="note">
            Use para folga, reunião, curso, feriado ou qualquer período em que o profissional não
            atende. Ninguém consegue agendar nesse intervalo, nem a IA. As sessões que já estavam
            marcadas nele são canceladas e viram crédito de reposição.
          </p>
          <SchemaForm
            schema={z
              .object({
                professional_id: z.string(),
                start: z.string().min(16),
                end: z.string().min(16),
                reason: z.string().min(10, 'Descreva em pelo menos 10 caracteres.'),
              })
              .transform(({ start, end, ...v }) => ({
                ...v,
                starts_at: fromLocalInput(start, viewTimezone()).toISOString(),
                ends_at: fromLocalInput(end, viewTimezone()).toISOString(),
              }))}
            fields={[
              {
                name: 'professional_id',
                label: 'Profissional',
                type: 'select',
                options: [
                  { value: '', label: 'Todos os profissionais da unidade' },
                  ...professionals.map((x) => ({ value: x.id, label: x.name })),
                ],
              },
              { name: 'start', label: 'Início (horário da unidade)', type: 'datetime-local' },
              { name: 'end', label: 'Fim (horário da unidade)', type: 'datetime-local' },
              { name: 'reason', label: 'Motivo ou nome do evento', type: 'textarea' },
            ]}
            defaults={blockForm}
            label="Bloquear"
            onSubmit={async ({ professional_id, ...d }) => {
              // "Todos": um bloqueio por profissional (ex.: feriado, reunião geral).
              const ids = professional_id ? [professional_id] : professionals.map((x) => x.id);
              for (const id of ids)
                await post('operations', {
                  operation: 'PROF_ABSENCE',
                  unit_id: unitId,
                  professional_id: id,
                  ...d,
                });
              setBlockForm(null);
              setBlockRev((n) => n + 1);
              add(
                ids.length > 1
                  ? 'Agenda bloqueada para ' + ids.length + ' profissionais.'
                  : 'Agenda bloqueada.',
              );
            }}
          />
        </Dialog>
      )}
      {openBlock && (
        <Dialog
          title={'Bloqueio · ' + openBlock.professional_name}
          onClose={() => setOpenBlock(null)}
        >
          <p>
            <strong>
              {dateLabel(openBlock.starts_at)} {timeLabel(openBlock.starts_at)} até{' '}
              {dateLabel(openBlock.ends_at)} {timeLabel(openBlock.ends_at)}
            </strong>
          </p>
          <p className="muted">{openBlock.reason}</p>
          {canWrite && (
            <SchemaForm
              schema={z.object({
                reason: z.string().min(10, 'Descreva em pelo menos 10 caracteres.'),
              })}
              fields={[
                { name: 'reason', label: 'Motivo para remover o bloqueio', type: 'textarea' },
              ]}
              defaults={{ reason: '' }}
              label="Remover bloqueio"
              onSubmit={async (d) => {
                await post('actions/absence-cancel', { id: openBlock.id, reason: d.reason });
                setOpenBlock(null);
                setBlockRev((n) => n + 1);
                add('Bloqueio removido. O horário voltou a ficar livre.');
              }}
            />
          )}
        </Dialog>
      )}
    </>
  );
}
