CREATE TABLE `owner_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`password_hash` text,
	`authenticator` text,
	`invite_hash` text,
	`invite_expires_at` integer,
	`revoked_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `owner_accounts_email_unique` ON `owner_accounts` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `owner_accounts_invite_hash_unique` ON `owner_accounts` (`invite_hash`);