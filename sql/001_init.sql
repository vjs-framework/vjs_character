-- 001: initial vjs_characters table. This was sql/schema.sql before migrations existed.
-- Must stay idempotent, so databases created from the old schema.sql adopt it cleanly.
-- All timestamps are stored in UTC.
CREATE TABLE IF NOT EXISTS `vjs_characters` (
  `id`             CHAR(36)     NOT NULL,
  `account`        VARCHAR(100) NOT NULL,
  `first_name`     VARCHAR(50)  NOT NULL,
  `last_name`      VARCHAR(50)  NOT NULL,
  `date_of_birth`  DATE         NOT NULL,
  `gender`         VARCHAR(16)  NOT NULL,
  `model`          VARCHAR(64)  NOT NULL,
  `appearance`     LONGTEXT     NULL,
  `clothing`       LONGTEXT     NOT NULL,
  `metadata`       LONGTEXT     NOT NULL,
  `position`       LONGTEXT     NULL,
  `created_at`     DATETIME     NOT NULL,
  `updated_at`     DATETIME     NOT NULL,
  `last_played_at` DATETIME     NULL,
  `deleted_at`     DATETIME     NULL,
  PRIMARY KEY (`id`),
  KEY `idx_vjs_characters_account` (`account`, `deleted_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
