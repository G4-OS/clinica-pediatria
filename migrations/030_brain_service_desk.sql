-- Integração com o brain-desk v0.4 (service desk):
--  * cenários ganham gatilhos (frases típicas da família) que o brain cruza com a conversa antes de
--    chamar a IA;
--  * a conversa pode ficar em RESOLVED (a IA concluiu a demanda sem encerrar) e, ao encerrar,
--    guarda o desfecho (RESOLVED, ABANDONED, REDIRECTED, SPAM, OTHER) e o motivo.
ALTER TABLE ai_scenarios ADD COLUMN triggers text[] NOT NULL DEFAULT '{}';
ALTER TABLE conversations DROP CONSTRAINT conversations_stage_check;
ALTER TABLE conversations ADD CONSTRAINT conversations_stage_check
  CHECK(stage IN('TRIAGE','CLARIFYING','PROPOSAL','ACCEPTED','RESOLVED','HUMAN','COMPLETED'));
ALTER TABLE conversations
  ADD COLUMN outcome text CHECK(outcome IN('RESOLVED','ABANDONED','REDIRECTED','SPAM','OTHER')),
  ADD COLUMN close_reason text CHECK(length(close_reason)<=200);
