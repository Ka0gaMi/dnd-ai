-- Who runs the fight: the chat's DM through the MCP tools, or the player's window through the act route.
ALTER TABLE encounter ADD COLUMN driver TEXT NOT NULL DEFAULT 'chat' CHECK (driver IN ('chat', 'window'));
