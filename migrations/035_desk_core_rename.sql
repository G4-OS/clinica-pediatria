-- O motor de IA externo passou a se chamar G4 Desk Core (antes brain-desk).
-- Só nomes mudam: as colunas do status de entrega e o valor que marca as execuções feitas por ele.
ALTER TABLE agent_runs RENAME COLUMN brain_message_id TO desk_core_message_id;
ALTER TABLE messages RENAME COLUMN brain_reported TO desk_core_reported;
ALTER INDEX messages_brain_report RENAME TO messages_desk_core_report;
UPDATE agent_runs SET provider='desk-core' WHERE provider='brain';
UPDATE agent_runs SET model='desk-core' WHERE model='brain';
UPDATE agent_runs SET error_code=replace(error_code,'BRAIN_','DESK_CORE_') WHERE error_code LIKE 'BRAIN\_%';
