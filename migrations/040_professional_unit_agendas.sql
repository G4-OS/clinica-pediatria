-- Cada agenda mantém sua unidade, sala, expediente e histórico. Vínculos são explícitos.
ALTER TABLE professionals ADD COLUMN person_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE professionals ADD UNIQUE (tenant_id, person_id, unit_id);
ALTER TABLE appointments ADD COLUMN professional_person_id uuid;
UPDATE appointments a SET professional_person_id=p.person_id
  FROM professionals p WHERE p.tenant_id=a.tenant_id AND p.id=a.professional_id;
ALTER TABLE appointments ALTER COLUMN professional_person_id SET NOT NULL;

CREATE FUNCTION appointment_set_person() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT person_id INTO STRICT NEW.professional_person_id FROM professionals
    WHERE tenant_id=NEW.tenant_id AND unit_id=NEW.unit_id AND id=NEW.professional_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER appointment_person BEFORE INSERT OR UPDATE OF professional_id,tenant_id,unit_id,professional_person_id
  ON appointments FOR EACH ROW EXECUTE FUNCTION appointment_set_person();

-- Atendimentos em grupo continuam possíveis na mesma unidade. Unidades distintas são incompatíveis.
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE appointments ADD CONSTRAINT appointment_cross_unit_overlap EXCLUDE USING gist (
  professional_person_id WITH =, unit_id WITH <>, tstzrange(starts_at,ends_at,'[)') WITH &&
) WHERE (status NOT IN ('CANCELLED','ABSENT'));
