-- Profile photos: each person uploads their own (My profile). A small square picture kept in
-- the portal, shown beside whoever owns a conversation. users.photo_at changes with each upload,
-- so a picture's address changes too and browsers never show an old one.
CREATE TABLE IF NOT EXISTS user_photos (
  user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  content_type text NOT NULL,
  data bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_at timestamptz;

-- "Still on it?": an open conversation its owner hasn't touched for an hour gets one nudge an
-- hour (held_nudged_at), and supervisors one notice past three hours (held_escalated_at).
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS held_nudged_at timestamptz;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS held_escalated_at timestamptz;
