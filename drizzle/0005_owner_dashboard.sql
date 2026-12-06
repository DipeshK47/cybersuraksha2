CREATE TABLE `access_templates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`configuration` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `access_templates_name_unique` ON `access_templates` (`name`);--> statement-breakpoint
CREATE TABLE `individual_customers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`student_id` integer,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`grades` text DEFAULT '[]' NOT NULL,
	`subjects` text DEFAULT '[]' NOT NULL,
	`module_grants` text DEFAULT '{}' NOT NULL,
	`starts_at` integer,
	`ends_at` integer,
	`activation_hash` text,
	`activation_expires_at` integer,
	`revision` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `individual_customers_student_id_unique` ON `individual_customers` (`student_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `individual_customers_email_unique` ON `individual_customers` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `individual_customers_activation_hash_unique` ON `individual_customers` (`activation_hash`);--> statement-breakpoint
CREATE TABLE `owner_audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner` text NOT NULL,
	`action` text NOT NULL,
	`school_id` integer,
	`target` text,
	`metadata` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`school_id`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `owner_audit_school_idx` ON `owner_audit` (`school_id`,`id`);--> statement-breakpoint
CREATE TABLE `owner_request_review` (
	`request_id` integer PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `school_requests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `school_access` (
	`school_id` integer PRIMARY KEY NOT NULL,
	`request_id` integer,
	`status` text DEFAULT 'draft' NOT NULL,
	`campus` text DEFAULT '' NOT NULL,
	`contact_name` text DEFAULT '' NOT NULL,
	`contact_email` text DEFAULT '' NOT NULL,
	`academic_year` text DEFAULT '' NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`grades` text DEFAULT '[]' NOT NULL,
	`subjects` text DEFAULT '[]' NOT NULL,
	`module_grants` text DEFAULT '{}' NOT NULL,
	`student_limit` integer,
	`teacher_limit` integer,
	`section_limit` integer,
	`starts_at` integer,
	`ends_at` integer,
	`delegated` integer DEFAULT true NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`school_id`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`request_id`) REFERENCES `school_requests`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `school_access_request_id_unique` ON `school_access` (`request_id`);