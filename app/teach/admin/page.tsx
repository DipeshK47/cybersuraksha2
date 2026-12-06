"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { SchoolCurriculum } from "../../components/lms/SchoolCurriculum";
import { TeacherHeader } from "../../components/TeacherHeader";
import { getJson, readJson } from "../../lib/read-json";

/**
 * School-admin console: teacher onboarding (invites), account status, class
 * creation, and the class assignments that define what each teacher can see.
 *
 * The page self-gates: every endpoint here is school_admin-only, so a plain
 * teacher simply gets the "not available" state rather than a broken screen.
 */

type Teacher = {
  id: number;
  name: string;
  email: string;
  role: "teacher" | "school_admin";
  status: "pending" | "active" | "suspended";
  passwordSetupRequired: boolean;
  delivery?: string;
};

type SchoolClass = { id: number; grade: number; section: string; name: string };

type Invite = {
  id: number;
  email: string;
  role: string;
  acceptedAt: string | null;
  expiresAt: number;
};

/** Resolved when the list is fetched — expiry must not be recomputed on render. */
type InviteRow = Invite & { state: "accepted" | "expired" | "pending" };

function withState(invite: Invite): InviteRow {
  return {
    ...invite,
    state: invite.acceptedAt
      ? "accepted"
      : invite.expiresAt < Date.now()
        ? "expired"
        : "pending",
  };
}

type StatusAction = "approve" | "suspend" | "reactivate";

const actionsFor = (status: Teacher["status"]): StatusAction[] =>
  status === "pending"
    ? ["approve"]
    : status === "active"
      ? ["suspend"]
      : ["reactivate"];

