-- Undo send (docs/inbox-undo-send.md): every email and text sent from the platform waits 60 seconds
-- before it goes. The message is saved with delivery_state 'scheduled' and what will be sent is kept
-- here until the outbox sends it (or someone unsends it). Files are kept as base64 in the payload.
CREATE TABLE IF NOT EXISTS outbound_holds (
  message_id bigint PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  send_at timestamptz NOT NULL,
  kind text NOT NULL DEFAULT 'reply',
  payload jsonb NOT NULL,
  claimed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS outbound_holds_due ON outbound_holds (send_at);
