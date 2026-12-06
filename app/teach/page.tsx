"use client";

import Link from "next/link";
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import { TeacherHeader } from "../components/TeacherHeader";
import { getJson, readJson } from "../lib/read-json";

type Student = {
  id: number;
  className: string;
  rollNo: string;
  name: string;
  hasContactEmail: boolean;
  passwordSetupRequired: boolean;
  delivery?: string;
};

type AcademyPayload = {
  students: Student[];
  error?: string;
  canAddContact?: boolean;
};

export default function RosterPage() {
  const [students, setStudents] = useState<Student[]>([]);
  const [activeClass, setActiveClass] = useState("all");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [canAddContact, setCanAddContact] = useState(false);

  const loadStudents = useCallback(async () => {
    setLoading(true);
    const payload = await getJson<AcademyPayload>("/api/academy?active=1");
    if (payload.students) { setStudents(payload.students); setCanAddContact(Boolean(payload.canAddContact)); }
    else setStatus(payload.error ?? "Unable to load students.");
    setLoading(false);
  }, []);

  useEffect(() => {
    // The callback performs the API synchronization and owns its loading state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadStudents();
  }, [loadStudents]);

  const classes = useMemo(
    () => Array.from(new Set(students.map((student) => student.className))).sort(),
    [students],
  );
  const filteredStudents =
    activeClass === "all"
      ? students
      : students.filter((student) => student.className === activeClass);

  async function createAccounts(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus("");
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const className = String(form.get("className") ?? "").trim();
    const rows = String(form.get("students") ?? "")
      .split("\n")
      .map((line) => {
        const [rollNo, email, ...nameParts] = line.split(",").map((part) => part.trim());
        return { rollNo, email, name: nameParts.join(", ").trim() };
      })
      .filter((student) => student.rollNo || student.name || student.email);
    const response = await fetch("/api/students", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ className, students: rows }),
    });
    const payload = await readJson<{
      students?: Student[];
      error?: string;
    }>(response);
    if (!response.ok) {
      setStatus(payload.error ?? "Unable to create accounts.");
      return;
    }
    if (!payload.students?.length) {
      setStatus("Those roll numbers already exist in this class.");
      return;
    }
    setActiveClass(className.toUpperCase());
    setStatus(`${payload.students.length} student account${payload.students.length === 1 ? "" : "s"} created. Activation emails queued.`);
    formElement.reset();
    await loadStudents();
  }

  async function resetPassword(student: Student, email?: string) {
    if (!student.passwordSetupRequired && !window.confirm(`Sign ${student.name} out and email a password link?`)) return;
    const response = await fetch(`/api/students/${student.id}/reset`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }),
    });
    const payload = await readJson<{ error?: string }>(response);
    if (!response.ok) { setStatus(payload.error ?? "Could not queue the email."); return; }
    setStatus("Password email queued.");
    await loadStudents();
  }

  async function removeStudent(student: Student) {
    if (!window.confirm(`Remove ${student.name} from the roster?`)) return;
    const response = await fetch(`/api/students/${student.id}`, {
      method: "DELETE",
    });
    if (!response.ok) {
      setStatus("Unable to remove this student.");
      return;
    }
    setStatus(`${student.name} was removed.`);
    await loadStudents();
  }

  return (
    <main className="teacherPage">
      <TeacherHeader active="roster" />
      <div className="teacherShell">
        <section className="teacherIntro">
          <h1>Class roster</h1>
          <p>
            Add students with an email address they or their guardian can access.
          </p>
        </section>

        <section className="teacherPanel addStudentsPanel">
          <h2>Add students</h2>
          <form method="post" onSubmit={createAccounts}>
            <label htmlFor="class-name">Class name (e.g. 7B)</label>
            <input id="class-name" name="className" required />
            <label htmlFor="student-lines">One student per line: roll number, email, name</label>
            <textarea
              id="student-lines"
              name="students"
              placeholder={"17, guardian17@example.com, Aarav Sharma\n18, guardian18@example.com, Diya Patel"}
              required
              rows={5}
            />
            <button className="teacherPrimary" type="submit">
              Create accounts
            </button>
          </form>
        </section>

        <section className="teacherPanel studentPanel">
          <div className="panelHeading">
            <div>
              <p className="teacherKicker">Account control</p>
              <h2>
                Students{activeClass !== "all" ? ` — ${activeClass}` : ""}
              </h2>
            </div>
            <span className="studentCount">{filteredStudents.length} accounts</span>
          </div>
          <nav className="classFilters" aria-label="Filter by class">
            <button
              className={activeClass === "all" ? "active" : ""}
              onClick={() => setActiveClass("all")}
              type="button"
            >
              All classes
            </button>
            {classes.map((className) => (
              <button
                className={activeClass === className ? "active" : ""}
                key={className}
                onClick={() => setActiveClass(className)}
                type="button"
              >
                {className}
              </button>
            ))}
          </nav>

          {status ? <p className="teacherStatus">{status}</p> : null}
          {loading ? (
            <p className="teacherEmpty">Loading roster…</p>
          ) : (
            <div className="tableScroller">
              <table className="teacherTable">
                <thead>
                  <tr>
                    <th>Class</th>
                    <th>Roll</th>
                    <th>Name</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {filteredStudents.map((student) => (
                    <tr key={student.id}>
                      <td>{student.className}</td>
                      <td>{student.rollNo}</td>
                      <td>{student.name}{student.delivery && <small> · Email: {student.delivery}</small>}</td>
                      <td>
                        <div className="tableActions">
                          <Link href={`/teach/lms/students/${student.id}`}>report</Link>
                          {student.hasContactEmail ? <button onClick={() => void resetPassword(student)} type="button">
                            <RotateCcw aria-hidden="true" /> {student.passwordSetupRequired ? "Resend email" : "Reset password"}
                          </button> : canAddContact && <details><summary>Add email</summary><form method="post" onSubmit={event => {
                            event.preventDefault();
                            const email = String(new FormData(event.currentTarget).get("email"));
                            void resetPassword(student, email);
                          }}>
                            <label>Student or guardian email<input name="email" type="email" required /></label>
                            <button>Send email</button>
                          </form></details>}
                          <button className="danger" onClick={() => removeStudent(student)} type="button">
                            <Trash2 aria-hidden="true" /> remove
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
