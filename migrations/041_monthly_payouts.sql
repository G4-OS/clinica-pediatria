-- O valor nulo mantém o contrato por hora dos cadastros existentes.
ALTER TABLE professionals ADD COLUMN monthly_rate numeric(12,2)
  CHECK (monthly_rate IS NULL OR (monthly_rate > 0 AND hourly_rate = 0 AND contract = 'PJ'));
CREATE UNIQUE INDEX professionals_one_monthly_agenda ON professionals(tenant_id,person_id)
  WHERE active AND monthly_rate IS NOT NULL;

CREATE TABLE monthly_payouts (
  tenant_id uuid NOT NULL,
  person_id uuid NOT NULL,
  professional_id uuid NOT NULL,
  ledger_id uuid NOT NULL UNIQUE,
  period_from date NOT NULL,
  period_to date NOT NULL,
  base_amount numeric(12,2) NOT NULL CHECK (base_amount > 0),
  CHECK (period_from <= period_to),
  FOREIGN KEY (tenant_id,professional_id) REFERENCES professionals(tenant_id,id),
  FOREIGN KEY (tenant_id,ledger_id) REFERENCES ledger(tenant_id,id),
  PRIMARY KEY (tenant_id,person_id,period_to),
  EXCLUDE USING gist (tenant_id WITH =, person_id WITH =, daterange(period_from,period_to,'[]') WITH &&)
);
CREATE TRIGGER protect_monthly_payouts BEFORE UPDATE OR DELETE ON monthly_payouts
  FOR EACH ROW EXECUTE FUNCTION immutable_history();
