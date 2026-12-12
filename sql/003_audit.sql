-- 003: audit log (requirements §12). One row per audited change to a character.
-- Deliberately no foreign key: rows outlive the character when it's purged (AUD-4).
-- Metadata writes and position saves are not audited (AUD-3). All timestamps are UTC.
CREATE TABLE IF NOT EXISTS `vjs_character_audit` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `character_id`   CHAR(36)        NOT NULL,
  `account`        VARCHAR(100)    NOT NULL,
  `action`         VARCHAR(32)     NOT NULL,
  `actor_resource` VARCHAR(64)     NOT NULL,
  `actor_src`      INT             NULL,
  `details`        LONGTEXT        NULL,
  `created_at`     DATETIME(3)     NOT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_vjs_character_audit_character` (`character_id`, `id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
