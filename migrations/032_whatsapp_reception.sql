-- A IA faz o papel da recepção no WhatsApp: cadastra o paciente, agenda e avisa o profissional.
-- Avisos para números que não são a conversa (o WhatsApp do profissional), enviados pelo worker.
CREATE TABLE whatsapp_notifications(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  unit_id uuid NOT NULL,
  to_phone text NOT NULL CHECK(to_phone ~ '^[0-9]{10,15}$'),
  to_name text NOT NULL DEFAULT '',
  content text NOT NULL CHECK(length(content) BETWEEN 1 AND 4000),
  kind text NOT NULL DEFAULT 'APPOINTMENT',
  appointment_id uuid,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN('pending','sending','sent','failed')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  FOREIGN KEY(tenant_id,unit_id) REFERENCES units(tenant_id,id)
);
CREATE INDEX whatsapp_notifications_pending ON whatsapp_notifications(created_at) WHERE status='pending';
