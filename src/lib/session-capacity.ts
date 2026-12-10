type Session = {
  professional_id: string;
  room_id: string | null;
  patient_id: string | null;
  specialty: string;
  location: string;
  starts_at: Date | string;
  ends_at: Date | string;
};
export function capacityConflict(
  candidate: Session,
  sessions: Session[],
  capacity: number,
  group: boolean,
) {
  const start = +new Date(candidate.starts_at),
    end = +new Date(candidate.ends_at);
  const changes: { time: number; delta: number }[] = [];
  for (const session of sessions) {
    const s = +new Date(session.starts_at),
      e = +new Date(session.ends_at);
    if (s >= end || e <= start) continue;
    if (candidate.patient_id && session.patient_id === candidate.patient_id)
      return 'Paciente ocupado neste horário.';
    if (
      session.professional_id === candidate.professional_id &&
      !(
        group &&
        candidate.location === 'CLINIC' &&
        session.location === 'CLINIC' &&
        session.specialty === candidate.specialty &&
        session.room_id === candidate.room_id &&
        s === start &&
        e === end
      )
    )
      return 'Profissional ocupado. Sessões em grupo exigem a mesma especialidade, sala, início e duração.';
    if (
      candidate.location === 'CLINIC' &&
      session.location === 'CLINIC' &&
      session.room_id === candidate.room_id
    )
      changes.push({ time: Math.max(s, start), delta: 1 }, { time: Math.min(e, end), delta: -1 });
  }
  let occupied = 0;
  for (const change of changes.sort((a, b) => a.time - b.time || a.delta - b.delta)) {
    occupied += change.delta;
    if (occupied >= capacity) return 'Sala sem capacidade neste horário.';
  }
  return null;
}
