import { query } from '@/lib/db';
import { addDaysTo, localDate, localTime, weekdayOf, zonedInstant } from '@/lib/timezone';
import { unitTimezone } from '@/server/clinic-rules';

// Aviso fixo de véspera para os profissionais: a partir das 10h, cada profissional com WhatsApp
// cadastrado recebe a agenda do dia seguinte (todas as consultas marcadas, pela tela ou pela IA).
// Um resumo por profissional por dia; quem não tem consulta amanhã não recebe nada.

const SEND_FROM = '10:00';
const dias = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const brDate = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

function whatsappNumber(raw: unknown) {
  let to = String(raw || '').replace(/\D/g, '');
  if (to.length === 10 || to.length === 11) to = '55' + to;
  return to.length >= 12 && !/^0+$/.test(to.slice(2)) ? to : '';
}

let lastRun = 0;

/** Chamado a cada volta do worker; trabalha no máximo uma vez por minuto. */
export async function scheduleProfessionalAgendas() {
  if (Date.now() - lastRun < 60000) return;
  lastRun = Date.now();
  // Só unidades com WhatsApp conectado: o aviso sai pelo número da própria unidade.
  const units = await query("SELECT tenant_id,unit_id FROM whatsapp_connections WHERE state='open'");
  for (const u of units) {
    const tz = await unitTimezone(u.tenant_id, u.unit_id);
    const now = new Date();
    const today = localDate(now, tz);
    if (now < zonedInstant(today, SEND_FROM, tz)) continue;
    const tomorrow = addDaysTo(today, 1);
    const from = zonedInstant(tomorrow, '00:00', tz);
    const to = zonedInstant(addDaysTo(tomorrow, 1), '00:00', tz);
    const rows = await query(
      `SELECT p.id AS prof_id,p.name AS prof_name,p.metadata->>'whatsapp' AS phone,a.starts_at,a.ends_at,pa.name AS patient
       FROM appointments a
       JOIN professionals p ON p.id=a.professional_id AND p.tenant_id=a.tenant_id
       JOIN patients pa ON pa.id=a.patient_id AND pa.tenant_id=a.tenant_id
       WHERE a.tenant_id=$1 AND a.unit_id=$2 AND a.status='SCHEDULED' AND a.starts_at>=$3 AND a.starts_at<$4
       ORDER BY p.id,a.starts_at`,
      [u.tenant_id, u.unit_id, from.toISOString(), to.toISOString()],
    );
    const byProf = new Map<string, typeof rows>();
    for (const r of rows) byProf.set(r.prof_id, [...(byProf.get(r.prof_id) || []), r]);
    for (const [, list] of byProf) {
      const phone = whatsappNumber(list[0].phone);
      if (!phone) continue;
      // Um resumo por profissional por dia (reminder_for marca o dia da agenda).
      const [sent] = await query(
        "SELECT 1 FROM whatsapp_notifications WHERE tenant_id=$1 AND kind='PRO_AGENDA' AND to_phone=$2 AND reminder_for=$3",
        [u.tenant_id, phone, from.toISOString()],
      );
      if (sent) continue;
      const first = String(list[0].prof_name).split(' ')[0];
      const linhas = list
        .map((r) => `• ${localTime(r.starts_at, tz)} às ${localTime(r.ends_at, tz)}: ${r.patient}`)
        .join('\n');
      await query(
        `INSERT INTO whatsapp_notifications(tenant_id,unit_id,to_phone,to_name,content,kind,reminder_for)
         VALUES($1,$2,$3,$4,$5,'PRO_AGENDA',$6)`,
        [
          u.tenant_id,
          u.unit_id,
          phone,
          list[0].prof_name,
          `Olá, ${first}! Sua agenda de amanhã, ${dias[weekdayOf(tomorrow)]}, ${brDate(tomorrow)}:\n\n${linhas}\n\n${list.length} atendimento(s). Aviso automático da clínica.`,
          from.toISOString(),
        ],
      );
    }
  }
}
