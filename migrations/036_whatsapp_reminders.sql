-- Lembrete de consulta na véspera: o aviso fica guardado e o worker só envia a partir de send_after.
-- reminder_for guarda o horário da consulta no momento em que o lembrete foi programado: se a consulta
-- for remarcada ou cancelada, o worker não envia o lembrete antigo (status cancelled).
ALTER TABLE whatsapp_notifications ADD COLUMN send_after timestamptz;
ALTER TABLE whatsapp_notifications ADD COLUMN reminder_for timestamptz;
ALTER TABLE whatsapp_notifications DROP CONSTRAINT whatsapp_notifications_status_check;
ALTER TABLE whatsapp_notifications ADD CONSTRAINT whatsapp_notifications_status_check
  CHECK(status IN('pending','sending','sent','failed','cancelled'));
CREATE INDEX whatsapp_notifications_due ON whatsapp_notifications(send_after) WHERE status='pending' AND send_after IS NOT NULL;
