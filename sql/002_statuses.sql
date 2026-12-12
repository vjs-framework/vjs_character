-- 002: character statuses (requirements §10). Annotations other modules (jail, medical…) put on a
-- character; they can block loading and/or deleting it. All timestamps are UTC.
-- Rows are hard-deleted with their character (purge); soft-deleted characters' statuses are
-- simply never read. `key` is a reserved word, so it's always quoted.
-- created_at/updated_at have millisecond precision: "most recently updated" breaks severity ties
-- in display order, and statuses are often set in bursts within the same second.
CREATE TABLE IF NOT EXISTS `vjs_character_statuses` (
  `character_id`  CHAR(36)     NOT NULL,
  `owner`         VARCHAR(64)  NOT NULL,
  `key`           VARCHAR(64)  NOT NULL,
  `label`         VARCHAR(100) NOT NULL,
  `detail`        VARCHAR(500) NULL,
  `severity`      VARCHAR(16)  NOT NULL,
  `blocks_load`   TINYINT(1)   NOT NULL DEFAULT 0,
  `blocks_delete` TINYINT(1)   NOT NULL DEFAULT 0,
  `expires_at`    DATETIME     NULL,
  `created_at`    DATETIME(3)  NOT NULL,
  `updated_at`    DATETIME(3)  NOT NULL,
  PRIMARY KEY (`character_id`, `owner`, `key`),
  KEY `idx_vjs_character_statuses_expires` (`expires_at`),
  CONSTRAINT `fk_vjs_character_statuses_character`
    FOREIGN KEY (`character_id`) REFERENCES `vjs_characters` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
