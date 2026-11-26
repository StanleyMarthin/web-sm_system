CREATE TABLE IF NOT EXISTS `sms_purchase`.`vnd_wo_vendor_media` (
  `id` varchar(36) NOT NULL,
  `wov_id` varchar(36) NOT NULL,
  `media_url` text NOT NULL,
  `media_type` enum('PHOTO','VIDEO') NOT NULL DEFAULT 'PHOTO',
  `caption` varchar(255) DEFAULT NULL,
  `created_by` varchar(50) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_vendor_media_wov_created` (`wov_id`,`created_at`),
  CONSTRAINT `fk_vendor_media_wov` FOREIGN KEY (`wov_id`)
    REFERENCES `sms_purchase`.`vnd_wo_vendor` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
