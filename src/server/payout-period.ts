// Uma conta mensal cobre as sessões do profissional mesmo após a troca para repasse por hora.
export const outsideMonthlyPayout = `NOT EXISTS (
  SELECT 1 FROM monthly_payouts mp WHERE mp.tenant_id=a.tenant_id AND mp.person_id=a.professional_person_id
  AND NOT mp.includes_variable_sessions
  AND (a.starts_at AT TIME ZONE unit_tz(a.tenant_id,a.unit_id))::date BETWEEN mp.period_from AND mp.period_to
)`;
