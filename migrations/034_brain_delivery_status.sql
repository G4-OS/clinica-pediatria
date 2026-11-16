-- Status de entrega informado ao brain-desk: o evento mensagem.ia traz o id da mensagem no brain
-- (guardado na execução) e brain_reported é o último status que a clínica já contou a ele.
ALTER TABLE agent_runs ADD COLUMN brain_message_id uuid;
ALTER TABLE messages ADD COLUMN brain_reported text;
CREATE INDEX messages_brain_report ON messages(created_at)
  WHERE direction='OUTBOUND' AND agent_run_id IS NOT NULL AND delivery_status IS NOT NULL
    AND brain_reported IS DISTINCT FROM delivery_status;
