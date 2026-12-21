-- The team signature changed for everyone (name, Customer Service Rep, the main line, info@urbanmop.ca,
-- the refer-a-friend offer). A team signature saved in Support settings before this would keep the old
-- one, so it is cleared once and everyone gets the new default. Edit it again in Support settings ->
-- My email signature. Runs once, like every migration.
DELETE FROM workspace_settings WHERE key = 'team_signature';
