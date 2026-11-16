-- QR code de pareamento guardado a partir do evento QRCODE_UPDATED da Evolution. A tela lê daqui:
-- pedir o QR à Evolution a cada consulta abria outra sessão e derrubava a conexão ("conflict: replaced").
ALTER TABLE whatsapp_connections ADD COLUMN qr text, ADD COLUMN qr_at timestamptz;
