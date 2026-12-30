-- A parcela por sessão pode existir sozinha ou somar-se ao fixo mensal.
ALTER TABLE professionals ADD COLUMN session_rate numeric(12,2)
  CHECK (session_rate IS NULL OR (contract = 'PJ' AND session_rate > 0 AND hourly_rate = 0));

-- Nos fechamentos antigos, o fixo cobria toda a competência. No combinado,
-- apenas as sessões vinculadas a payout_items já receberam a parcela variável.
ALTER TABLE monthly_payouts ADD COLUMN includes_variable_sessions boolean NOT NULL DEFAULT false;
