ALTER TABLE articles ADD COLUMN preview_character_count INTEGER CHECK (preview_character_count >= 0);
