-- Sugestões da clínica (nov/2026):
-- 1) CPF e empresa do plano no cadastro do paciente, para identificar o paciente quando a
--    carteirinha muda e para rastrear os vinculados a uma empresa (planos empresariais).
-- 2) Especialidade registrada em cada atendimento: um profissional com especialidade alternativa
--    (ex.: Fisioterapia e Psicomotricidade) atende as duas na mesma agenda, e a guia, o valor da
--    sessão e os relatórios passam a usar a especialidade do atendimento, não a principal do
--    profissional.
ALTER TABLE patients
  ADD COLUMN cpf text NOT NULL DEFAULT '' CHECK(cpf='' OR cpf ~ '^[0-9]{11}$'),
  ADD COLUMN company text NOT NULL DEFAULT '' CHECK(length(company)<=120);
CREATE UNIQUE INDEX patients_tenant_cpf ON patients(tenant_id,cpf) WHERE cpf<>'';
CREATE INDEX patients_tenant_company ON patients(tenant_id,lower(company)) WHERE company<>'';

ALTER TABLE appointments ADD COLUMN specialty text CHECK(specialty ~ '^[a-z][a-z0-9_]{1,29}$');
UPDATE appointments a SET specialty=p.specialty FROM professionals p WHERE p.tenant_id=a.tenant_id AND p.id=a.professional_id;
-- Quem insere sem informar (rotinas antigas, testes) recebe a especialidade principal do profissional.
CREATE FUNCTION appointment_specialty_default() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.specialty IS NULL THEN
    SELECT specialty INTO NEW.specialty FROM professionals WHERE tenant_id=NEW.tenant_id AND id=NEW.professional_id;
  END IF;
  RETURN NEW;
END$$;
CREATE TRIGGER appointments_specialty_default BEFORE INSERT ON appointments FOR EACH ROW EXECUTE FUNCTION appointment_specialty_default();
ALTER TABLE appointments ALTER COLUMN specialty SET NOT NULL;
CREATE INDEX appointments_tenant_specialty ON appointments(tenant_id,unit_id,specialty);