export default function AdminPage() {
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [invites, setInvites] = useState<InviteRow[]>([]);
  const [allowed, setAllowed] = useState(true);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");

  const [assignTeacherId, setAssignTeacherId] = useState("");
  const [assignedIds, setAssignedIds] = useState<number[]>([]);
  const [assignLoading, setAssignLoading] = useState(false);
  // The teacher whose classes are on screen right now. A slower reply for a
  // previously selected teacher must never replace these checkboxes, or Save
  // would grant this teacher the other teacher's classes.
  const selectedTeacherRef = useRef("");

  const load = useCallback(async () => {
    setLoading(true);
    // `finally` owns the spinner: a dropped connection or a non-JSON reply must
    // still clear it, or the console sits on "Loading…" forever.
    try {
      const [teacherRes, classRes, inviteRes] = await Promise.all([
        fetch("/api/admin/teachers"),
        fetch("/api/admin/classes"),
        fetch("/api/admin/invites"),
      ]);
      if (teacherRes.status === 403) {
        setAllowed(false);
        return;
      }
      setAllowed(true);
      const teachers = await readJson<{ teachers?: Teacher[]; error?: string }>(
        teacherRes,
      );
      if (teachers.teachers) setTeachers(teachers.teachers);
      const classes = await readJson<{
        classes?: SchoolClass[];
        error?: string;
      }>(classRes);
      if (classes.classes) setClasses(classes.classes);
      const invites = await readJson<{ invites?: Invite[]; error?: string }>(
        inviteRes,
      );
      if (invites.invites) setInvites(invites.invites.map(withState));
    } catch {
      setStatus("Could not reach the server. Is it still running?");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // The callback owns its own loading state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function sendInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const response = await fetch("/api/admin/invites", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: form.get("name"), email: form.get("email"), role: form.get("role") }),
    });
    const payload = await readJson<{
      teacher?: { email: string };
      error?: string;
    }>(response);
    if (!response.ok || !payload.teacher) {
      setStatus(payload.error ?? "Unable to create that invite.");
      return;
    }
    setStatus(`Activation email queued for ${payload.teacher.email}.`);
    formElement.reset();
    await load();
  }

  async function sendPasswordEmail(teacher: Teacher) {
    if (!teacher.passwordSetupRequired && !window.confirm(`Sign ${teacher.name} out and email a password link?`)) return;
    const response = await fetch(`/api/admin/teachers/${teacher.id}/reset`, { method: "POST" });
    const payload = await readJson<{ error?: string }>(response);
    setStatus(response.ok ? "Password email queued." : payload.error ?? "Could not queue the email.");
    if (response.ok) await load();
  }

  async function changeStatus(teacher: Teacher, action: StatusAction) {
    const response = await fetch(`/api/admin/teachers/${teacher.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
    if (!response.ok) {
      const payload = await readJson<{ error?: string }>(response);
      setStatus(payload.error ?? "Unable to update that account.");
      return;
    }
    setStatus(`${teacher.name} — ${action}d.`);
    await load();
  }

  async function createClass(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const response = await fetch("/api/admin/classes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grade: form.get("grade"),
        section: form.get("section"),
      }),
    });
    const payload = await readJson<{ error?: string }>(response);
    if (!response.ok) {
      setStatus(payload.error ?? "Unable to create that class.");
      return;
    }
    setStatus("Class created.");
    formElement.reset();
    await load();
  }

  async function selectTeacherForAssignment(teacherId: string) {
    selectedTeacherRef.current = teacherId;
    setAssignTeacherId(teacherId);
    setAssignedIds([]);
    if (!teacherId) {
      setAssignLoading(false);
      return;
    }
    setAssignLoading(true);
    const payload = await getJson<{ classes?: { id: number }[]; error?: string }>(
      `/api/admin/teachers/${teacherId}/classes`,
    );
    if (selectedTeacherRef.current !== teacherId) return; // stale reply
    setAssignLoading(false);
    if (!payload.classes) {
      // Without the current assignments, Save would overwrite them blindly.
      setStatus(payload.error ?? "Unable to load that teacher’s classes.");
      selectedTeacherRef.current = "";
      setAssignTeacherId("");
      return;
    }
    setAssignedIds(payload.classes.map((item) => item.id));
  }

  async function saveAssignments() {
    const response = await fetch(
      `/api/admin/teachers/${assignTeacherId}/classes`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ classIds: assignedIds }),
      },
    );
    const payload = await readJson<{ error?: string }>(response);
    setStatus(
      response.ok
        ? "Class assignments saved."
        : (payload.error ?? "Unable to save assignments."),
    );
  }

  if (!allowed) {
    return (
      <main className="teacherPage">
        <TeacherHeader active="admin" />
        <div className="teacherShell">
          <section className="teacherIntro">
            <h1>School admin only</h1>
            <p>
              Teacher onboarding, class creation, and class assignments are
              managed by your school admin. Ask them if you need access to
              another class.
            </p>
          </section>
        </div>
      </main>
    );
  }

  return (
    <main className="teacherPage">
      <TeacherHeader active="admin" />
      <div className="teacherShell">
        <section className="teacherIntro">
          <h1>School admin</h1>
          <p>
            Invite teachers, approve or suspend accounts, create classes, and
            decide which classes each teacher can see. A teacher only ever sees
            students in the classes assigned here.
          </p>
        </section>

        {status ? <p className="teacherStatus">{status}</p> : null}

        <SchoolCurriculum />

        <section className="teacherPanel">
          <h2>Add staff</h2>
          <form method="post" onSubmit={sendInvite}>
            <label htmlFor="invite-name">Name</label>
            <input id="invite-name" name="name" required minLength={2} maxLength={120} />
            <label htmlFor="invite-email">Work email</label>
            <input id="invite-email" name="email" required type="email" />
            <label htmlFor="invite-role">Role</label>
            <select defaultValue="teacher" id="invite-role" name="role">
              <option value="teacher">Teacher</option>
              <option value="school_admin">School admin</option>
            </select>
            <button className="teacherPrimary" type="submit">
              Create account
            </button>
          </form>

        </section>

        <section className="teacherPanel">
          <div className="panelHeading">
            <div>
              <p className="teacherKicker">Accounts</p>
              <h2>Teachers</h2>
            </div>
            <span className="studentCount">{teachers.length} accounts</span>
          </div>
          {loading ? (
            <p className="teacherEmpty">Loading accounts…</p>
          ) : (
            <div className="tableScroller">
              <table className="teacherTable">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {teachers.map((teacher) => (
                    <tr key={teacher.id}>
                      <td>{teacher.name}</td>
                      <td>{teacher.email}</td>
                      <td>
                        {teacher.role === "school_admin" ? "School admin" : "Teacher"}
                      </td>
                      <td>{teacher.status}{teacher.delivery && <small> · Email: {teacher.delivery}</small>}</td>
                      <td>
                        <div className="tableActions">
                          {teacher.status !== "suspended" && <button type="button" onClick={() => void sendPasswordEmail(teacher)}>
                            {teacher.passwordSetupRequired ? "Resend email" : "Reset password"}
                          </button>}
                          {(teacher.status === "pending" && teacher.passwordSetupRequired ? ["suspend"] as const : actionsFor(teacher.status)).map((action) => (
                            <button
                              className={action === "suspend" ? "danger" : ""}
                              key={action}
                              onClick={() => void changeStatus(teacher, action)}
                              type="button"
                            >
                              {action}
                            </button>
                          ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="teacherPanel">
          <h2>Classes</h2>
          <form method="post" onSubmit={createClass}>
            <label htmlFor="class-grade">Grade</label>
            <input
              id="class-grade"
              max={12}
              min={1}
              name="grade"
              required
              type="number"
            />
            <label htmlFor="class-section">Section (optional)</label>
            <input id="class-section" maxLength={4} name="section" placeholder="A" />
            <button className="teacherPrimary" type="submit">
              Create class
            </button>
          </form>
          <nav className="classFilters" aria-label="Existing classes">
            {classes.length ? (
              classes.map((item) => <span key={item.id}>{item.name}</span>)
            ) : (
              <p className="teacherEmpty">No classes yet.</p>
            )}
          </nav>
        </section>

        <section className="teacherPanel">
          <h2>Class assignments</h2>
          <label htmlFor="assign-teacher">Teacher</label>
          <select
            id="assign-teacher"
            onChange={(event) =>
              void selectTeacherForAssignment(event.target.value)
            }
            value={assignTeacherId}
          >
            <option value="">Choose a teacher…</option>
            {teachers.map((teacher) => (
              <option key={teacher.id} value={teacher.id}>
                {teacher.name} — {teacher.email}
              </option>
            ))}
          </select>

          {assignTeacherId && !assignLoading ? (
            <>
              <fieldset className="assignGrid">
                <legend>Classes this teacher can see</legend>
                {classes.map((item) => (
                  <label key={item.id}>
                    <input
                      checked={assignedIds.includes(item.id)}
                      onChange={(event) =>
                        setAssignedIds((current) =>
                          event.target.checked
                            ? [...current, item.id]
                            : current.filter((id) => id !== item.id),
                        )
                      }
                      type="checkbox"
                    />
                    {item.name}
                  </label>
                ))}
              </fieldset>
              <button
                className="teacherPrimary"
                onClick={() => void saveAssignments()}
                type="button"
              >
                Save assignments
              </button>
            </>
          ) : null}
          {assignLoading ? (
            <p className="teacherEmpty">Loading assignments…</p>
          ) : null}
        </section>

        <section className="teacherPanel">
          <div className="panelHeading">
            <div>
              <p className="teacherKicker">Onboarding</p>
              <h2>Invites</h2>
            </div>
          </div>
          {invites.length ? (
            <div className="tableScroller">
              <table className="teacherTable">
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Role</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  {invites.map((invite) => (
                    <tr key={invite.id}>
                      <td>{invite.email}</td>
                      <td>{invite.role}</td>
                      <td>{invite.state}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="teacherEmpty">No invites issued yet.</p>
          )}
        </section>
      </div>
    </main>
  );
}
