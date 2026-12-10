-- NULL follows the role. A JSON object adds restrictions for this membership only.
ALTER TABLE memberships ADD COLUMN module_permissions jsonb
  CHECK (module_permissions IS NULL OR jsonb_typeof(module_permissions) = 'object');

-- A shared login requires proof of mailbox control for the current address.
ALTER TABLE users ADD COLUMN verified_email text;
ALTER TABLE access_tokens ADD COLUMN mail_id uuid REFERENCES email_outbox(id) ON DELETE SET NULL;
