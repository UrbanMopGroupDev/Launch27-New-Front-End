-- Pictures on internal notes: screenshots pasted or added to a note, kept in the portal (they are
-- never sent to a customer or cleaner). Each belongs to one note and goes with it when the note
-- is deleted. The note lists its pictures in messages.meta.images ({ id, filename, type, size }).
CREATE TABLE IF NOT EXISTS note_images (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id bigint NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename text NOT NULL,
  content_type text NOT NULL,
  size integer NOT NULL,
  data bytea NOT NULL,
  created_by bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS note_images_message ON note_images (message_id);
