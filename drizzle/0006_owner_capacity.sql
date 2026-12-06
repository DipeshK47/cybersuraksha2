ALTER TABLE `students` ADD `status` text DEFAULT 'active' NOT NULL;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS owner_section_capacity BEFORE INSERT ON classes
WHEN (SELECT COUNT(*) FROM classes WHERE school_id = NEW.school_id)
  >= (SELECT section_limit FROM school_access WHERE school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'owner_section_capacity');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS owner_student_capacity BEFORE INSERT ON students
WHEN NEW.status = 'active'
  AND NOT EXISTS (SELECT 1 FROM students WHERE school_id = NEW.school_id AND class_name = NEW.class_name AND roll_no = NEW.roll_no)
  AND (SELECT COUNT(*) FROM students WHERE school_id = NEW.school_id AND status = 'active')
    >= (SELECT student_limit FROM school_access WHERE school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'owner_student_capacity');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS owner_student_reactivation BEFORE UPDATE OF status ON students
WHEN OLD.status <> 'active' AND NEW.status = 'active'
  AND (SELECT COUNT(*) FROM students WHERE school_id = NEW.school_id AND status = 'active')
    >= (SELECT student_limit FROM school_access WHERE school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'owner_student_capacity');
END;
--> statement-breakpoint
CREATE VIEW IF NOT EXISTS owner_staff_reservations AS
SELECT school_id, email FROM teachers WHERE status IN ('pending', 'active')
UNION
SELECT school_id, email FROM invites
WHERE accepted_at IS NULL AND expires_at > CAST(unixepoch('subsec') * 1000 AS INTEGER);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS owner_invite_capacity BEFORE INSERT ON invites
WHEN (SELECT COUNT(*) FROM owner_staff_reservations WHERE school_id = NEW.school_id AND email <> NEW.email)
  >= (SELECT teacher_limit FROM school_access WHERE school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'owner_teacher_capacity');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS owner_teacher_capacity BEFORE INSERT ON teachers
WHEN NEW.status IN ('pending', 'active')
  AND (SELECT COUNT(*) FROM owner_staff_reservations WHERE school_id = NEW.school_id AND email <> NEW.email)
    >= (SELECT teacher_limit FROM school_access WHERE school_id = NEW.school_id)
  AND NOT EXISTS (
    SELECT 1 FROM owner_staff_reservations WHERE school_id = NEW.school_id AND email = NEW.email
  )
BEGIN
  SELECT RAISE(ABORT, 'owner_teacher_capacity');
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS owner_teacher_reactivation BEFORE UPDATE OF status ON teachers
WHEN OLD.status = 'suspended' AND NEW.status IN ('pending', 'active')
  AND (SELECT COUNT(*) FROM owner_staff_reservations WHERE school_id = NEW.school_id)
    >= (SELECT teacher_limit FROM school_access WHERE school_id = NEW.school_id)
BEGIN
  SELECT RAISE(ABORT, 'owner_teacher_capacity');
END;
