ALTER TABLE `schools` ADD `is_demo` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `schools` SET `is_demo` = 1 WHERE `slug` IN ('sample', 'cybershiksha-demo');
