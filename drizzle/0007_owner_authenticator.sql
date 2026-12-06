CREATE TABLE `owner_auth_limits` (
	`bucket` text PRIMARY KEY NOT NULL,
	`reset_at` integer NOT NULL,
	`attempts` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `owner_auth_sessions` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`credentials_id` text NOT NULL,
	`kind` text NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `owner_auth_sessions_expiry_idx` ON `owner_auth_sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `owner_authenticator_use` (
	`credentials_id` text PRIMARY KEY NOT NULL,
	`counter` integer NOT NULL
);
