-- Empty isolated development schema. No production accounts or operational data.
CREATE DATABASE IF NOT EXISTS `sms_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE IF NOT EXISTS `sms_purchase` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE IF NOT EXISTS `sms_warehouse` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE IF NOT EXISTS `sms_log` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE IF NOT EXISTS `sms_client` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE IF NOT EXISTS `sms_local_setup` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `cars` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `unit_name` varchar(255) NOT NULL,
  `vin_number` varchar(100) DEFAULT NULL,
  `police_number` varchar(50) DEFAULT NULL,
  `customer_name` varchar(255) DEFAULT NULL,
  `vehicle_year` smallint unsigned DEFAULT NULL,
  `engine_number` varchar(255) DEFAULT NULL,
  `vehicle_color` varchar(255) DEFAULT NULL,
  `vehicle_notes` text,
  `has_bpkb` tinyint(1) DEFAULT NULL,
  `has_stnk` tinyint(1) DEFAULT NULL,
  `stnk_tax_due_date` date DEFAULT NULL,
  `bpkb_tax_due_date` date DEFAULT NULL,
  `restoration_type` enum('FULL_RESTORATION','PARTIAL_RESTORATION') NOT NULL DEFAULT 'FULL_RESTORATION',
  `is_margin` tinyint(1) DEFAULT '1',
  `contract_delivery_date` date DEFAULT NULL,
  `incoming_date` date DEFAULT NULL,
  `revision_contract` date DEFAULT NULL,
  `target_delivery_date` date DEFAULT NULL,
  `delivered_at` datetime DEFAULT NULL,
  `division_progress_summary` json DEFAULT NULL,
  `status` enum('PLAN','ON_PROGRESS','HOLD','DONE') NOT NULL DEFAULT 'PLAN',
  `cover_photo_url` text,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `update_at` timestamp NULL DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_cars_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `catalog_components` (
  `id` int unsigned NOT NULL,
  `code` varchar(30) NOT NULL,
  `component_name` varchar(100) NOT NULL,
  `description` text,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_catalog_components_code` (`code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `planning_targets` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `period_start` date NOT NULL,
  `period_end` date NOT NULL,
  `unit_id` varchar(36) DEFAULT NULL,
  `target_output` text,
  `target_hours` float NOT NULL DEFAULT '0',
  `target_finish_date` date DEFAULT NULL,
  `priority` enum('NORMAL','IMPORTANT','URGENT') NOT NULL DEFAULT 'NORMAL',
  `risk_level` enum('LOW','MEDIUM','HIGH','CRITICAL') NOT NULL DEFAULT 'LOW',
  `status` enum('DRAFT','REVIEW','RELEASED','CANCELLED') NOT NULL DEFAULT 'DRAFT',
  `created_by` varchar(50) DEFAULT NULL,
  `released_by` varchar(50) DEFAULT NULL,
  `released_at` timestamp NULL DEFAULT NULL,
  `notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_planning_targets_period` (`period_start`,`period_end`),
  KEY `idx_planning_targets_unit` (`unit_id`),
  KEY `idx_planning_targets_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_audit_log` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `actor_id` varchar(50) DEFAULT NULL,
  `actor_name` varchar(255) NOT NULL,
  `action` varchar(100) NOT NULL,
  `module` varchar(50) NOT NULL,
  `record_id` varchar(36) DEFAULT NULL,
  `old_value` json DEFAULT NULL,
  `new_value` json DEFAULT NULL,
  `ip_address` varchar(50) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_actor` (`actor_id`),
  KEY `idx_audit_module` (`module`,`created_at` DESC),
  KEY `idx_audit_record` (`record_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_bubut_invoice` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `invoice_no` varchar(64) NOT NULL,
  `invoice_type` enum('DIREKSI','CUSTOMER') NOT NULL,
  `status` enum('RELEASED','CANCELLED') NOT NULL DEFAULT 'RELEASED',
  `active_invoice_key` varchar(128) DEFAULT NULL,
  `sales_invoice_date` date NOT NULL,
  `wo_date` date DEFAULT NULL,
  `source_wo_id` varchar(64) DEFAULT NULL,
  `source_wob_no` varchar(64) DEFAULT NULL,
  `head_project_name` varchar(160) DEFAULT NULL,
  `po_no` varchar(128) DEFAULT NULL,
  `po_date` date DEFAULT NULL,
  `car_id` varchar(64) DEFAULT NULL,
  `car_type` varchar(255) DEFAULT NULL,
  `sparepart_name` varchar(255) DEFAULT NULL,
  `qty` decimal(12,2) DEFAULT NULL,
  `qty_unit` varchar(32) DEFAULT NULL,
  `operator_name` varchar(160) DEFAULT NULL,
  `division_name` varchar(160) DEFAULT NULL,
  `total_work_minutes` int NOT NULL DEFAULT '0',
  `total_work_hour_text` varchar(32) DEFAULT NULL,
  `total_work_hour_decimal` decimal(12,4) NOT NULL DEFAULT '0.0000',
  `power_watt` decimal(12,2) NOT NULL DEFAULT '7500.00',
  `power_cost_kwh` decimal(12,2) NOT NULL DEFAULT '1444.00',
  `working_hour_total` decimal(18,2) NOT NULL DEFAULT '0.00',
  `material_total` decimal(18,2) NOT NULL DEFAULT '0.00',
  `total_price_bubut` decimal(18,2) NOT NULL DEFAULT '0.00',
  `markup_percent` decimal(8,2) NOT NULL DEFAULT '235.00',
  `markup_multiplier` decimal(8,4) NOT NULL DEFAULT '3.3500',
  `price_after_markup` decimal(18,2) DEFAULT NULL,
  `rounding_step` int NOT NULL DEFAULT '1000',
  `price_rounding` decimal(18,2) DEFAULT NULL,
  `material_use_json` json DEFAULT NULL,
  `working_hours_json` json DEFAULT NULL,
  `picture_urls_json` json DEFAULT NULL,
  `process_detail_text` text,
  `source_snapshot_json` json DEFAULT NULL,
  `released_by` varchar(64) NOT NULL,
  `released_by_name` varchar(160) DEFAULT NULL,
  `released_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `printed_count` int NOT NULL DEFAULT '0',
  `last_printed_at` datetime DEFAULT NULL,
  `cancelled_by` varchar(64) DEFAULT NULL,
  `cancelled_by_name` varchar(160) DEFAULT NULL,
  `cancelled_at` datetime DEFAULT NULL,
  `cancel_reason` text,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sm_bubut_invoice_no` (`invoice_no`),
  UNIQUE KEY `uq_sm_bubut_invoice_active_key` (`active_invoice_key`),
  KEY `idx_sm_bubut_invoice_source_wob` (`source_wob_no`),
  KEY `idx_sm_bubut_invoice_source_wo` (`source_wo_id`),
  KEY `idx_sm_bubut_invoice_type_status` (`invoice_type`,`status`),
  KEY `idx_sm_bubut_invoice_sales_date` (`sales_invoice_date`),
  KEY `idx_sm_bubut_invoice_car` (`car_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_divisi` (
  `id` int NOT NULL AUTO_INCREMENT,
  `name` varchar(100) NOT NULL,
  `code` varchar(10) NOT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `isteknis` tinyint(1) NOT NULL DEFAULT '1',
  `parent_id` int DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `code` (`code`),
  KEY `fk_divisi_parent` (`parent_id`),
  CONSTRAINT `fk_divisi_parent` FOREIGN KEY (`parent_id`) REFERENCES `sm_divisi` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_qc_final_approvals` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `car_id` varchar(36) NOT NULL,
  `approved_by` varchar(50) DEFAULT NULL,
  `approved_by_name` varchar(100) DEFAULT NULL,
  `notes` text,
  `approved_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sm_qc_final_approvals_car` (`car_id`),
  KEY `idx_sm_qc_final_approvals_actor` (`approved_by`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_role` (
  `id` int NOT NULL AUTO_INCREMENT,
  `role_name` varchar(50) NOT NULL,
  `description` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `role_name` (`role_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_spk_header` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `spk_number` varchar(50) NOT NULL,
  `spk_date` date NOT NULL,
  `status` enum('DRAFT','SUBMITTED','APPROVED','REJECTED','ACTIVE','DONE') NOT NULL DEFAULT 'DRAFT',
  `total_units` int NOT NULL DEFAULT '0',
  `total_hours` float NOT NULL DEFAULT '0',
  `created_by_employee_id` varchar(50) DEFAULT NULL,
  `created_by_name` varchar(255) NOT NULL,
  `approved_by_employee_id` varchar(50) DEFAULT NULL,
  `approved_by_name` varchar(255) DEFAULT NULL,
  `reject_reason` text,
  `notes` text,
  `submitted_at` timestamp NULL DEFAULT NULL,
  `approved_at` timestamp NULL DEFAULT NULL,
  `activated_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `spk_number` (`spk_number`),
  KEY `idx_spkh_date` (`spk_date`),
  KEY `idx_spkh_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_unit_media` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `car_id` varchar(36) NOT NULL,
  `folder_id` varchar(36) NOT NULL,
  `media_type` enum('PHOTO','VIDEO','REFERENCE') NOT NULL,
  `source` enum('UPLOAD','GOOGLE_DRIVE','LINK') NOT NULL,
  `media_url` text NOT NULL,
  `caption` varchar(255) DEFAULT NULL,
  `is_cover` tinyint(1) NOT NULL DEFAULT '0',
  `created_by` varchar(50) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_unit_media_car` (`car_id`,`created_at`),
  KEY `idx_unit_media_folder` (`folder_id`,`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_unit_media_folders` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `car_id` varchar(36) NOT NULL,
  `name` varchar(100) NOT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `created_by` varchar(50) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_unit_media_folder_name` (`car_id`,`name`),
  KEY `idx_unit_media_folder_car` (`car_id`,`sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_weekly_plan` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `week_start_date` date NOT NULL,
  `target_hours` float NOT NULL,
  `target_income` decimal(14,2) DEFAULT NULL,
  `labour_rate` decimal(14,2) DEFAULT NULL,
  `created_by` varchar(50) NOT NULL,
  `notes` text,
  `status` enum('DRAFT','PUBLISHED','CLOSED') NOT NULL DEFAULT 'DRAFT',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_wplan_week` (`week_start_date`),
  KEY `idx_wplan_status` (`status`),
  KEY `idx_wplan_created_by` (`created_by`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_weekly_work_config` (
  `id` varchar(36) NOT NULL,
  `week_start_date` date NOT NULL,
  `weekday_hours` float NOT NULL DEFAULT '8',
  `saturday_hours` float NOT NULL DEFAULT '5',
  `sunday_hours` float NOT NULL DEFAULT '0',
  `weekday_overtime_hours` float NOT NULL DEFAULT '5',
  `saturday_overtime_hours` float NOT NULL DEFAULT '3',
  `sunday_overtime_hours` float NOT NULL DEFAULT '0',
  `efficiency_factor` float NOT NULL DEFAULT '1',
  `qc_buffer_days` int NOT NULL DEFAULT '1',
  `created_by` varchar(50) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_week_start_date` (`week_start_date`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sys_permissions` (
  `id` int NOT NULL AUTO_INCREMENT,
  `permission_code` varchar(100) NOT NULL,
  `description` varchar(255) DEFAULT NULL,
  `module_name` varchar(50) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `permission_code` (`permission_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_purchase`;
CREATE TABLE IF NOT EXISTS `pur_pr_header` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `pr_number` varchar(50) NOT NULL,
  `car_id` varchar(36) DEFAULT NULL,
  `car_name` varchar(255) DEFAULT NULL,
  `requested_by` varchar(36) NOT NULL,
  `requested_by_name` varchar(255) NOT NULL,
  `division_name` varchar(100) NOT NULL,
  `target_date` date DEFAULT NULL,
  `priority` varchar(20) DEFAULT 'NORMAL',
  `acc_tracking` enum('PENDING_ADV','PENDING_KP','PENDING_MP','PENDING_PUR','APPROVED') NOT NULL DEFAULT 'PENDING_ADV',
  `status` enum('OPEN','HUNTING','ORDERED','ARRIVED','NOT_FOUND','REJECTED','CANCELLED') DEFAULT NULL,
  `notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_pr_number` (`pr_number`),
  KEY `idx_prh_car` (`car_id`),
  KEY `idx_prh_acc` (`acc_tracking`),
  KEY `idx_prh_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_purchase`;
CREATE TABLE IF NOT EXISTS `pur_vendors` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `vendor_name` varchar(255) NOT NULL,
  `vendor_type` enum('TOKO','SUPPLIER','BENGKEL_LUAR') NOT NULL DEFAULT 'TOKO',
  `contact_phone` varchar(50) DEFAULT NULL,
  `address` text,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_warehouse`;
CREATE TABLE IF NOT EXISTS `wh_item_master` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `item_code` varchar(50) DEFAULT NULL,
  `item_name` varchar(255) NOT NULL,
  `item_category` enum('TOOLS','BAHAN','SPARE_PART','CONSUMABLE') NOT NULL,
  `uom` varchar(30) DEFAULT NULL,
  `description` text,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_by` varchar(36) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wim_name` (`item_name`),
  KEY `idx_wim_category` (`item_category`),
  KEY `idx_wim_code` (`item_code`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_warehouse`;
CREATE TABLE IF NOT EXISTS `wh_material_prices` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `item_name` varchar(255) NOT NULL,
  `item_code` varchar(50) DEFAULT NULL,
  `item_category` enum('TOOLS','BAHAN','SPARE_PART','CONSUMABLE') NOT NULL DEFAULT 'BAHAN',
  `uom` varchar(30) DEFAULT NULL,
  `price_per_unit` decimal(14,2) NOT NULL,
  `vendor_id` varchar(36) DEFAULT NULL,
  `vendor_name` varchar(255) DEFAULT NULL,
  `effective_date` date NOT NULL,
  `expired_date` date DEFAULT NULL,
  `created_by` varchar(36) DEFAULT NULL,
  `created_by_name` varchar(255) DEFAULT NULL,
  `notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wmp_name` (`item_name`),
  KEY `idx_wmp_category` (`item_category`),
  KEY `idx_wmp_effective` (`effective_date`),
  KEY `idx_wmp_vendor` (`vendor_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_warehouse`;
CREATE TABLE IF NOT EXISTS `wh_storage_locations` (
  `id` int NOT NULL AUTO_INCREMENT,
  `location_type` enum('GUDANG','WORKSHOP','UNIT') NOT NULL,
  `zone` varchar(100) DEFAULT NULL,
  `rack` varchar(30) DEFAULT NULL,
  `shelf` varchar(30) DEFAULT NULL,
  `label` varchar(200) NOT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `location_code` varchar(10) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_wsl_type` (`location_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_log`;
CREATE TABLE IF NOT EXISTS `log_audit_trails` (
  `id` bigint NOT NULL AUTO_INCREMENT,
  `source_db` enum('sms_db','sms_warehouse','sms_purchase','sm_system') NOT NULL DEFAULT 'sm_system',
  `table_name` varchar(100) NOT NULL,
  `record_id` varchar(36) NOT NULL,
  `action` enum('INSERT','UPDATE','DELETE') NOT NULL,
  `performed_by` varchar(36) DEFAULT NULL,
  `performed_name` varchar(255) DEFAULT NULL,
  `performed_role` varchar(50) DEFAULT NULL,
  `old_data` json DEFAULT NULL,
  `new_data` json DEFAULT NULL,
  `change_reason` text,
  `ip_address` varchar(45) DEFAULT NULL,
  `user_agent` varchar(500) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_lat_source` (`source_db`,`table_name`),
  KEY `idx_lat_record` (`table_name`,`record_id`),
  KEY `idx_lat_by` (`performed_by`),
  KEY `idx_lat_time` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci ROW_FORMAT=COMPRESSED;

USE `sms_log`;
CREATE TABLE IF NOT EXISTS `sm_audit_log` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `actor_id` varchar(50) DEFAULT NULL,
  `actor_name` varchar(255) NOT NULL,
  `action` varchar(100) NOT NULL,
  `module` varchar(50) NOT NULL,
  `record_id` varchar(36) DEFAULT NULL,
  `old_value` json DEFAULT NULL,
  `new_value` json DEFAULT NULL,
  `ip_address` varchar(50) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_audit_actor` (`actor_id`),
  KEY `idx_audit_module` (`module`,`created_at` DESC),
  KEY `idx_audit_record` (`record_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_log`;
CREATE TABLE IF NOT EXISTS `sm_notification_log` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `target_type` enum('employee','role','division','all') NOT NULL,
  `target_value` json DEFAULT NULL,
  `title` varchar(255) NOT NULL,
  `body` text,
  `data_payload` json DEFAULT NULL,
  `sent_count` int NOT NULL DEFAULT '0',
  `failed_count` int NOT NULL DEFAULT '0',
  `source_service` varchar(50) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_snl_created` (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_client`;
CREATE TABLE IF NOT EXISTS `sm_client_access` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `access_code` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `url_verifying` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `token_expires_at` datetime DEFAULT NULL,
  `token_used_at` datetime DEFAULT NULL,
  `owner_name` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `owner_slug` varchar(100) COLLATE utf8mb4_unicode_ci NOT NULL,
  `car_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `is_active` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sm_client_access_car_id` (`car_id`),
  KEY `idx_sm_client_access_owner_slug` (`owner_slug`),
  KEY `idx_sm_client_access_token_expiry` (`url_verifying`,`token_expires_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

USE `sms_client`;
CREATE TABLE IF NOT EXISTS `sm_client_progress_timeline` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `car_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `timeline_type` enum('CUSTOMER_VISIT','GENERAL_PROGRESS','PROFESSIONAL_DOCUMENTATION') COLLATE utf8mb4_unicode_ci NOT NULL,
  `date_visit` date NOT NULL,
  `bulan_periode` tinyint GENERATED ALWAYS AS (month(`date_visit`)) VIRTUAL,
  `title` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `keterangan` varchar(255) COLLATE utf8mb4_unicode_ci NOT NULL,
  `status` enum('pending','on_progress','done') COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `workflow_status` enum('DRAFT','WAITING_APPROVAL','APPROVED','REJECTED','PUBLISHED') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'DRAFT',
  `media_url` text COLLATE utf8mb4_unicode_ci,
  `submitted_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `submitted_at` datetime DEFAULT NULL,
  `approval_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approval_at` datetime DEFAULT NULL,
  `approval_notes` text COLLATE utf8mb4_unicode_ci,
  `rejection_reason` text COLLATE utf8mb4_unicode_ci,
  `published_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `published_at` datetime DEFAULT NULL,
  `unpublished_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `unpublished_at` datetime DEFAULT NULL,
  `unpublish_reason` text COLLATE utf8mb4_unicode_ci,
  `create_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `create_at` timestamp NULL DEFAULT NULL,
  `update_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `update_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sm_client_progress_timeline_car_id` (`car_id`),
  KEY `idx_sm_client_progress_timeline_workflow` (`car_id`,`workflow_status`,`date_visit`),
  KEY `idx_bulan_periode` (`bulan_periode`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

USE `sms_client`;
CREATE TABLE IF NOT EXISTS `sm_periode_progress` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `date_start` datetime NOT NULL,
  `date_end` datetime NOT NULL,
  `summary` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `workflow_status` enum('DRAFT','WAITING_APPROVAL','APPROVED','REJECTED','PUBLISHED') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'DRAFT',
  `panel_id` int DEFAULT NULL,
  `jobdesc_actual_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `status` enum('on_progress','pending','done') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'pending',
  `progress` decimal(5,2) DEFAULT NULL,
  `media_url` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approval_status` tinyint(1) DEFAULT '0',
  `submitted_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `submitted_at` datetime DEFAULT NULL,
  `approval_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approval_at` datetime DEFAULT NULL,
  `approval_notes` text COLLATE utf8mb4_unicode_ci,
  `rejection_reason` text COLLATE utf8mb4_unicode_ci,
  `published_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `published_at` datetime DEFAULT NULL,
  `unpublished_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `unpublished_at` datetime DEFAULT NULL,
  `unpublish_reason` text COLLATE utf8mb4_unicode_ci,
  `create_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `create_at` timestamp NULL DEFAULT NULL,
  `update_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `update_at` timestamp NULL DEFAULT NULL,
  `is_published` tinyint(1) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sm_periode_progress_panel_id` (`panel_id`),
  KEY `idx_sm_periode_progress_jobdesc_actual_id` (`jobdesc_actual_id`),
  KEY `idx_sm_periode_progress_workflow` (`workflow_status`,`date_start`,`date_end`),
  CONSTRAINT `chk_sm_periode_progress_dates` CHECK ((`date_end` >= `date_start`))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

USE `sms_local_setup`;
CREATE TABLE IF NOT EXISTS installation (
  id INT PRIMARY KEY, schema_version INT NOT NULL, project_name VARCHAR(50) NOT NULL,
  environment VARCHAR(20) NOT NULL, server_uuid VARCHAR(36) NOT NULL
);

USE `sms_local_setup`;
CREATE TABLE IF NOT EXISTS `login_names` (
  login_name VARCHAR(50) PRIMARY KEY, employee_id VARCHAR(50) NOT NULL UNIQUE
);

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `catalog_panels` (
  `id` int unsigned NOT NULL AUTO_INCREMENT,
  `car_id` varchar(100) DEFAULT NULL,
  `component_id` int unsigned NOT NULL,
  `panel_name` varchar(150) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_catalog_panels_car_component_name` (`car_id`,`component_id`,`panel_name`),
  KEY `idx_catalog_panels_component` (`component_id`),
  KEY `idx_catalog_panels_car_component` (`car_id`,`component_id`),
  CONSTRAINT `fk_catalog_panels_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_catalog_panels_cutover_component` FOREIGN KEY (`component_id`) REFERENCES `catalog_components` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `master_job_types` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `division_id` int DEFAULT NULL,
  `job_name` varchar(255) NOT NULL,
  `is_teknis` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  KEY `division_id` (`division_id`),
  CONSTRAINT `master_job_types_ibfk_1` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `overtime_recommendations` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `planning_target_id` varchar(36) NOT NULL,
  `unit_id` varchar(36) DEFAULT NULL,
  `division_id` int NOT NULL,
  `shortage_hours` float NOT NULL DEFAULT '0',
  `recommended_overtime_hours` float NOT NULL DEFAULT '0',
  `reason` text NOT NULL,
  `status` enum('RECOMMENDED','APPROVED','REJECTED','CONVERTED_TO_SPL') NOT NULL DEFAULT 'RECOMMENDED',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_or_target` (`planning_target_id`),
  KEY `idx_or_unit` (`unit_id`),
  KEY `idx_or_division` (`division_id`),
  KEY `idx_or_status` (`status`),
  CONSTRAINT `fk_or_target` FOREIGN KEY (`planning_target_id`) REFERENCES `planning_targets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `planning_target_divisions` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `planning_target_id` varchar(36) NOT NULL,
  `car_id` varchar(36) NOT NULL,
  `division_id` int NOT NULL,
  `target_output` text NOT NULL,
  `target_hours` float NOT NULL DEFAULT '0',
  `target_finish_date` date NOT NULL,
  `priority` enum('NORMAL','IMPORTANT','URGENT') NOT NULL DEFAULT 'NORMAL',
  `risk_level` enum('LOW','MEDIUM','HIGH','CRITICAL') NOT NULL DEFAULT 'LOW',
  `available_capacity_hours` float NOT NULL DEFAULT '0',
  `shortage_hours` float NOT NULL DEFAULT '0',
  `recommendation` enum('SPK','SPK_WITH_SPL','HOLD','REVISE_TARGET') NOT NULL DEFAULT 'SPK',
  `notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_ptd_target` (`planning_target_id`),
  KEY `idx_ptd_car` (`car_id`),
  KEY `idx_ptd_division` (`division_id`),
  CONSTRAINT `fk_ptd_target` FOREIGN KEY (`planning_target_id`) REFERENCES `planning_targets` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_employee` (
  `employee_id` varchar(50) NOT NULL,
  `full_name` varchar(255) NOT NULL,
  `email` varchar(100) DEFAULT NULL,
  `password_hash` varchar(255) NOT NULL,
  `role_id` int DEFAULT NULL,
  `division_id` int DEFAULT NULL,
  `grade` varchar(50) DEFAULT NULL,
  `is_active` tinyint(1) DEFAULT '1',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `photo_url` varchar(255) DEFAULT NULL,
  UNIQUE KEY `employee_id` (`employee_id`),
  UNIQUE KEY `email` (`email`),
  KEY `division_id` (`division_id`),
  KEY `role_id` (`role_id`),
  CONSTRAINT `sm_employee_ibfk_1` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE SET NULL,
  CONSTRAINT `sm_employee_ibfk_2` FOREIGN KEY (`role_id`) REFERENCES `sm_role` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_spk_detail` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `spk_id` varchar(36) NOT NULL,
  `plan_id` varchar(36) DEFAULT NULL,
  `unit_name_snapshot` varchar(255) NOT NULL,
  `division_name_snapshot` varchar(100) NOT NULL,
  `job_name_snapshot` varchar(255) NOT NULL,
  `pic_name_snapshot` varchar(255) NOT NULL,
  `target_hours_snapshot` float NOT NULL,
  `target_date_snapshot` date NOT NULL,
  `approval_state` enum('PENDING','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING',
  `approval_note` text,
  `approved_by_employee_id` varchar(50) DEFAULT NULL,
  `approved_by_name` varchar(255) DEFAULT NULL,
  `approved_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_spkd_spk` (`spk_id`),
  KEY `idx_spkd_plan` (`plan_id`),
  KEY `idx_spkd_date` (`target_date_snapshot`),
  CONSTRAINT `fk_sm_spk_detail_header` FOREIGN KEY (`spk_id`) REFERENCES `sm_spk_header` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_unit_budgets` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `car_id` varchar(36) NOT NULL,
  `division_id` int NOT NULL,
  `pm_allocated_hours` float DEFAULT '0',
  `kd_allocated_hours` float DEFAULT '0',
  `pm_notes` text,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `car_id` (`car_id`),
  KEY `division_id` (`division_id`),
  CONSTRAINT `sm_unit_budgets_ibfk_1` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_unit_budgets_ibfk_2` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_weekly_plan_division_inputs` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `plan_id` varchar(36) NOT NULL,
  `division_id` int NOT NULL,
  `member_count` int NOT NULL DEFAULT '0',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_wpdi_plan_div` (`plan_id`,`division_id`),
  KEY `idx_wpdi_plan` (`plan_id`),
  KEY `idx_wpdi_div` (`division_id`),
  CONSTRAINT `fk_wpdi_div` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_wpdi_plan` FOREIGN KEY (`plan_id`) REFERENCES `sm_weekly_plan` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_weekly_plan_overtime` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `plan_id` varchar(36) NOT NULL,
  `division_id` int NOT NULL,
  `overtime_date` date NOT NULL,
  `day_type` enum('WEEKDAY','SATURDAY','SUNDAY') NOT NULL,
  `overtime_hours` float NOT NULL,
  `member_count` int NOT NULL,
  `include_head` tinyint(1) NOT NULL DEFAULT '0',
  `notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_wpo_div_date` (`plan_id`,`division_id`,`overtime_date`),
  KEY `idx_wpo_plan` (`plan_id`),
  KEY `idx_wpo_div` (`division_id`),
  CONSTRAINT `fk_wpo_div` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_wpo_plan` FOREIGN KEY (`plan_id`) REFERENCES `sm_weekly_plan` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_weekly_plan_units` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `plan_id` varchar(36) NOT NULL,
  `car_id` varchar(36) NOT NULL,
  `division_id` int NOT NULL,
  `allocated_hours` float NOT NULL DEFAULT '0',
  `priority_rank` int DEFAULT NULL,
  `notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_wpu_plan_car_div` (`plan_id`,`car_id`,`division_id`),
  KEY `idx_wpu_plan` (`plan_id`),
  KEY `idx_wpu_car` (`car_id`),
  KEY `idx_wpu_div` (`division_id`),
  CONSTRAINT `fk_wpu_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_wpu_div` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_wpu_plan` FOREIGN KEY (`plan_id`) REFERENCES `sm_weekly_plan` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `summary_division_monitoring` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `division_id` int NOT NULL,
  `car_id` varchar(36) NOT NULL,
  `total_man_hours_spent` float DEFAULT '0',
  `avg_progress_percentage` int DEFAULT '0',
  `count_panel_plan` int DEFAULT '0',
  `count_panel_op` int DEFAULT '0',
  `count_panel_done` int DEFAULT '0',
  `last_updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `division_id` (`division_id`),
  KEY `car_id` (`car_id`),
  CONSTRAINT `summary_division_monitoring_ibfk_1` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE CASCADE,
  CONSTRAINT `summary_division_monitoring_ibfk_2` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sys_role_permissions` (
  `role_id` int NOT NULL,
  `permission_id` int NOT NULL,
  PRIMARY KEY (`role_id`,`permission_id`),
  KEY `permission_id` (`permission_id`),
  CONSTRAINT `sys_role_permissions_ibfk_1` FOREIGN KEY (`role_id`) REFERENCES `sm_role` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sys_role_permissions_ibfk_2` FOREIGN KEY (`permission_id`) REFERENCES `sys_permissions` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sys_role_profiles` (
  `role_id` int NOT NULL,
  `role_level` int NOT NULL DEFAULT '100',
  `scope_basis` enum('GLOBAL','ASSIGNED_DIVISIONS','ASSIGNED_UNITS','OWN_DIVISION','SELF_ONLY') NOT NULL DEFAULT 'OWN_DIVISION',
  `web_enabled` tinyint(1) NOT NULL DEFAULT '1',
  `mobile_enabled` tinyint(1) NOT NULL DEFAULT '1',
  `approval_rank` int DEFAULT NULL,
  `notes` varchar(255) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`role_id`),
  CONSTRAINT `fk_sys_role_profiles_role` FOREIGN KEY (`role_id`) REFERENCES `sm_role` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sys_role_scope_presets` (
  `role_id` int NOT NULL,
  `division_mode` enum('NONE','OWN_DIVISION','ASSIGNED_DIVISIONS','GLOBAL') NOT NULL DEFAULT 'OWN_DIVISION',
  `division_ids_json` json DEFAULT NULL,
  `unit_mode` enum('NONE','ASSIGNED_UNITS','GLOBAL') NOT NULL DEFAULT 'NONE',
  `unit_ids_json` json DEFAULT NULL,
  `created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`role_id`),
  CONSTRAINT `fk_role_scope_presets_role` FOREIGN KEY (`role_id`) REFERENCES `sm_role` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `unit_additional_items` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `car_id` varchar(36) NOT NULL,
  `component_id` int unsigned NOT NULL,
  `component_name` varchar(100) DEFAULT NULL,
  `panel_name` varchar(150) NOT NULL,
  `item_name` varchar(150) NOT NULL,
  `part_number` varchar(100) DEFAULT NULL,
  `description` text,
  `qty` decimal(12,2) DEFAULT NULL,
  `condition` varchar(50) DEFAULT NULL,
  `notes` text,
  `deskription` text,
  `created_by` varchar(50) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_unit_additional_items_car` (`car_id`),
  KEY `idx_unit_additional_items_component` (`component_id`),
  CONSTRAINT `fk_unit_additional_items_component` FOREIGN KEY (`component_id`) REFERENCES `catalog_components` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `fk_unit_additional_items_cutover_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_purchase`;
CREATE TABLE IF NOT EXISTS `pur_pr_items` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `pr_id` varchar(36) NOT NULL,
  `item_name` varchar(255) NOT NULL,
  `description` text,
  `origin_type` enum('LOKAL','LN') DEFAULT NULL,
  `qty` float NOT NULL,
  `uom` varchar(30) DEFAULT NULL,
  `estimated_price` decimal(14,2) DEFAULT NULL,
  `actual_price` decimal(14,2) DEFAULT NULL,
  `vendor_id` varchar(36) DEFAULT NULL,
  `vendor_name` varchar(255) DEFAULT NULL,
  `photo_url` text,
  `status` enum('HUNTING','ORDERED','ARRIVED','NOT_FOUND','CANCELLED') NOT NULL DEFAULT 'HUNTING',
  `hunting_notes` text,
  `arrival_date` date DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_pri_pr` (`pr_id`),
  KEY `idx_pri_status` (`status`),
  KEY `idx_pri_vendor` (`vendor_id`),
  CONSTRAINT `fk_pri_pr` FOREIGN KEY (`pr_id`) REFERENCES `pur_pr_header` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_pri_vendor` FOREIGN KEY (`vendor_id`) REFERENCES `pur_vendors` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_purchase`;
CREATE TABLE IF NOT EXISTS `vnd_wo_vendor` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `wov_number` varchar(100) NOT NULL,
  `car_id` varchar(36) DEFAULT NULL,
  `car_name` varchar(255) DEFAULT NULL,
  `core_id` varchar(36) DEFAULT NULL,
  `pr_id` varchar(36) DEFAULT NULL,
  `requested_by` varchar(36) DEFAULT NULL,
  `requested_by_name` varchar(255) DEFAULT NULL,
  `division_name` varchar(100) DEFAULT NULL,
  `acc_tracking` enum('PENDING_ADV','PENDING_KP','PENDING_PM','APPROVED') NOT NULL DEFAULT 'PENDING_ADV',
  `status` enum('OPEN','SENT','PROSES_VENDOR','DONE_VENDOR','RECEIVED','REWORK_VENDOR','REJECTED','CANCELLED') DEFAULT NULL,
  `vendor_id` varchar(36) DEFAULT NULL,
  `vendor_name` varchar(255) NOT NULL,
  `pic_vendor` varchar(150) DEFAULT NULL,
  `item_name` varchar(255) NOT NULL,
  `quantity` float DEFAULT NULL,
  `uom` varchar(20) DEFAULT NULL,
  `goods_condition_out` text,
  `goods_condition_in` text,
  `date_out` date DEFAULT NULL,
  `target_date_return` date DEFAULT NULL,
  `date_in` date DEFAULT NULL,
  `qc_status` enum('GOOD','REJECT') DEFAULT NULL,
  `estimated_cost` decimal(14,2) DEFAULT NULL,
  `actual_cost` decimal(14,2) DEFAULT NULL,
  `remarks` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wov_number` (`wov_number`),
  KEY `idx_vwv_car` (`car_id`),
  KEY `idx_vwv_acc` (`acc_tracking`),
  KEY `idx_vwv_status` (`status`),
  KEY `idx_vwv_vendor` (`vendor_id`),
  KEY `idx_vwv_pr` (`pr_id`),
  KEY `idx_vwv_core` (`core_id`),
  CONSTRAINT `fk_vwv_pr` FOREIGN KEY (`pr_id`) REFERENCES `pur_pr_header` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_vwv_vendor` FOREIGN KEY (`vendor_id`) REFERENCES `pur_vendors` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_warehouse`;
CREATE TABLE IF NOT EXISTS `wh_item_aliases` (
  `id` int NOT NULL AUTO_INCREMENT,
  `item_id` varchar(36) NOT NULL,
  `alias` varchar(255) NOT NULL,
  `source` enum('MANUAL','AUTO_LEARN') NOT NULL DEFAULT 'MANUAL',
  `created_by` varchar(36) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wia_item` (`item_id`),
  KEY `idx_wia_alias` (`alias`),
  CONSTRAINT `fk_wia_item` FOREIGN KEY (`item_id`) REFERENCES `wh_item_master` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_warehouse`;
CREATE TABLE IF NOT EXISTS `wh_stock_card` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `entry_no` int NOT NULL,
  `car_id` varchar(36) NOT NULL,
  `car_name` varchar(255) NOT NULL,
  `unit_part_entry_id` varchar(36) DEFAULT NULL,
  `source_trx_id` varchar(36) DEFAULT NULL,
  `part_code` varchar(50) DEFAULT NULL,
  `panel_section` varchar(150) DEFAULT NULL,
  `part_name` varchar(255) NOT NULL,
  `condition_type` enum('BARU','RESTORE','BEKAS') NOT NULL,
  `qty` float NOT NULL DEFAULT '1',
  `uom` varchar(30) DEFAULT NULL,
  `storage_location_id` int DEFAULT NULL,
  `location_detail` varchar(255) DEFAULT NULL,
  `date_in` date NOT NULL,
  `date_out` date DEFAULT NULL,
  `taken_by` varchar(36) DEFAULT NULL,
  `taken_by_name` varchar(255) DEFAULT NULL,
  `notes` text,
  `photo_urls` json DEFAULT NULL,
  `status` enum('IN_STORAGE','RETRIEVED','INSTALLED','LOST') NOT NULL DEFAULT 'IN_STORAGE',
  `is_labeled` tinyint(1) NOT NULL DEFAULT '0',
  `input_by` varchar(36) DEFAULT NULL,
  `input_by_name` varchar(255) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_car_entry_no` (`car_id`,`entry_no`),
  KEY `idx_wsc_car` (`car_id`),
  KEY `idx_wsc_part_entry` (`unit_part_entry_id`),
  KEY `idx_wsc_location` (`storage_location_id`),
  KEY `idx_wsc_status` (`status`),
  KEY `idx_wsc_source_trx` (`source_trx_id`),
  CONSTRAINT `fk_wsc_location` FOREIGN KEY (`storage_location_id`) REFERENCES `wh_storage_locations` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_client`;
CREATE TABLE IF NOT EXISTS `sm_admin` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `car_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `source_type` enum('SMS_DB','EXCEL','MANUAL') COLLATE utf8mb4_unicode_ci NOT NULL,
  `source_id` varchar(100) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `jobdesc_actual_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `original_description` text COLLATE utf8mb4_unicode_ci,
  `customer_description` text COLLATE utf8mb4_unicode_ci NOT NULL,
  `work_status` enum('PENDING','ON_PROGRESS','DONE') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'PENDING',
  `progress` decimal(5,2) NOT NULL DEFAULT '0.00',
  `notes` text COLLATE utf8mb4_unicode_ci,
  `display_order` int NOT NULL DEFAULT '0',
  `media_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `panel_id` int DEFAULT NULL,
  `periode_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `is_released` tinyint(1) NOT NULL DEFAULT '0',
  `create_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `create_at` timestamp NULL DEFAULT NULL,
  `update_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `update_at` timestamp NULL DEFAULT NULL,
  `approval_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approval_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_sm_admin_source` (`source_type`,`source_id`),
  KEY `idx_sm_admin_car_id` (`car_id`),
  KEY `idx_sm_admin_jobdesc_actual_id` (`jobdesc_actual_id`),
  KEY `idx_sm_admin_media_id` (`media_id`),
  KEY `idx_sm_admin_panel_id` (`panel_id`),
  KEY `idx_sm_admin_periode_id` (`periode_id`),
  KEY `idx_sm_admin_period_order` (`periode_id`,`display_order`),
  CONSTRAINT `fk_sm_admin_periode` FOREIGN KEY (`periode_id`) REFERENCES `sm_periode_progress` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_sm_admin_progress` CHECK (((`progress` >= 0) and (`progress` <= 100))),
  CONSTRAINT `chk_sm_admin_source` CHECK ((((`source_type` = _utf8mb4'MANUAL') and (`source_id` is null)) or ((`source_type` in (_utf8mb4'SMS_DB',_utf8mb4'EXCEL')) and (`source_id` is not null))))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

USE `sms_client`;
CREATE TABLE IF NOT EXISTS `sm_car_client` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `car_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `periode_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `progress_status` enum('on_progress','pending','done') COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `progress` decimal(5,2) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sm_car_client_car_id` (`car_id`),
  KEY `idx_sm_car_client_periode_id` (`periode_id`),
  CONSTRAINT `fk_sm_car_client_periode` FOREIGN KEY (`periode_id`) REFERENCES `sm_periode_progress` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

USE `sms_client`;
CREATE TABLE IF NOT EXISTS `sm_client_timeline` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `car_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `target_date` date DEFAULT NULL,
  `title` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `description` text COLLATE utf8mb4_unicode_ci,
  `media_url` text COLLATE utf8mb4_unicode_ci,
  `panel` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `status` enum('on_progress','pending','done') COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `workflow_status` enum('DRAFT','WAITING_APPROVAL','APPROVED','REJECTED','PUBLISHED') COLLATE utf8mb4_unicode_ci NOT NULL DEFAULT 'DRAFT',
  `periode_progress_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approval_status` tinyint(1) DEFAULT '0',
  `submitted_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `submitted_at` datetime DEFAULT NULL,
  `approval_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approval_at` datetime DEFAULT NULL,
  `approval_notes` text COLLATE utf8mb4_unicode_ci,
  `rejection_reason` text COLLATE utf8mb4_unicode_ci,
  `published_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `published_at` datetime DEFAULT NULL,
  `unpublished_by` varchar(50) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `unpublished_at` datetime DEFAULT NULL,
  `unpublish_reason` text COLLATE utf8mb4_unicode_ci,
  `create_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `create_at` timestamp NULL DEFAULT NULL,
  `update_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `update_at` timestamp NULL DEFAULT NULL,
  `is_published` tinyint(1) DEFAULT '0',
  PRIMARY KEY (`id`),
  KEY `idx_sm_client_timeline_car_id` (`car_id`),
  KEY `idx_sm_client_timeline_periode_progress_id` (`periode_progress_id`),
  KEY `idx_sm_client_timeline_workflow` (`car_id`,`workflow_status`,`target_date`),
  CONSTRAINT `fk_sm_client_timeline_periode_progress` FOREIGN KEY (`periode_progress_id`) REFERENCES `sm_periode_progress` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `car_project_assignment` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `car_id` varchar(36) NOT NULL,
  `kp_id` varchar(50) DEFAULT NULL,
  `advisor_id` varchar(50) DEFAULT NULL,
  `kd_id` varchar(50) DEFAULT NULL,
  `assigned_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `ended_at` timestamp NULL DEFAULT NULL,
  `assigned_by` varchar(50) DEFAULT NULL,
  `reason` varchar(255) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_cpa_car` (`car_id`),
  KEY `idx_cpa_kp` (`kp_id`),
  KEY `idx_cpa_kd` (`kd_id`),
  KEY `idx_cpa_advisor` (`advisor_id`),
  KEY `idx_cpa_active` (`car_id`,`ended_at`),
  KEY `fk_cpa_assigned_by` (`assigned_by`),
  CONSTRAINT `fk_cpa_advisor` FOREIGN KEY (`advisor_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cpa_assigned_by` FOREIGN KEY (`assigned_by`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cpa_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_cpa_kd` FOREIGN KEY (`kd_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cpa_kp` FOREIGN KEY (`kp_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `catalog_panel_images` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `panel_id` int unsigned NOT NULL,
  `url_image` text NOT NULL,
  `caption` varchar(255) DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_catalog_panel_images_panel` (`panel_id`,`sort_order`,`id`),
  CONSTRAINT `fk_catalog_panel_images_cutover_panel` FOREIGN KEY (`panel_id`) REFERENCES `catalog_panels` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `employee_managed_divisions` (
  `employee_id` varchar(50) NOT NULL,
  `division_id` int NOT NULL,
  PRIMARY KEY (`employee_id`,`division_id`),
  KEY `idx_emd_division` (`division_id`),
  CONSTRAINT `fk_emd_division` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_emd_employee` FOREIGN KEY (`employee_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `master_panels` (
  `id` int NOT NULL,
  `car_id` varchar(36) NOT NULL,
  `part_id` bigint unsigned DEFAULT NULL,
  `source_part` varchar(30) DEFAULT NULL,
  `component_id` int unsigned DEFAULT NULL,
  `panel_id` int unsigned DEFAULT NULL,
  `component_name` varchar(100) DEFAULT NULL,
  `panel_name` varchar(150) DEFAULT NULL,
  `name_part` varchar(150) DEFAULT NULL,
  `alias_name` varchar(150) DEFAULT NULL,
  `part_number` varchar(100) DEFAULT NULL,
  `qty` decimal(12,2) DEFAULT NULL,
  `initial_condition` varchar(50) DEFAULT NULL,
  `current_status` varchar(50) DEFAULT NULL,
  `location` varchar(100) DEFAULT 'UNIT',
  `notes` text,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `created_by` varchar(50) DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `updated_by` varchar(50) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_master_panels_car_source_part` (`car_id`,`source_part`,`part_id`),
  KEY `idx_master_panels_car` (`car_id`),
  KEY `idx_master_panels_part` (`part_id`),
  KEY `idx_master_panels_component` (`component_id`),
  KEY `idx_master_panels_panel` (`panel_id`),
  CONSTRAINT `fk_master_panels_cutover_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_master_panels_cutover_component` FOREIGN KEY (`component_id`) REFERENCES `catalog_components` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `fk_master_panels_cutover_panel` FOREIGN KEY (`panel_id`) REFERENCES `catalog_panels` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_attendance_logs` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `employee_id` varchar(50) NOT NULL,
  `work_date` date NOT NULL,
  `clock_in_at` timestamp NULL DEFAULT NULL,
  `clock_in_selfie_url` text,
  `clock_in_lat` decimal(10,7) DEFAULT NULL,
  `clock_in_lng` decimal(10,7) DEFAULT NULL,
  `clock_in_qr_value` varchar(100) DEFAULT NULL,
  `clock_out_at` timestamp NULL DEFAULT NULL,
  `clock_out_selfie_url` text,
  `clock_out_lat` decimal(10,7) DEFAULT NULL,
  `clock_out_lng` decimal(10,7) DEFAULT NULL,
  `total_work_minutes` int DEFAULT NULL,
  `late_minutes` int DEFAULT '0',
  `overtime_minutes` int DEFAULT '0',
  `overtime_status` enum('NONE','LEAKAGE','OVERTIME') DEFAULT 'NONE',
  `status` enum('HADIR','TERLAMBAT','TIDAK_HADIR','CUTI','IZIN','SAKIT') DEFAULT 'HADIR',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_att_per_day` (`employee_id`,`work_date`),
  KEY `idx_att_date` (`work_date`),
  CONSTRAINT `fk_att_employee` FOREIGN KEY (`employee_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_leave_requests` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `employee_id` varchar(50) NOT NULL,
  `type` enum('CUTI','IZIN','SAKIT') NOT NULL,
  `start_date` date NOT NULL,
  `end_date` date NOT NULL,
  `total_days` int NOT NULL DEFAULT '1',
  `reason` text NOT NULL,
  `evidence_url` text,
  `status` enum('PENDING','APPROVED','REJECTED') DEFAULT 'PENDING',
  `reviewed_by_kd` varchar(50) DEFAULT NULL,
  `reviewed_by_mgr` varchar(50) DEFAULT NULL,
  `reject_reason` varchar(255) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_leave_employee` (`employee_id`,`start_date`),
  KEY `fk_leave_kd` (`reviewed_by_kd`),
  KEY `fk_leave_mgr` (`reviewed_by_mgr`),
  CONSTRAINT `fk_leave_employee` FOREIGN KEY (`employee_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_leave_kd` FOREIGN KEY (`reviewed_by_kd`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_leave_mgr` FOREIGN KEY (`reviewed_by_mgr`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_user_devices` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `employee_id` varchar(50) DEFAULT NULL,
  `device_id` varchar(100) NOT NULL,
  `fcm_token` text,
  `device_model` varchar(100) DEFAULT NULL,
  `os_version` varchar(50) DEFAULT NULL,
  `last_location` json DEFAULT NULL,
  `is_active` tinyint(1) DEFAULT '1',
  `last_active_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `app_version` varchar(20) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `device_id` (`device_id`),
  KEY `idx_device_employee` (`employee_id`,`is_active`),
  CONSTRAINT `sm_user_devices_ibfk_1` FOREIGN KEY (`employee_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `unit_catalog` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `car_id` varchar(36) NOT NULL,
  `panel_id` int unsigned NOT NULL,
  `item_name` varchar(150) DEFAULT NULL,
  `part_number` varchar(100) DEFAULT NULL,
  `code` varchar(50) DEFAULT NULL,
  `position` varchar(50) DEFAULT NULL,
  `qty_normal` decimal(12,2) DEFAULT NULL,
  `is_restoration` tinyint(1) NOT NULL DEFAULT '0',
  `survey_data` json DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_unit_catalog_car_panel` (`car_id`,`panel_id`,`id`),
  KEY `idx_unit_catalog_panel` (`panel_id`,`id`),
  KEY `idx_unit_catalog_part_number` (`part_number`),
  KEY `idx_unit_catalog_code` (`code`),
  FULLTEXT KEY `ft_unit_catalog_search` (`item_name`,`part_number`,`code`),
  CONSTRAINT `fk_unit_catalog_cutover_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_unit_catalog_cutover_panel` FOREIGN KEY (`panel_id`) REFERENCES `catalog_panels` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_purchase`;
CREATE TABLE IF NOT EXISTS `vnd_wo_vendor_media` (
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
    REFERENCES `vnd_wo_vendor` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_warehouse`;
CREATE TABLE IF NOT EXISTS `wh_transactions` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `transaction_type` enum('PEMINJAMAN','PENGAMBILAN','TRANSFER_PART','PENGEMBALIAN','PENYIMPANAN') NOT NULL,
  `item_category` enum('TOOLS','BAHAN','SPARE_PART','CONSUMABLE') NOT NULL,
  `car_id` varchar(36) DEFAULT NULL,
  `car_name` varchar(255) DEFAULT NULL,
  `core_id` varchar(36) DEFAULT NULL,
  `unit_part_entry_id` varchar(36) DEFAULT NULL,
  `employee_id` varchar(36) NOT NULL,
  `employee_name` varchar(255) NOT NULL,
  `division_id` int NOT NULL,
  `division_name` varchar(100) NOT NULL,
  `pic_warehouse_id` varchar(36) DEFAULT NULL,
  `pic_warehouse_name` varchar(255) DEFAULT NULL,
  `acc_kd_by` varchar(36) DEFAULT NULL,
  `acc_kd_name` varchar(255) DEFAULT NULL,
  `stock_card_id` varchar(36) DEFAULT NULL,
  `source_car_id` varchar(64) DEFAULT NULL,
  `source_car_name` varchar(255) DEFAULT NULL,
  `item_name` varchar(255) NOT NULL,
  `item_master_id` varchar(36) DEFAULT NULL,
  `item_alias_used` varchar(255) DEFAULT NULL,
  `qty` float NOT NULL,
  `qty_returned` float DEFAULT NULL,
  `uom` varchar(30) DEFAULT NULL,
  `storage_location_id` int DEFAULT NULL,
  `location_detail` varchar(255) DEFAULT NULL,
  `request_date` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `target_search_date` date DEFAULT NULL,
  `actual_release_date` timestamp NULL DEFAULT NULL,
  `deadline_date` date DEFAULT NULL,
  `actual_return_date` timestamp NULL DEFAULT NULL,
  `approval_status` enum('PENDING_KD','PENDING_KEPALA_GUDANG','PENDING_PPIC','APPROVED','REJECTED') NOT NULL DEFAULT 'PENDING_KD',
  `item_status` enum('OPEN','READY','RELEASED','INSTALLED','RETURNED','STORED','LOST') NOT NULL DEFAULT 'OPEN',
  `item_condition` enum('GOOD','DAMAGED','SCRAP') DEFAULT NULL,
  `notes` text,
  `photo_urls` json DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wht_car` (`car_id`),
  KEY `idx_wht_employee` (`employee_id`),
  KEY `idx_wht_type` (`transaction_type`),
  KEY `idx_wht_status` (`item_status`,`approval_status`),
  KEY `idx_wht_stockcard` (`stock_card_id`),
  KEY `fk_wht_location` (`storage_location_id`),
  KEY `idx_wht_master` (`item_master_id`),
  KEY `idx_wh_transactions_source_car` (`source_car_id`),
  CONSTRAINT `fk_wht_location` FOREIGN KEY (`storage_location_id`) REFERENCES `wh_storage_locations` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_wht_stockcard` FOREIGN KEY (`stock_card_id`) REFERENCES `wh_stock_card` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_client`;
CREATE TABLE IF NOT EXISTS `sm_admin_gallery` (
  `id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `admin_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `car_id` varchar(36) COLLATE utf8mb4_unicode_ci NOT NULL,
  `periode_id` varchar(36) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `media_url` text COLLATE utf8mb4_unicode_ci,
  `storage_key` varchar(1024) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `type_media` enum('photo','video') COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `caption` varchar(255) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `display_order` int NOT NULL DEFAULT '0',
  `create_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `create_at` timestamp NULL DEFAULT NULL,
  `update_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `update_at` timestamp NULL DEFAULT NULL,
  `approval_by` varchar(26) COLLATE utf8mb4_unicode_ci DEFAULT NULL,
  `approval_at` timestamp NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_sm_admin_gallery_car_id` (`car_id`),
  KEY `idx_sm_admin_gallery_periode_id` (`periode_id`),
  KEY `idx_sm_admin_gallery_admin_order` (`admin_id`,`display_order`),
  CONSTRAINT `fk_sm_admin_gallery_admin` FOREIGN KEY (`admin_id`) REFERENCES `sm_admin` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_sm_admin_gallery_periode` FOREIGN KEY (`periode_id`) REFERENCES `sm_periode_progress` (`id`) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `masterpanel_images` (
  `id` bigint unsigned NOT NULL,
  `part_id` int NOT NULL,
  `url_image` text NOT NULL,
  `caption` varchar(255) DEFAULT NULL,
  `sort_order` int NOT NULL DEFAULT '0',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_masterpanel_images_part` (`part_id`,`sort_order`,`id`),
  CONSTRAINT `fk_masterpanel_images_cutover_part` FOREIGN KEY (`part_id`) REFERENCES `master_panels` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_attendance_corrections` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `employee_id` varchar(50) NOT NULL,
  `attendance_log_id` varchar(36) DEFAULT NULL,
  `work_date` date NOT NULL,
  `correction_type` enum('CLOCK_IN','CLOCK_OUT','KEDUANYA') NOT NULL,
  `requested_clock_in` timestamp NULL DEFAULT NULL,
  `requested_clock_out` timestamp NULL DEFAULT NULL,
  `reason` text NOT NULL,
  `evidence_url` text,
  `status` enum('PENDING','APPROVED','REJECTED') DEFAULT 'PENDING',
  `reviewed_by` varchar(50) DEFAULT NULL,
  `reject_reason` varchar(255) DEFAULT NULL,
  `reviewed_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_corr_employee` (`employee_id`,`work_date`),
  KEY `fk_corr_log` (`attendance_log_id`),
  KEY `fk_corr_reviewer` (`reviewed_by`),
  CONSTRAINT `fk_corr_employee` FOREIGN KEY (`employee_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_corr_log` FOREIGN KEY (`attendance_log_id`) REFERENCES `sm_attendance_logs` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_corr_reviewer` FOREIGN KEY (`reviewed_by`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_car_panel_status` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `car_id` varchar(36) NOT NULL,
  `panel_id` int NOT NULL,
  `current_division_id` int DEFAULT NULL,
  `is_locked` tinyint(1) DEFAULT '0',
  `last_updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `car_id` (`car_id`),
  KEY `panel_id` (`panel_id`),
  KEY `current_division_id` (`current_division_id`),
  CONSTRAINT `sm_car_panel_status_ibfk_1` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_car_panel_status_ibfk_2` FOREIGN KEY (`panel_id`) REFERENCES `master_panels` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_car_panel_status_ibfk_3` FOREIGN KEY (`current_division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_jobdesc_wo` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `wo_number` varchar(50) NOT NULL,
  `request_date` date DEFAULT (curdate()),
  `car_id` varchar(36) DEFAULT NULL,
  `master_panel_id` int DEFAULT NULL,
  `pic_id` varchar(50) DEFAULT NULL,
  `from_div_id` int DEFAULT NULL,
  `to_div_id` int DEFAULT NULL,
  `panel_name` varchar(255) DEFAULT NULL,
  `job_detail` text,
  `estimated_hours` float DEFAULT NULL,
  `is_priority` tinyint(1) DEFAULT '0',
  `status` varchar(50) DEFAULT 'SUBMITTED',
  `acc_tracking` tinyint(1) DEFAULT '0',
  `approval_date` timestamp NULL DEFAULT NULL,
  `approver_id` varchar(36) DEFAULT NULL,
  `notes` text,
  `issue_note` text,
  `media_url` text,
  `media_type` varchar(16) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `wo_number` (`wo_number`),
  KEY `car_id` (`car_id`),
  KEY `from_div_id` (`from_div_id`),
  KEY `to_div_id` (`to_div_id`),
  KEY `pic_id` (`pic_id`),
  KEY `idx_wo_status_priority` (`status`,`is_priority`),
  KEY `idx_wo_status_reqdate` (`status`,`request_date` DESC),
  KEY `idx_wo_reqdate_status` (`request_date` DESC,`status`),
  KEY `idx_sm_jobdesc_wo_master_panel_id` (`master_panel_id`),
  CONSTRAINT `fk_sm_jobdesc_wo_master_panel` FOREIGN KEY (`master_panel_id`) REFERENCES `master_panels` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `sm_jobdesc_wo_ibfk_1` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_jobdesc_wo_ibfk_2` FOREIGN KEY (`from_div_id`) REFERENCES `sm_divisi` (`id`) ON DELETE SET NULL,
  CONSTRAINT `sm_jobdesc_wo_ibfk_3` FOREIGN KEY (`to_div_id`) REFERENCES `sm_divisi` (`id`) ON DELETE SET NULL,
  CONSTRAINT `sm_jobdesc_wo_ibfk_4` FOREIGN KEY (`pic_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_warehouse`;
CREATE TABLE IF NOT EXISTS `wh_material_usage` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `ledger_id` varchar(36) NOT NULL,
  `countdown_id` varchar(36) DEFAULT NULL,
  `car_id` varchar(36) NOT NULL,
  `car_name` varchar(255) NOT NULL,
  `division_id` int NOT NULL,
  `division_name` varchar(100) NOT NULL,
  `employee_id` varchar(36) DEFAULT NULL,
  `employee_name` varchar(255) DEFAULT NULL,
  `warehouse_trx_id` varchar(36) DEFAULT NULL,
  `material_price_id` varchar(36) DEFAULT NULL,
  `item_name` varchar(255) NOT NULL,
  `item_category` enum('TOOLS','BAHAN','SPARE_PART','CONSUMABLE') NOT NULL DEFAULT 'BAHAN',
  `qty` decimal(10,3) NOT NULL,
  `uom` varchar(30) DEFAULT NULL,
  `price_per_unit` decimal(14,2) DEFAULT NULL,
  `total_price` decimal(14,2) DEFAULT NULL,
  `usage_date` date NOT NULL,
  `notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_wmu_ledger` (`ledger_id`),
  KEY `idx_wmu_car` (`car_id`),
  KEY `idx_wmu_countdown` (`countdown_id`),
  KEY `idx_wmu_division` (`division_id`),
  KEY `idx_wmu_date` (`usage_date`),
  KEY `idx_wmu_trx` (`warehouse_trx_id`),
  KEY `idx_wmu_price` (`material_price_id`),
  CONSTRAINT `fk_wmu_price` FOREIGN KEY (`material_price_id`) REFERENCES `wh_material_prices` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_wmu_trx` FOREIGN KEY (`warehouse_trx_id`) REFERENCES `wh_transactions` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS sm_panel_findings (
  id VARCHAR(36) NOT NULL DEFAULT (UUID()),
  master_panel_id INT NOT NULL,
  division_id INT NULL,
  initial_finding TEXT NOT NULL,
  work_description TEXT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_by VARCHAR(50) NULL,
  updated_by VARCHAR(50) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  legacy_source_key VARCHAR(100) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY ux_panel_findings_legacy_source (legacy_source_key),
  KEY idx_panel_findings_panel_division (master_panel_id, division_id, created_at),
  CONSTRAINT fk_panel_findings_panel FOREIGN KEY (master_panel_id) REFERENCES master_panels(id) ON DELETE RESTRICT,
  CONSTRAINT fk_panel_findings_division FOREIGN KEY (division_id) REFERENCES sm_divisi(id) ON DELETE RESTRICT,
  CONSTRAINT fk_panel_findings_creator FOREIGN KEY (created_by) REFERENCES sm_employee(employee_id) ON DELETE RESTRICT,
  CONSTRAINT fk_panel_findings_updater FOREIGN KEY (updated_by) REFERENCES sm_employee(employee_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS sm_panel_finding_photos (
  finding_id VARCHAR(36) NOT NULL,
  image_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (finding_id, image_id),
  UNIQUE KEY ux_finding_photo_owner (image_id),
  CONSTRAINT fk_finding_photos_finding FOREIGN KEY (finding_id) REFERENCES sm_panel_findings(id) ON DELETE CASCADE,
  CONSTRAINT fk_finding_photos_image FOREIGN KEY (image_id) REFERENCES masterpanel_images(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;



CREATE TABLE IF NOT EXISTS `sm_jobdesc_countdown` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `car_id` varchar(36) DEFAULT NULL,
  `division_id` int DEFAULT NULL,
  `pic_plan` varchar(50) DEFAULT NULL,
  `required_grade` varchar(50) DEFAULT NULL,
  `target_hours` decimal(12,2) DEFAULT NULL,
  `task_category` varchar(50) DEFAULT 'MAIN',
  `ref_taks_id` varchar(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci DEFAULT NULL,
  `prerequisite_core_id` varchar(36) DEFAULT NULL,
  `panel_id` int DEFAULT NULL,
  `work_description` text,
  `finding_id` varchar(36) DEFAULT NULL,
  `job_type_id` varchar(36) DEFAULT NULL,
  `target_hours_initial` float DEFAULT '0',
  `total_actual_hours` float DEFAULT '0',
  `remaining_hours` float DEFAULT NULL,
  `actual_progress_percent` int DEFAULT '0',
  `status` varchar(50) DEFAULT 'PLAN',
  `qc_last_status` varchar(50) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `start_date` date DEFAULT NULL,
  `deadline_date` date DEFAULT NULL,
  `latest_qc_id` varchar(36) DEFAULT NULL,
  `ref_rework_qc_id` varchar(36) DEFAULT NULL,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `user_update` varchar(100) DEFAULT NULL,
  `temuan_awal` text,
  `keterangan` text,
  `last_qc_level` varchar(50) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `division_id` (`division_id`),
  KEY `panel_id` (`panel_id`),
  KEY `job_type_id` (`job_type_id`),
  KEY `prerequisite_core_id` (`prerequisite_core_id`),
  KEY `ref_wo_id` (`ref_taks_id`),
  KEY `idx_core_status` (`status`),
  KEY `idx_core_task_cat` (`task_category`),
  KEY `idx_qc_refs` (`latest_qc_id`,`ref_rework_qc_id`),
  KEY `idx_core_car_div_cover` (`car_id`,`division_id`,`panel_id`,`status`,`remaining_hours`,`actual_progress_percent`),
  CONSTRAINT fk_countdown_initial_finding FOREIGN KEY (finding_id) REFERENCES sm_panel_findings(id) ON DELETE RESTRICT,
  CONSTRAINT `sm_jobdesc_countdown_ibfk_1` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_jobdesc_countdown_ibfk_2` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_jobdesc_countdown_ibfk_3` FOREIGN KEY (`panel_id`) REFERENCES `master_panels` (`id`) ON DELETE SET NULL,
  CONSTRAINT `sm_jobdesc_countdown_ibfk_4` FOREIGN KEY (`job_type_id`) REFERENCES `master_job_types` (`id`) ON DELETE SET NULL,
  CONSTRAINT `sm_jobdesc_countdown_ibfk_5` FOREIGN KEY (`prerequisite_core_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE SET NULL,
  CONSTRAINT `sm_jobdesc_countdown_ibfk_6` FOREIGN KEY (`ref_taks_id`) REFERENCES `sm_jobdesc_wo` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_countdown_work_steps` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `countdown_id` varchar(36) NOT NULL,
  `position` int unsigned NOT NULL,
  `instruction` text NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `ux_countdown_work_steps_position` (`countdown_id`,`position`),
  CONSTRAINT `chk_countdown_work_step_position` CHECK (`position` > 0),
  CONSTRAINT `fk_countdown_work_steps_countdown` FOREIGN KEY (`countdown_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS `sm_jobdesc_countdown_revisions` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `countdown_id` varchar(36) NOT NULL,
  `revision_type` enum('EXTENSION','REDUCTION','CORRECTION') NOT NULL,
  `reason_code` varchar(100) NOT NULL,
  `old_target_hours` decimal(12,2) DEFAULT NULL,
  `new_target_hours` decimal(12,2) DEFAULT NULL,
  `delta_hours` decimal(12,2) DEFAULT NULL,
  `old_deadline_date` date DEFAULT NULL,
  `new_deadline_date` date DEFAULT NULL,
  `old_pic_plan` varchar(50) DEFAULT NULL,
  `new_pic_plan` varchar(50) DEFAULT NULL,
  `old_required_grade` varchar(50) DEFAULT NULL,
  `new_required_grade` varchar(50) DEFAULT NULL,
  `reference_type` varchar(50) DEFAULT NULL,
  `reference_id` varchar(64) DEFAULT NULL,
  `reason_detail` text,
  `changed_by` varchar(50) DEFAULT NULL,
  `approval_status` enum('REQUESTED','APPROVED','REJECTED') NOT NULL DEFAULT 'APPROVED',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_countdown_revisions_countdown` (`countdown_id`,`created_at`),
  CONSTRAINT `fk_countdown_revisions_countdown` FOREIGN KEY (`countdown_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_jobdesc_plan` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `core_id` varchar(36) NOT NULL,
  `task_date` date NOT NULL,
  `jobdescription` text,
  `assigned_user_id` varchar(50) DEFAULT NULL,
  `target_start_hours` time DEFAULT NULL,
  `target_finish_hours` time DEFAULT '00:00:00',
  `dailyTargetHours` time NOT NULL,
  `is_overtime` tinyint(1) DEFAULT '0',
  `is_rework` tinyint(1) DEFAULT '0',
  `isPriority` tinyint(1) NOT NULL DEFAULT '0',
  `status` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci DEFAULT 'PLAN',
  `acc_tracking` tinyint(1) DEFAULT '0',
  `note` text,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `core_id` (`core_id`),
  KEY `assigned_user_id` (`assigned_user_id`),
  KEY `idx_plan_date_user` (`task_date`,`assigned_user_id`),
  KEY `idx_plan_status` (`status`),
  CONSTRAINT `sm_jobdesc_plan_ibfk_1` FOREIGN KEY (`core_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_jobdesc_plan_ibfk_2` FOREIGN KEY (`assigned_user_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_wo_vendor` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `wo_number` varchar(100) NOT NULL,
  `created_date` date DEFAULT NULL,
  `car_id` varchar(36) DEFAULT NULL,
  `core_id` varchar(36) DEFAULT NULL,
  `vendor_name` varchar(255) NOT NULL,
  `pic_vendor` varchar(150) DEFAULT NULL,
  `item_name` varchar(255) NOT NULL,
  `quantity` int DEFAULT NULL,
  `uom` varchar(50) DEFAULT NULL,
  `goods_condition_out` text,
  `goods_condition_in` text,
  `date_out` date DEFAULT NULL,
  `target_date_return` date DEFAULT NULL,
  `date_in` date DEFAULT NULL,
  `status` varchar(50) DEFAULT 'OPEN',
  `qc_status` varchar(50) DEFAULT NULL,
  `remarks` text,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `wo_number` (`wo_number`),
  KEY `car_id` (`car_id`),
  KEY `core_id` (`core_id`),
  KEY `idx_wov_status` (`status`),
  CONSTRAINT `sm_wo_vendor_ibfk_1` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_wo_vendor_ibfk_2` FOREIGN KEY (`core_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_jobdesc_actual` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `plandaily_id` varchar(36) NOT NULL,
  `start_time` timestamp NULL DEFAULT NULL,
  `finish_time` timestamp NULL DEFAULT NULL,
  `break_duration_minutes` int DEFAULT '0',
  `billed_duration_hours` float DEFAULT NULL,
  `duration_hours` float DEFAULT NULL,
  `is_overtime` tinyint(1) NOT NULL DEFAULT '0',
  `is_verify` tinyint(1) DEFAULT '0',
  `verified_by` varchar(50) DEFAULT NULL,
  `daily_notes` text,
  `status` enum('pending','onprogress','done','cancel') CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci DEFAULT 'pending',
  `progres` tinyint unsigned NOT NULL DEFAULT '0',
  `submitted_to_ledger` tinyint(1) NOT NULL DEFAULT '0',
  `is_historical_unbilled` tinyint(1) NOT NULL DEFAULT '0',
  `submitted_at` timestamp NULL DEFAULT NULL,
  `submitted_by` varchar(50) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `plandaily_id` (`plandaily_id`),
  KEY `idx_actual_start_finish` (`start_time`,`finish_time`),
  KEY `fk_actual_verified_by` (`verified_by`),
  KEY `fk_actual_submitted_by` (`submitted_by`),
  KEY `idx_actual_ledger_queue` (`submitted_to_ledger`,`finish_time`,`created_at`),
  KEY `idx_actual_historical_unbilled` (`is_historical_unbilled`,`submitted_to_ledger`),
  CONSTRAINT `fk_actual_submitted_by` FOREIGN KEY (`submitted_by`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_actual_verified_by` FOREIGN KEY (`verified_by`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `sm_jobdesc_actual_ibfk_1` FOREIGN KEY (`plandaily_id`) REFERENCES `sm_jobdesc_plan` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_qc_inspections` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `core_id` varchar(36) NOT NULL,
  `inspection_date` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `inspector_id` varchar(50) DEFAULT NULL,
  `inspector_role` varchar(20) DEFAULT NULL,
  `result_status` varchar(50) NOT NULL,
  `qc_notes` text,
  `inspection_duration_minutes` smallint DEFAULT NULL,
  `remaining_hours_after` float DEFAULT NULL,
  `rework_plan_id` varchar(36) DEFAULT NULL,
  `photo_before_url` text,
  `evidence_photo_url` text,
  `qc_level` enum('QC_KD','QC_ADVISOR','QC_KP','QC_MP','QC_MO','QC_QA') DEFAULT 'QC_KD',
  `issue_type` varchar(50) DEFAULT NULL,
  `issue_area` varchar(100) DEFAULT NULL,
  `issue_cause` text,
  `priority_level` enum('LOW','MEDIUM','HIGH') DEFAULT NULL,
  `recommendation` text,
  `followup_status` enum('OPEN','CLOSED') DEFAULT 'CLOSED',
  PRIMARY KEY (`id`),
  KEY `core_id` (`core_id`),
  KEY `inspector_id` (`inspector_id`),
  KEY `idx_qci_rework_plan` (`rework_plan_id`),
  CONSTRAINT `fk_qci_rework_plan` FOREIGN KEY (`rework_plan_id`) REFERENCES `sm_jobdesc_plan` (`id`) ON DELETE SET NULL,
  CONSTRAINT `sm_qc_inspections_ibfk_1` FOREIGN KEY (`core_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE CASCADE,
  CONSTRAINT `sm_qc_inspections_ibfk_2` FOREIGN KEY (`inspector_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_jobdesc_validation` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `plandaily_id` varchar(36) NOT NULL,
  `actual_id` varchar(36) NOT NULL,
  `progress_seen` tinyint unsigned DEFAULT '0',
  `progress_final` tinyint unsigned DEFAULT NULL,
  `status` enum('pending','onprogress','done','hold') DEFAULT 'pending',
  `note` text,
  `validated_by_user_id` varchar(50) DEFAULT NULL,
  `checkpoint_time` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_validation_plandaily` (`plandaily_id`),
  KEY `idx_validation_actual` (`actual_id`),
  KEY `idx_validation_user` (`validated_by_user_id`),
  KEY `idx_validation_checkpoint` (`checkpoint_time`),
  CONSTRAINT `fk_validation_actual` FOREIGN KEY (`actual_id`) REFERENCES `sm_jobdesc_actual` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_validation_plan` FOREIGN KEY (`plandaily_id`) REFERENCES `sm_jobdesc_plan` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_validation_user` FOREIGN KEY (`validated_by_user_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_work_ledger` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `actual_id` varchar(36) NOT NULL,
  `plan_id` varchar(36) NOT NULL,
  `countdown_id` varchar(36) NOT NULL,
  `car_id` varchar(36) NOT NULL,
  `division_id` int NOT NULL,
  `employee_id` varchar(50) DEFAULT NULL,
  `employee_name` varchar(255) NOT NULL,
  `work_date` date NOT NULL,
  `start_time` time NOT NULL,
  `finish_time` time NOT NULL,
  `break_hours` float NOT NULL DEFAULT '0',
  `duration_hours` float NOT NULL,
  `overtime_hours` float NOT NULL DEFAULT '0',
  `progress_percent` tinyint unsigned NOT NULL DEFAULT '0',
  `progress_notes` text,
  `task_status` enum('ON_PROGRESS','DONE') NOT NULL,
  `validated_by_kd` varchar(36) DEFAULT NULL,
  `validated_by_kd_name` varchar(100) DEFAULT NULL,
  `validated_by_spv` varchar(36) DEFAULT NULL,
  `validated_by_spv_name` varchar(100) DEFAULT NULL,
  `validation_notes` text,
  `submitted_by` varchar(50) DEFAULT NULL,
  `submitted_by_name` varchar(100) NOT NULL,
  `submitted_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `is_locked` tinyint(1) NOT NULL DEFAULT '1',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_work_ledger_actual` (`actual_id`),
  KEY `idx_ledger_countdown` (`countdown_id`),
  KEY `idx_ledger_car` (`car_id`),
  KEY `idx_ledger_employee` (`employee_id`),
  KEY `idx_ledger_workdate` (`work_date`),
  KEY `idx_ledger_car_date` (`car_id`,`work_date` DESC),
  KEY `idx_ledger_division` (`division_id`),
  KEY `fk_ledger_actual` (`actual_id`),
  KEY `fk_ledger_plan` (`plan_id`),
  KEY `fk_ledger_submitted_by` (`submitted_by`),
  CONSTRAINT `fk_ledger_actual` FOREIGN KEY (`actual_id`) REFERENCES `sm_jobdesc_actual` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ledger_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ledger_countdown` FOREIGN KEY (`countdown_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ledger_employee` FOREIGN KEY (`employee_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_ledger_plan` FOREIGN KEY (`plan_id`) REFERENCES `sm_jobdesc_plan` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_ledger_submitted_by` FOREIGN KEY (`submitted_by`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_work_photos_temp` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `actual_id` varchar(36) NOT NULL,
  `photo_type` enum('BEFORE','PROCESS','AFTER','DEFECT') NOT NULL,
  `photo_url` text NOT NULL,
  `caption` varchar(255) DEFAULT NULL,
  `is_before_fulfilled` tinyint(1) NOT NULL DEFAULT '0',
  `uploaded_by` varchar(50) DEFAULT NULL,
  `uploaded_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_photo_temp_actual` (`actual_id`),
  KEY `idx_photo_temp_type` (`photo_type`),
  KEY `fk_photo_temp_uploader` (`uploaded_by`),
  CONSTRAINT `fk_photo_temp_actual` FOREIGN KEY (`actual_id`) REFERENCES `sm_jobdesc_actual` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_photo_temp_uploader` FOREIGN KEY (`uploaded_by`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_issue_log` (
  `id` varchar(36) NOT NULL,
  `issue_number` varchar(50) NOT NULL,
  `source_type` enum('QC_REJECT','WORK_LEDGER','MANUAL') NOT NULL DEFAULT 'MANUAL',
  `source_ref_id` varchar(36) DEFAULT NULL,
  `car_id` varchar(36) NOT NULL,
  `division_id` int DEFAULT NULL,
  `countdown_id` varchar(36) DEFAULT NULL,
  `plan_id` varchar(36) DEFAULT NULL,
  `qc_id` varchar(36) DEFAULT NULL,
  `ledger_id` varchar(36) DEFAULT NULL,
  `issue_type` varchar(50) NOT NULL,
  `severity` enum('LOW','MEDIUM','HIGH') NOT NULL DEFAULT 'LOW',
  `title` varchar(255) NOT NULL,
  `description` text NOT NULL,
  `status` enum('OPEN','ACKNOWLEDGED','IN_PROGRESS','QC_RECHECK','RESOLVED','ESCALATED','WAIVED') NOT NULL DEFAULT 'OPEN',
  `is_urgent` tinyint(1) NOT NULL DEFAULT '0',
  `reported_by` varchar(50) DEFAULT NULL,
  `reported_by_name` varchar(100) DEFAULT NULL,
  `assigned_to` varchar(50) DEFAULT NULL,
  `assigned_to_name` varchar(100) DEFAULT NULL,
  `acknowledged_by` varchar(50) DEFAULT NULL,
  `acknowledged_at` timestamp NULL DEFAULT NULL,
  `escalated_by` varchar(50) DEFAULT NULL,
  `escalated_at` timestamp NULL DEFAULT NULL,
  `resolved_by` varchar(50) DEFAULT NULL,
  `resolved_at` timestamp NULL DEFAULT NULL,
  `resolution_notes` text,
  `waived_by` varchar(50) DEFAULT NULL,
  `waived_at` timestamp NULL DEFAULT NULL,
  `waive_notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_issue_number` (`issue_number`),
  UNIQUE KEY `uk_issue_source` (`source_type`,`source_ref_id`),
  KEY `idx_issue_car_status` (`car_id`,`status`),
  KEY `idx_issue_division_status` (`division_id`,`status`),
  KEY `idx_issue_severity_status` (`severity`,`status`),
  KEY `idx_issue_countdown` (`countdown_id`),
  KEY `idx_issue_plan` (`plan_id`),
  KEY `idx_issue_qc` (`qc_id`),
  KEY `idx_issue_ledger` (`ledger_id`),
  CONSTRAINT `fk_issue_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_issue_countdown` FOREIGN KEY (`countdown_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_issue_division` FOREIGN KEY (`division_id`) REFERENCES `sm_divisi` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_issue_ledger` FOREIGN KEY (`ledger_id`) REFERENCES `sm_work_ledger` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_issue_plan` FOREIGN KEY (`plan_id`) REFERENCES `sm_jobdesc_plan` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_issue_qc` FOREIGN KEY (`qc_id`) REFERENCES `sm_qc_inspections` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_jobdesc_countdown_detail` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `countdown_id` varchar(36) NOT NULL,
  `car_id` varchar(36) NOT NULL,
  `entry_type` enum('WORK','REWORK','HELPER','CONTROL','QC','RECORD','ETC') NOT NULL DEFAULT 'WORK',
  `ref_actual_id` varchar(36) DEFAULT NULL,
  `ref_validation_id` varchar(36) DEFAULT NULL,
  `ref_qc_id` varchar(36) DEFAULT NULL,
  `employee_id` varchar(50) DEFAULT NULL,
  `employee_name` varchar(255) NOT NULL,
  `employee_role` varchar(50) DEFAULT NULL,
  `work_date` date NOT NULL,
  `start_time` time NOT NULL,
  `finish_time` time NOT NULL,
  `break_hours` float DEFAULT '0',
  `raw_duration_hours` float NOT NULL,
  `billed_hours` float DEFAULT NULL,
  `is_historical_unbilled` tinyint(1) NOT NULL DEFAULT '0',
  `units_controlled` int DEFAULT NULL,
  `is_overtime` tinyint(1) NOT NULL DEFAULT '0',
  `overtime_hours` float DEFAULT '0',
  `progress_percent` float DEFAULT '0',
  `task_status` enum('PLAN','PENDING','ON_PROGRESS','DONE') NOT NULL,
  `submitted_by` varchar(50) DEFAULT NULL,
  `submitted_by_name` varchar(100) NOT NULL DEFAULT '',
  `submitted_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `is_locked` tinyint(1) NOT NULL DEFAULT '1',
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_cd_countdown` (`countdown_id`),
  KEY `idx_cd_employee` (`employee_id`),
  KEY `idx_cd_car` (`car_id`),
  KEY `idx_cd_entry_type` (`entry_type`),
  KEY `idx_cd_car_date` (`car_id`,`work_date` DESC),
  KEY `idx_cd_countdown_type` (`countdown_id`,`entry_type`),
  KEY `idx_cd_workdate` (`work_date`),
  KEY `fk_cd_submitted_by` (`submitted_by`),
  KEY `fk_cd_actual` (`ref_actual_id`),
  KEY `fk_cd_validation` (`ref_validation_id`),
  KEY `fk_cd_qc` (`ref_qc_id`),
  KEY `idx_detail_historical_unbilled` (`is_historical_unbilled`,`countdown_id`),
  CONSTRAINT `fk_cd_actual` FOREIGN KEY (`ref_actual_id`) REFERENCES `sm_jobdesc_actual` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cd_car` FOREIGN KEY (`car_id`) REFERENCES `cars` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_cd_countdown` FOREIGN KEY (`countdown_id`) REFERENCES `sm_jobdesc_countdown` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_cd_employee` FOREIGN KEY (`employee_id`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cd_qc` FOREIGN KEY (`ref_qc_id`) REFERENCES `sm_qc_inspections` (`id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cd_submitted_by` FOREIGN KEY (`submitted_by`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_cd_validation` FOREIGN KEY (`ref_validation_id`) REFERENCES `sm_jobdesc_validation` (`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_work_ledger_issues` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `ledger_id` varchar(36) NOT NULL,
  `issue_type` enum('TEMUAN_TEKNIS','HAMBATAN','PERLU_WO','INFORMASI') NOT NULL,
  `description` text NOT NULL,
  `severity` enum('LOW','MEDIUM','HIGH') NOT NULL DEFAULT 'LOW',
  `reported_by` varchar(36) DEFAULT NULL,
  `reported_by_name` varchar(100) DEFAULT NULL,
  `is_resolved` tinyint(1) NOT NULL DEFAULT '0',
  `resolved_by` varchar(50) DEFAULT NULL,
  `resolved_at` timestamp NULL DEFAULT NULL,
  `resolution_notes` text,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_li_ledger` (`ledger_id`),
  KEY `idx_li_severity` (`severity`,`is_resolved`),
  KEY `fk_li_resolved` (`resolved_by`),
  CONSTRAINT `fk_li_ledger` FOREIGN KEY (`ledger_id`) REFERENCES `sm_work_ledger` (`id`) ON DELETE RESTRICT,
  CONSTRAINT `fk_li_resolved` FOREIGN KEY (`resolved_by`) REFERENCES `sm_employee` (`employee_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

USE `sms_db`;
CREATE TABLE IF NOT EXISTS `sm_work_ledger_photos` (
  `id` varchar(36) NOT NULL DEFAULT (uuid()),
  `ledger_id` varchar(36) NOT NULL,
  `photo_type` enum('BEFORE','PROCESS','AFTER','DEFECT') NOT NULL,
  `photo_url` text NOT NULL,
  `caption` varchar(255) DEFAULT NULL,
  `taken_by` varchar(36) DEFAULT NULL,
  `taken_by_name` varchar(100) DEFAULT NULL,
  `taken_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_lp_ledger` (`ledger_id`),
  KEY `idx_lp_type` (`photo_type`),
  CONSTRAINT `fk_lp_ledger` FOREIGN KEY (`ledger_id`) REFERENCES `sm_work_ledger` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE sms_client.sm_admin ADD CONSTRAINT `fk_sm_admin_media` FOREIGN KEY (`media_id`) REFERENCES `sm_admin_gallery` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT IGNORE INTO sms_local_setup.installation (id,schema_version,project_name,environment,server_uuid) VALUES (1,1,'smsystem-local','development',@@server_uuid);

USE sms_warehouse;
CREATE TABLE IF NOT EXISTS `wh_stock_opname` (
  `id` varchar(64) NOT NULL,
  `opname_no` varchar(64) NOT NULL,
  `stock_card_id` varchar(64) DEFAULT NULL,
  `car_id` varchar(64) DEFAULT NULL,
  `unit_name` varchar(255) DEFAULT NULL,
  `item_name` varchar(255) NOT NULL,
  `part_code` varchar(64) DEFAULT NULL,
  `uom` varchar(20) NOT NULL,
  `storage_location_id` int DEFAULT NULL,
  `expected_qty` decimal(18,2) NOT NULL DEFAULT 0.00,
  `actual_qty` decimal(18,2) NOT NULL DEFAULT 0.00,
  `variance_qty` decimal(18,2) NOT NULL DEFAULT 0.00,
  `finding_status` enum('MATCH','SHORT','OVER','NOT_FOUND') NOT NULL DEFAULT 'MATCH',
  `item_condition` enum('GOOD','DAMAGED','SCRAP') DEFAULT NULL,
  `counted_at` date NOT NULL,
  `counted_by` varchar(64) NOT NULL,
  `counted_by_name` varchar(255) NOT NULL,
  `division_id` int DEFAULT NULL,
  `division_name` varchar(255) DEFAULT NULL,
  `notes` text,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wh_stock_opname_no` (`opname_no`),
  KEY `idx_wh_stock_opname_car_counted` (`car_id`,`counted_at`),
  KEY `idx_wh_stock_opname_division_counted` (`division_id`,`counted_at`),
  KEY `idx_wh_stock_opname_location` (`storage_location_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS `wh_stock_adjustments` (
  `id` varchar(64) NOT NULL,
  `adjustment_no` varchar(64) NOT NULL,
  `opname_id` varchar(64) DEFAULT NULL,
  `stock_card_id` varchar(64) DEFAULT NULL,
  `car_id` varchar(64) DEFAULT NULL,
  `unit_name` varchar(255) DEFAULT NULL,
  `item_name` varchar(255) NOT NULL,
  `part_code` varchar(64) DEFAULT NULL,
  `uom` varchar(20) NOT NULL,
  `qty_before` decimal(18,2) NOT NULL DEFAULT 0.00,
  `qty_after` decimal(18,2) NOT NULL DEFAULT 0.00,
  `adjustment_qty` decimal(18,2) NOT NULL DEFAULT 0.00,
  `adjustment_reason` enum('OPNAME_CORRECTION','MANUAL_CORRECTION','TEST_FIT','CROSS_UNIT_BORROW','DAMAGE','LOSS') NOT NULL DEFAULT 'MANUAL_CORRECTION',
  `item_condition` enum('GOOD','DAMAGED','SCRAP') DEFAULT NULL,
  `created_by` varchar(64) NOT NULL,
  `created_by_name` varchar(255) NOT NULL,
  `division_id` int DEFAULT NULL,
  `division_name` varchar(255) DEFAULT NULL,
  `notes` text,
  `created_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at` timestamp NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_wh_stock_adjustments_no` (`adjustment_no`),
  KEY `idx_wh_stock_adjustments_car_created` (`car_id`,`created_at`),
  KEY `idx_wh_stock_adjustments_division_created` (`division_id`,`created_at`),
  KEY `idx_wh_stock_adjustments_opname` (`opname_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
