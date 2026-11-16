-- WhatsApp real por API não oficial (Evolution API). Um número conectado por unidade.
-- requested_by: a pessoa que conectou o número; as execuções da IA rodam em nome dela
-- (o runner confere que ela continua ativa na unidade).
CREATE TABLE whatsapp_connections(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  unit_id uuid NOT NULL,
  instance text NOT NULL UNIQUE CHECK(instance ~ '^[a-z0-9-]{3,60}$'),
  -- Segredo do endereço do webhook (/api/whatsapp/webhook?token=...).
  webhook_token text NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id),
  state text NOT NULL DEFAULT 'connecting' CHECK(state IN('connecting','open','close')),
  phone text,
  profile_name text,
  last_event_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(tenant_id,unit_id) REFERENCES units(tenant_id,id),
  UNIQUE(tenant_id,unit_id)
);

-- Contato da conversa no WhatsApp (jid do Baileys) e telefone para exibir.
ALTER TABLE conversations ADD COLUMN whatsapp_jid text, ADD COLUMN contact_phone text;
CREATE INDEX conversations_whatsapp ON conversations(tenant_id,unit_id,whatsapp_jid) WHERE whatsapp_jid IS NOT NULL;

-- Mensagens: id no WhatsApp (dedupe da entrada) e estado do envio da saída.
ALTER TABLE messages
  ADD COLUMN external_id text,
  ADD COLUMN delivery_status text CHECK(delivery_status IN('sending','sent','delivered','read','failed')),
  ADD COLUMN delivery_error text;
CREATE UNIQUE INDEX messages_external ON messages(tenant_id,external_id) WHERE external_id IS NOT NULL;
-- Saída pendente: mensagens OUTBOUND de conversas do WhatsApp ainda sem estado.
CREATE INDEX messages_whatsapp_outbox ON messages(created_at) WHERE direction='OUTBOUND' AND delivery_status IS NULL;
