CREATE TABLE `school_account_activations` (
	`id` text PRIMARY KEY NOT NULL,
	`school_id` integer NOT NULL,
	`teacher_id` integer,
	`student_id` integer,
	`recipient_email` text NOT NULL,
	`purpose` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`revoked_at` integer,
	`next_attempt_at` integer NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`lease` text,
	`sent_at` integer,
	FOREIGN KEY (`school_id`) REFERENCES `schools`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`teacher_id`) REFERENCES `teachers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`student_id`) REFERENCES `students`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "school_activation_one_account" CHECK(("school_account_activations"."teacher_id" IS NULL) <> ("school_account_activations"."student_id" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `school_activation_delivery_idx` ON `school_account_activations` (`next_attempt_at`) WHERE "school_account_activations"."sent_at" IS NULL AND "school_account_activations"."used_at" IS NULL AND "school_account_activations"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX `school_activation_teacher_idx` ON `school_account_activations` (`teacher_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `school_activation_student_idx` ON `school_account_activations` (`student_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `students` ADD `password_setup_required` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `students` ADD `contact_email` text;--> statement-breakpoint
ALTER TABLE `teachers` ADD `password_setup_required` integer DEFAULT false NOT NULL;