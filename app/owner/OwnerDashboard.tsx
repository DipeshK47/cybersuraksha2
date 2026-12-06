"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ArrowUpRight, BookOpen, Building2, ClipboardList, History, LayoutDashboard, LogOut, ShieldCheck, UserRound } from "lucide-react";
import type { GrantInput, Profile, SchoolGrantInput, ownerCatalog, ownerCustomer, ownerOverview, ownerSchool } from "../lib/owner-data";
import type { ownerAccessList } from "../lib/owner-accounts";
import { postJson, readJson } from "../lib/read-json";
import { BrandLogo } from "../components/BrandLogo";
import styles from "./owner.module.css";

type Overview = Awaited<ReturnType<typeof ownerOverview>> & { catalog: typeof ownerCatalog; ownerAccess: Awaited<ReturnType<typeof ownerAccessList>> | null };
type School = NonNullable<Awaited<ReturnType<typeof ownerSchool>>>;
type Customer = NonNullable<Awaited<ReturnType<typeof ownerCustomer>>>;
type Area = "Overview" | "Schools" | "Customers" | "Requests" | "History" | "Owners";
type Result = { id?: number; acceptUrl?: string; activation?: string; skipped?: number; students?: unknown[]; error?: string };
type Submit = (data: Record<string, unknown>) => Promise<Result | null>;

const menu = [
  { name: "Overview", icon: LayoutDashboard }, { name: "Schools", icon: Building2 },
  { name: "Customers", icon: UserRound }, { name: "Requests", icon: ClipboardList }, { name: "History", icon: History },
  { name: "Owners", icon: ShieldCheck },
] as const;

const showDate = (value: number | null) => value === null ? "Open-ended" : new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(value);
const match = (query: string, ...values: string[]) => values.join(" ").toLowerCase().includes(query.trim().toLowerCase());

async function api<T>(query = "", input?: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/owner" + query, input ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  } : { cache: "no-store" });
  const payload = await readJson<T & { error?: string }>(response);
  if (response.status === 403 && payload.error === "Owner sign-in required.") window.location.replace("/owner/sign-in");
  if (!response.ok || payload.error) throw new Error(payload.error ?? "The request failed.");
  return payload;
}

export function OwnerDashboard() {
  const [area, setArea] = useState<Area>("Overview");
  const [selected, setSelected] = useState<number | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [school, setSchool] = useState<School | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [oneTime, setOneTime] = useState<Result | null>(null);

  const refresh = useCallback(async () => {
    const result = await api<Overview>();
    setOverview(result);
    if (selected !== null && area === "Schools") setSchool(await api<School>(`?school=${selected}`));
    if (selected !== null && area === "Customers") setCustomer(await api<Customer>(`?customer=${selected}`));
  }, [area, selected]);

  useEffect(() => {
    let ignore = false;
    if (!overview) {
      api<Overview>().then(data => { if (!ignore) setOverview(data); }).catch(error => { if (!ignore) setError(error.message); });
    }
    if (selected !== null && area === "Schools" && overview) api<School>(`?school=${selected}`).then(data => { if (!ignore) setSchool(data); }).catch(error => { if (!ignore) setError(error.message); });
    if (selected !== null && area === "Customers" && overview) api<Customer>(`?customer=${selected}`).then(data => { if (!ignore) setCustomer(data); }).catch(error => { if (!ignore) setError(error.message); });
    return () => { ignore = true; };
  }, [area, selected, overview]);

  const checkingDelivery = school && [...school.staff, ...school.learners]
    .some(account => account.delivery === "Queued" || account.delivery === "Retry scheduled");
  useEffect(() => {
    if (!school?.id || !checkingDelivery || busy) return;
    const schoolId = school.id;
    let active = true;
    const poll = setInterval(() => {
      api<School>(`?school=${schoolId}`).then(data => {
        if (active) setSchool(data);
      }).catch(() => {});
    }, 5_000);
    return () => { active = false; clearInterval(poll); };
  }, [school?.id, checkingDelivery, busy]);

  function navigate(next: Area, account: number | null = null, filter = "") {
    setArea(next); setSelected(account); setQuery(""); setStatus(filter); setCreating(false);
    setSchool(null); setCustomer(null); setError(""); setNotice(""); setOneTime(null);
  }

  const submit: Submit = async input => {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api<Result>("", input);
      if (result.acceptUrl) setOneTime(result);
      else if (input.action === "owner.revoke") setOneTime(null);
      if (input.action === "school.delete") {
        navigate("Schools");
        setOverview(await api<Overview>());
        setNotice("School deleted.");
        return result;
      }
      await refresh();
      if (result.students) setNotice(`${result.students.length} students added${result.skipped ? ` · ${result.skipped} existing rows skipped` : ""}.`);
      else if (input.action === "owner.invite") setNotice("Owner setup link created.");
      else if (input.action === "owner.revoke") setNotice("Owner access removed.");
      else if (input.action === "teacher.demo.create") setNotice("Demo staff account created.");
      else if (input.action === "teacher.invite") setNotice("Staff account created.");
      else setNotice(result.activation === "queued" ? "Password email requested." : "Changes saved.");
      return result;
    } catch (error) {
      setError(error instanceof Error ? error.message : "The request failed.");
      return null;
    } finally { setBusy(false); }
  };

  async function exportRoster(schoolId: number) {
    setError("");
    try {
      const response = await fetch("/api/owner", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "school.export", schoolId }) });
      if (!response.ok) throw new Error((await readJson<{ error?: string }>(response)).error ?? "The export failed.");
      const href = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = href; link.download = `school-${schoolId}-roster.csv`; link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    } catch (error) { setError(error instanceof Error ? error.message : "The export failed."); }
  }

  async function signOut() {
    setBusy(true);
    const { ok, payload } = await postJson<{ error?: string }>("/api/owner/auth", { action: "sign-out" });
    if (ok && !payload.error) window.location.replace("/owner/sign-in");
    else { setError(payload.error ?? "Could not sign out."); setBusy(false); }
  }

  const goSchool = (id: number) => navigate("Schools", id);
  const goCustomer = (id: number) => navigate("Customers", id);
  const now = overview?.serverNow ?? 0;
  const soon = (endsAt: number | null) => endsAt !== null && endsAt >= now && endsAt - now <= 30 * 86400000;

  return <div className={styles.shell} translate="no" data-no-translate>
    <aside className={styles.sidebar}>
      <div className={styles.wordmark}><BrandLogo /></div>
      <nav aria-label="Owner workspace">
        {menu.filter(item => item.name !== "Owners" || overview?.ownerAccess).map(({ name, icon: Icon }) => <button key={name} type="button" aria-current={area === name ? "page" : undefined} onClick={() => navigate(name)}><Icon size={18} /><span>{name}</span></button>)}
      </nav>
      <button type="button" className={styles.signOut} onClick={() => void signOut()} disabled={busy}><LogOut size={17} /> Sign out</button>
    </aside>
    <main className={styles.main} aria-busy={busy}>
      <header className={styles.top}>
        <div>
          {selected !== null && <button type="button" className={styles.back} onClick={() => navigate(area)}><ArrowLeft size={16} /> {area}</button>}
          <h1>{school?.name ?? customer?.name ?? area}</h1>
          {customer && <p>{customer.email}</p>}
        </div>
        {school && <button type="button" disabled={busy} onClick={() => {
          const confirmedName = window.prompt(`Permanently delete ${school.name} and its accounts, sections, assignments and progress? Type the exact school name to confirm.`);
          if (confirmedName !== null) void submit({ action: "school.delete", schoolId: school.id, confirmedName });
        }}>Delete school</button>}
        {selected === null && (area === "Schools" || area === "Customers") && <button type="button" className={styles.primary} onClick={() => setCreating(!creating)}>{creating ? "Cancel" : area === "Schools" ? "Add school" : "Add customer"}</button>}
      </header>
      {error && <p className={styles.error} role="alert">{error}</p>}
      {notice && <p className={styles.notice} role="status">{notice}</p>}
      {oneTime && <section className={styles.panel} aria-label="One-time credentials">
        <div className={styles.panelTitle}><h2>One-time link</h2><button type="button" onClick={() => setOneTime(null)}>Dismiss</button></div>
        {area === "Owners" && <p>Share this link privately with the invited owner. It expires after 24 hours.</p>}
        {oneTime.acceptUrl && <><input readOnly value={oneTime.acceptUrl} aria-label="One-time activation link" onFocus={event => event.currentTarget.select()} /><button type="button" onClick={() => void navigator.clipboard.writeText(oneTime.acceptUrl!).then(() => setNotice("Link copied.")).catch(() => setError("Select the link and copy it manually."))}>Copy link</button></>}
      </section>}
      {!overview && !error && <p role="status">Loading…</p>}
      {overview && area === "Overview" && <>
        <div className={styles.metrics}>
          <Metric label="Active schools" total={overview.schools.filter(row => row.open).length} onClick={() => navigate("Schools", null, "active")} />
          <Metric label="Active customers" total={overview.customers.filter(row => row.open).length} onClick={() => navigate("Customers", null, "active")} />
          <Metric label="Student seats" total={overview.schools.reduce((count, row) => count + row.studentCount, 0)} onClick={() => navigate("Schools")} />
          <Metric label="Pending requests" total={overview.requests.filter(row => !row.schoolId && row.review?.status !== "declined").length} onClick={() => navigate("Requests", null, "pending")} />
        </div>
        <section className={styles.panel}><div className={styles.panelTitle}><h2>Expiring in 30 days</h2></div>
          <Table titles={["Account", "Access ends"]}>
            {overview.schools.filter(row => row.open && soon(row.endsAt)).map(row => <tr key={`s${row.id}`}><td><button className={styles.textButton} onClick={() => goSchool(row.id)}>{row.name}</button></td><td>{showDate(row.endsAt)}</td></tr>)}
            {overview.customers.filter(row => row.open && soon(row.endsAt)).map(row => <tr key={`c${row.id}`}><td><button className={styles.textButton} onClick={() => goCustomer(row.id)}>{row.name}</button></td><td>{showDate(row.endsAt)}</td></tr>)}
            {!overview.schools.some(row => row.open && soon(row.endsAt)) && !overview.customers.some(row => row.open && soon(row.endsAt)) && <Empty columns={2}>No accounts expire in the next 30 days.</Empty>}
          </Table>
        </section>
        <section className={styles.panel}><h2>Activity</h2><HistoryTable rows={overview.history.slice(0, 8)} /></section>
      </>}
      {overview && area === "Schools" && selected === null && <>
        {creating && <section className={styles.panel}><CreateSchool busy={busy} submit={submit} done={goSchool} /></section>}
        <section className={styles.panel}>
          <Filters query={query} setQuery={setQuery} status={status} setStatus={setStatus} />
          <Table titles={["School", "Access", "Students", "Staff seats", "Sections", "Ends"]}>
            {overview.schools.filter(row => match(query, row.name) && (!status || (status === "active" ? row.open : row.status === status))).map(row => <tr key={row.id}>
              <td><button type="button" className={styles.textButton} onClick={() => goSchool(row.id)}>{row.name}</button></td>
              <td><Status value={row.status === "active" && !row.open ? "inactive" : row.status} /></td>
              <td>{row.studentCount}{row.studentLimit !== null ? ` / ${row.studentLimit}` : ""}</td><td>{row.staffUsed}{row.teacherLimit !== null ? ` / ${row.teacherLimit}` : ""}</td>
              <td>{row.sectionCount}{row.sectionLimit !== null ? ` / ${row.sectionLimit}` : ""}</td><td>{showDate(row.endsAt)}</td></tr>)}
            {!overview.schools.some(row => match(query, row.name) && (!status || (status === "active" ? row.open : row.status === status))) && <Empty columns={6}>No matching schools.</Empty>}
          </Table>
        </section>
      </>}
      {overview && area === "Customers" && selected === null && <>
        {creating && <section className={styles.panel}><form method="post" className={styles.formRow} onSubmit={async event => {
          event.preventDefault(); const data = new FormData(event.currentTarget);
          const result = await submit({ action: "customer.create", ...Object.fromEntries(data) });
          if (result?.id) goCustomer(result.id);
        }}><label>Name<input name="name" required maxLength={160} /></label><label>Email<input name="email" type="email" required maxLength={254} /></label><button className={styles.primary} disabled={busy}>Create customer</button></form></section>}
        <section className={styles.panel}>
          <Filters query={query} setQuery={setQuery} status={status} setStatus={setStatus} />
          <Table titles={["Customer", "Access", "Activation", "Ends"]}>
            {overview.customers.filter(row => match(query, row.name, row.email) && (!status || (status === "active" ? row.open : row.status === status))).map(row => <tr key={row.id}><td><button className={styles.textButton} onClick={() => goCustomer(row.id)}>{row.name}</button><small>{row.email}</small></td><td><Status value={row.status === "active" && !row.open ? "inactive" : row.status} /></td><td>{row.activated ? "Accepted" : "Pending"}</td><td>{showDate(row.endsAt)}</td></tr>)}
            {!overview.customers.some(row => match(query, row.name, row.email) && (!status || (status === "active" ? row.open : row.status === status))) && <Empty columns={4}>No matching customers.</Empty>}
          </Table>
        </section>
      </>}
      {overview && area === "Requests" && <section className={styles.panel}>
        <div className={styles.filters}><label>Search requests<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label><label>Show<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All requests</option><option value="pending">Pending</option></select></label></div>
        {overview.requests.filter(row => match(query, row.request.schoolName, row.request.contactEmail) && (status !== "pending" || (!row.schoolId && row.review?.status !== "declined"))).map(row => <RequestItem key={row.request.id + (row.review?.status ?? "")} row={row} busy={busy} submit={submit} done={goSchool} />)}
        {!overview.requests.some(row => match(query, row.request.schoolName, row.request.contactEmail) && (status !== "pending" || (!row.schoolId && row.review?.status !== "declined"))) && <p>No matching requests.</p>}
      </section>}
      {overview?.ownerAccess && area === "Owners" && <OwnerAccess access={overview.ownerAccess} now={now} busy={busy} submit={submit} />}
      {overview && area === "History" && <section className={styles.panel}><HistoryTable rows={overview.history} /></section>}
      {overview && school && <SchoolDetail key={school.id} school={school} overview={overview} busy={busy} submit={submit} onExport={() => void exportRoster(school.id)} />}
      {overview && customer && <CustomerDetail key={`${customer.id}:${customer.revision}`} customer={customer} catalog={overview.catalog} busy={busy} submit={submit} />}
      {selected !== null && !school && !customer && !error && <p role="status">Loading account…</p>}
    </main>
  </div>;
}

function OwnerAccess({ access, now, busy, submit }: {
  access: NonNullable<Overview["ownerAccess"]>; now: number; busy: boolean; submit: Submit;
}) {
  return <section className={styles.panel}>
    <form method="post" className={styles.formRow} onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const data = new FormData(form);
      if (await submit({ action: "owner.invite", email: data.get("email"), canManageOwners: data.has("canManageOwners") })) form.reset();
    }}>
      <label>Owner email<input name="email" type="email" required maxLength={254} /></label>
      <label className={styles.check}><input type="checkbox" name="canManageOwners" />Can manage owners</label>
      <button className={styles.primary} disabled={busy}>Create setup link</button>
    </form>
    <Table titles={["Email", "Status", "Can manage owners", "Actions"]}>
      <tr><td>{access.primaryEmail}</td><td>Primary owner</td><td>Yes</td><td /></tr>
      {access.accounts.map(account => {
        const status = account.revokedAt ? "revoked" : account.active ? "active" : (account.inviteExpiresAt ?? 0) > now ? "pending" : "expired";
        return <tr key={account.email}>
          <td>{account.email}</td><td><Status value={status} /></td><td>{account.canManageOwners ? "Yes" : "No"}</td>
          <td><div className={styles.actions}>
            {!account.active && <button type="button" disabled={busy} onClick={() => void submit({ action: "owner.invite", email: account.email })}>New setup link</button>}
            {!account.revokedAt && account.email !== access.signedInEmail && <button type="button" disabled={busy} onClick={() => {
              if (window.confirm(`Remove owner access for ${account.email}?`)) void submit({ action: "owner.revoke", email: account.email });
            }}>Remove access</button>}
          </div></td>
        </tr>;
      })}
    </Table>
  </section>;
}

function Filters({ query, setQuery, status, setStatus }: { query: string; setQuery: (value: string) => void; status: string; setStatus: (value: string) => void }) {
  return <div className={styles.filters}>
    <label>Search<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <label>Status<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{["active", "draft", "suspended", "archived"].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
  </div>;
}
function Table({ titles, children }: { titles: string[]; children: ReactNode }) {
  return <div className={styles.tableWrap}><table><thead><tr>{titles.map(title => <th key={title} scope="col">{title}</th>)}</tr></thead><tbody>{children}</tbody></table></div>;
}
function Empty({ columns, children }: { columns: number; children: ReactNode }) {
  return <tr><td colSpan={columns}>{children}</td></tr>;
}
function Metric({ label, total, onClick }: { label: string; total: number; onClick: () => void }) {
  return <button type="button" className={styles.metric} onClick={onClick}><span>{label}<ArrowUpRight size={17} /></span><strong>{total.toLocaleString()}</strong></button>;
}
function Status({ value }: { value: string }) {
  return <span className={styles.status} data-status={value}>{value}</span>;
}

function CreateSchool({ submit, done, busy, initial }: { submit: Submit; done: (id: number) => void; busy: boolean; initial?: Overview["requests"][number]["request"] }) {
  return <form method="post" className={styles.formRow} onSubmit={async event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const result = await submit({ action: "school.create", profile: {
      name: data.get("name"), contactName: initial?.contactName, contactEmail: initial?.contactEmail,
    }, demo: data.has("demo"), requestId: initial?.id });
    if (result?.id) done(result.id);
  }}>
    <label>School name<input name="name" required minLength={2} maxLength={160} defaultValue={initial?.schoolName} /></label>
    {!initial && <label className={styles.check}><input type="checkbox" name="demo" />Demo school</label>}
    <button className={styles.primary} disabled={busy}>Create school</button>
  </form>;
}

function RequestItem({ row, submit, done, busy }: { row: Overview["requests"][number]; submit: Submit; done: (id: number) => void; busy: boolean }) {
  const [convert, setConvert] = useState(false);
  const { request, review, schoolId } = row;
  return <details className={styles.request}>
    <summary><strong>{request.schoolName}</strong><span>{request.contactEmail}</span><Status value={schoolId ? "converted" : review?.status ?? "new"} /></summary>
    <p>{request.contactName} · {request.studentCount === null ? "Seat count unspecified" : `${request.studentCount} students`}</p>
    {schoolId ? <button onClick={() => done(schoolId)}>Open school</button> : <>
      <form method="post" className={styles.formRow} onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void submit({ action: "request.review", requestId: request.id, ...Object.fromEntries(data) });
      }}><label>Status<select name="status" defaultValue={review?.status ?? "contacted"}><option value="contacted">Contacted</option><option value="approved">Approved</option><option value="declined">Declined</option></select></label>
        <label>Internal notes<input name="notes" maxLength={2000} defaultValue={review?.notes} /></label><button disabled={busy}>Save request</button>
      </form>
      {review?.status === "approved" && <button onClick={() => setConvert(!convert)}>{convert ? "Cancel conversion" : "Create school from request"}</button>}
      {convert && <CreateSchool busy={busy} submit={submit} done={done} initial={request} />}
    </>}
  </details>;
}

function HistoryTable({ rows, restore }: { rows: Overview["history"]; restore?: (configuration: SchoolGrantInput) => void }) {
  return <Table titles={["When", "Action", "Actor", "Details"]}>
    {rows.map(row => {
      const data = JSON.parse(row.metadata);
      return <tr key={row.id}><td>{new Date(row.createdAt).toLocaleString()}</td><td>{row.action.replaceAll(".", " · ")}</td><td>{row.owner}</td><td><details><summary>Details</summary><pre>{JSON.stringify(data, null, 2)}</pre></details>{restore && row.action === "school.update" && data.from && <button type="button" onClick={() => restore(data.from)}>Load previous access</button>}</td></tr>;
    })}
    {!rows.length && <Empty columns={4}>No recorded changes yet.</Empty>}
  </Table>;
}

function SchoolDetail({ school, overview, busy, submit, onExport }: { school: School; overview: Overview; busy: boolean; submit: Submit; onExport: () => void }) {
  const [tab, setTab] = useState<"Access" | "People" | "History">("Access");
  const [restore, setRestore] = useState<SchoolGrantInput | null>(null);
  return <>
    <div className={styles.tabs} aria-label="School sections">
      {(["Access", "People", "History"] as const).map(item => <button type="button" key={item} aria-pressed={tab === item} onClick={() => setTab(item)}>{item}</button>)}
    </div>
    {tab === "Access" && <SchoolEditor key={school.revision} school={school} overview={overview} busy={busy} submit={submit} restore={restore} onPublished={() => setRestore(null)} />}
    {tab === "People" && <SchoolPeople school={school} busy={busy} submit={submit} onExport={onExport} />}
    {tab === "History" && <section className={styles.panel}><h2>History</h2><HistoryTable rows={school.history} restore={value => { setRestore(value); setTab("Access"); }} /></section>}
  </>;
}

function SchoolEditor({ school, overview, busy, submit, restore, onPublished }: { school: School; overview: Overview; busy: boolean; submit: Submit; restore: SchoolGrantInput | null; onPublished: () => void }) {
  const [details, setDetails] = useState<Profile>(school.profile);
  const [configuration, setConfiguration] = useState(restore ?? school.configuration);
  const studentCount = school.learners.filter(row => row.status === "active").length;
  const staffCount = new Set([...school.staff.filter(row => row.status !== "suspended").map(row => row.email), ...school.pending.map(row => row.email)]).size;

  return <form method="post" onSubmit={async event => {
    event.preventDefault();
    if (await submit({ action: "school.update", schoolId: school.id, revision: school.revision, profile: details, configuration })) onPublished();
  }}>
    <section className={styles.panel}>
      <h2>Profile</h2>
      <div className={styles.formGrid}>{([
        ["name", "School name", 160], ["campus", "Campus", 120], ["contactName", "Contact name", 120],
        ["contactEmail", "Contact email", 254], ["academicYear", "Academic year", 40], ["notes", "Notes", 2000],
      ] as const).map(([key, label, maxLength]) => <label key={key}>{label}<input type={key === "contactEmail" ? "email" : "text"} required={key === "name"} minLength={key === "name" ? 2 : undefined} maxLength={maxLength}
        value={details[key]} onChange={event => setDetails({ ...details, [key]: event.target.value })} /></label>)}</div>
    </section>
    <section className={styles.panel}>
      <h2>Access</h2>
      <div className={styles.formGrid}>
        {([["studentLimit", "Student seats", studentCount], ["teacherLimit", "Staff seats", staffCount], ["sectionLimit", "Sections", school.classrooms.length]] as const).map(([key, label, used]) => <label key={key}>{label}
          <input type="number" min={0} max={1000000} placeholder="Unlimited" value={configuration[key] ?? ""} onChange={event => setConfiguration({ ...configuration, [key]: event.target.value === "" ? null : Number(event.target.value) })} />
          <small>{used} in use</small>
        </label>)}
      </div>
      <label className={styles.check}><input type="checkbox" checked={configuration.delegated} onChange={event => setConfiguration({ ...configuration, delegated: event.target.checked })} /> Let school admins manage rosters</label>
      <GrantEditor catalog={overview.catalog} value={configuration.grant} change={grant => setConfiguration({ ...configuration, grant })} />
      <div className={styles.saveRow}><button className={styles.primary} disabled={busy}>Save</button></div>
    </section>
  </form>;
}

function timeInput(epoch: number | null) {
  if (epoch === null) return "";
  const date = new Date(epoch);
  return new Date(epoch - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function GrantEditor({ catalog, value, change }: { catalog: Overview["catalog"]; value: GrantInput; change: (value: GrantInput) => void }) {
  function updateModules(moduleGrants: GrantInput["moduleGrants"], grades = value.grades) {
    const selected = new Set(Object.values(moduleGrants).flat());
    const subjects = [...new Set(catalog.modules.filter(module => selected.has(module.id)).map(module => module.strand))];
    change({ ...value, grades, subjects, moduleGrants });
  }

  function gradeToggle(grade: number, selected: boolean) {
    const moduleGrants = { ...value.moduleGrants };
    if (!selected) delete moduleGrants[grade];
    const grades = selected ? [...value.grades, grade].sort((a, b) => a - b) : value.grades.filter(item => item !== grade);
    updateModules(moduleGrants, grades);
  }
  return <>
    <div className={styles.formRow}>
      <label>Status<select value={value.status} onChange={event => change({ ...value, status: event.target.value as GrantInput["status"] })}>{["draft", "active", "suspended", "archived"].map(status => <option value={status} key={status}>{status}</option>)}</select></label>
      <label>Starts at<input type="datetime-local" value={timeInput(value.startsAt)} onChange={event => change({ ...value, startsAt: event.target.value ? new Date(event.target.value).getTime() : null })} /></label>
      <label>Ends at<input type="datetime-local" value={timeInput(value.endsAt)} onChange={event => change({ ...value, endsAt: event.target.value ? new Date(event.target.value).getTime() : null })} /></label>
    </div>
    <fieldset className={styles.choices}><legend>Grades · {value.grades.length} selected</legend>{catalog.grades.map(grade => <label className={styles.check} key={grade}><input type="checkbox" checked={value.grades.includes(grade)} onChange={event => gradeToggle(grade, event.target.checked)} /> Class {grade}</label>)}</fieldset>
    {value.grades.map(grade => {
      const eligible = catalog.modules.filter(module => module.grades.includes(grade));
      const ids = value.moduleGrants[grade] ?? [];
      const setModules = (next: string[]) => updateModules({ ...value.moduleGrants, [grade]: next });
      return <details key={grade} className={styles.moduleList}><summary><BookOpen size={16} /> Class {grade} modules <small>{ids.length} selected</small></summary>
        {eligible.length > 0 ? <>
          <div className={styles.actions}><button type="button" onClick={() => setModules(eligible.map(module => module.id))}>Select all</button><button type="button" onClick={() => setModules([])}>Clear</button></div>
          {catalog.subjects.map(subject => {
            const modules = eligible.filter(module => module.strand === subject);
            return modules.length > 0 && <fieldset key={subject} className={styles.moduleGroup}>
              <legend>{subject}</legend>
              <div className={styles.modules}>{modules.map(module => <label key={module.id} className={styles.check}>
                <input type="checkbox" checked={ids.includes(module.id)} onChange={event => setModules(event.target.checked ? [...ids, module.id] : ids.filter(id => id !== module.id))} />{module.title}
              </label>)}</div>
            </fieldset>;
          })}
        </> : <p>No modules available.</p>}
      </details>;
    })}
  </>;
}

function CustomerDetail({ customer, catalog, busy, submit }: { customer: Customer; catalog: Overview["catalog"]; busy: boolean; submit: Submit }) {
  const [name, setName] = useState(customer.name);
  const [grant, setGrant] = useState(customer.grant);
  return <>
    <section className={styles.panel}>
      <div className={styles.panelTitle}><h2>Access</h2>
        <button type="button" disabled={busy || ["suspended", "archived"].includes(customer.grant.status)} onClick={() => void submit({ action: "customer.activate", customerId: customer.id })}>{customer.activated ? "Reset password" : "Create activation link"}</button>
      </div>
      <form method="post" onSubmit={event => {
        event.preventDefault();
        void submit({ action: "customer.update", customerId: customer.id, revision: customer.revision, name, grant });
      }}>
        <label>Name<input required minLength={2} maxLength={160} value={name} onChange={event => setName(event.target.value)} /></label>
        <GrantEditor catalog={catalog} value={grant} change={setGrant} />
        <div className={styles.saveRow}><button className={styles.primary} disabled={busy}>Save</button></div>
      </form>
    </section>
    {customer.history.length > 0 && <section className={styles.panel}><h2>History</h2><HistoryTable rows={customer.history} /></section>}
  </>;
}

function SchoolPeople({ school, busy, submit, onExport }: { school: School; busy: boolean; submit: Submit; onExport: () => void }) {
  const [query, setQuery] = useState("");
  const [manualPassword, setManualPassword] = useState(false);
  const selected = school.learners.filter(person => match(query, person.name, person.rollNo, school.classrooms.find(room => room.id === person.classId)?.name ?? ""));
  const action = (name: string, input: Record<string, unknown> = {}) => submit({ action: name, schoolId: school.id, ...input });
  return <>
    <section className={styles.panel}>
      <h2>Classroom sections</h2>
      <form method="post" className={styles.formRow} onSubmit={async event => {
        event.preventDefault(); const form = event.currentTarget;
        const values = Object.fromEntries(new FormData(form));
        if (await action("class.create", { classroom: values })) form.reset();
      }}>
        <label>Grade<select required name="grade" defaultValue=""><option value="" disabled>Choose grade</option>{school.configuration.grant.grades.map(grade => <option key={grade} value={grade}>Class {grade}</option>)}</select></label>
        <label>Section<input name="section" placeholder="A" maxLength={4} /></label>
        <button className={styles.primary} disabled={busy}>Add section</button>
      </form>
      <Table titles={["Section", "Grade", "Active learners", "Actions"]}>
        {school.classrooms.map(room => <tr key={room.id}>
          <td>{room.name}</td><td>{room.grade}</td>
          <td>{school.learners.filter(student => student.classId === room.id && student.status === "active").length}</td>
          <td><button type="button" aria-label={`Delete section ${room.name}`} disabled={busy || school.configuration.grant.status === "archived"} onClick={() => {
            if (window.confirm(`Permanently delete section ${room.name}?`)) void action("class.delete", { classId: room.id });
          }}>Delete</button></td>
        </tr>)}
        {!school.classrooms.length && <Empty columns={4}>No sections yet.</Empty>}
      </Table>
    </section>
    <section className={styles.panel}>
      <h2>Teachers and school admins</h2>
      <form method="post" className={styles.formRow} onSubmit={async event => {
        event.preventDefault(); const form = event.currentTarget;
        const kind = manualPassword ? "teacher.demo.create" : "teacher.invite";
        if (await action(kind, Object.fromEntries(new FormData(form)))) {
          form.reset();
          setManualPassword(false);
        }
      }}>
        <label>Name<input name="name" required minLength={2} maxLength={120} /></label>
        <label>Email<input type="email" name="email" required /></label>
        <label>Role<select name="role"><option value="teacher">Teacher</option><option value="school_admin">School admin</option></select></label>
        {school.demo && <label className={styles.check}><input type="checkbox" checked={manualPassword} onChange={event => setManualPassword(event.target.checked)} />Set demo password</label>}
        {manualPassword && <label>Password<input type="password" name="password" required minLength={15} maxLength={128} autoComplete="new-password" /><small>At least 15 characters</small></label>}
        <button className={styles.primary} disabled={busy}>Add staff</button>
      </form>
      {school.pending.length > 0 && <><h3>Pending invitations</h3><Table titles={["Email", "Role", "Expires", "Actions"]}>{school.pending.map(invite => <tr key={invite.id}><td>{invite.email}</td><td>{invite.role.replace("_", " ")}</td><td>{showDate(invite.expiresAt)}</td><td><div className={styles.actions}><button disabled={busy} onClick={() => void action("teacher.revokeInvite", { inviteId: invite.id })}>Revoke</button></div></td></tr>)}</Table></>}
      <Table titles={["Name", "Role", "Status", "Sections", "Actions"]}>{school.staff.map(person => <tr key={person.id}>
        <td>{person.name}<small>{person.email}</small></td><td>{person.role.replace("_", " ")}</td><td><Status value={person.status} />{person.delivery && <small>Email: {person.delivery}</small>}</td><td>
        {person.role === "school_admin" ? "All school sections" : <details><summary>{person.classIds.length} assigned</summary><form method="post" key={person.classIds.join(",")} onSubmit={event => {
          event.preventDefault(); void action("teacher.classes", { teacherId: person.id, classIds: new FormData(event.currentTarget).getAll("sections").map(Number) });
        }}>{school.classrooms.map(room => <label className={styles.check} key={room.id}><input type="checkbox" name="sections" value={room.id} defaultChecked={person.classIds.includes(room.id)} />{room.name}</label>)}<button disabled={busy}>Save sections</button></form></details>}</td>
        <td><div className={styles.actions}>
          {person.status !== "suspended" && <button disabled={busy} onClick={() => {
            if (person.passwordSetupRequired || window.confirm(`Sign ${person.name} out and email a password link?`)) void action("teacher.reset", { teacherId: person.id });
          }}>{person.passwordSetupRequired ? "Resend email" : "Reset password"}</button>}
          <button disabled={busy} onClick={() => void action("teacher.status", { teacherId: person.id,
            status: person.status === "active" || (person.status === "pending" && person.passwordSetupRequired) ? "suspended" : "active",
          })}>{person.status === "suspended" ? "Reactivate" : person.status === "pending" && !person.passwordSetupRequired ? "Approve" : "Suspend"}</button>
        </div></td>
      </tr>)}{!school.staff.length && <Empty columns={5}>No staff accounts yet.</Empty>}</Table>
    </section>
    <section className={styles.panel}>
      <div className={styles.panelTitle}><h2>Students</h2><button onClick={onExport}>Export roster</button></div>
      <RosterImport school={school} busy={busy} submit={submit} />
      <label>Search students<input type="search" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <Table titles={["Student", "Roll number", "Section", "Status", "Actions"]}>{selected.map(person => <tr key={person.id}>
        <td>{person.name}<small>ID {person.id}</small></td><td>{person.rollNo}</td>
        <td><form method="post" className={styles.actions} onSubmit={event => {
          event.preventDefault(); const classId = Number(new FormData(event.currentTarget).get("classId"));
          if (classId && classId !== person.classId) void action("student.move", { studentId: person.id, classId });
        }} key={person.classId}><select name="classId" aria-label={`Section for ${person.name}`} defaultValue={person.classId ?? ""}><option value="" disabled>Choose section</option>{school.classrooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}</select><button disabled={busy}>Move</button></form></td>
        <td><Status value={person.status} />{person.delivery && <small>Email: {person.delivery}</small>}</td>
        <td><div className={styles.actions}>
          {person.status === "active" && <PasswordEmailButton name={person.name} pending={person.passwordSetupRequired}
            hasEmail={person.hasContactEmail} busy={busy} send={email => action("student.reset", { studentId: person.id, email })} />}
          <button disabled={busy} onClick={() => void action("student.status", { studentId: person.id, status: person.status === "active" ? "suspended" : "active" })}>{person.status === "active" ? "Suspend" : "Reactivate"}</button>
        </div></td>
      </tr>)}{!selected.length && <Empty columns={5}>No matching students.</Empty>}</Table>
    </section>
  </>;
}

function PasswordEmailButton({ name, pending, hasEmail, busy, send }: {
  name: string; pending: boolean; hasEmail: boolean; busy: boolean; send: (email?: string) => Promise<Result | null>;
}) {
  if (hasEmail) return <button type="button" disabled={busy} onClick={() => {
    if (pending || window.confirm(`Sign ${name} out and email a password link?`)) void send();
  }}>{pending ? "Resend email" : "Reset password"}</button>;
  return <details><summary>Add email</summary><form method="post" className={styles.actions} onSubmit={event => {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email"));
    if (window.confirm(`Send a password link for ${name} to this address?`)) void send(email);
  }}><label>Student or guardian email<input type="email" name="email" autoComplete="off" required /></label>
    <button disabled={busy}>Send email</button></form></details>;
}

type RosterRow = { name: string; rollNo: string; email: string };
function readCsv(source: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (char === '"') {
      if (quoted && source[index + 1] === '"') { cell += '"'; index++; }
      else if (quoted || cell.length === 0) quoted = !quoted;
      else throw new Error("A CSV field contains an unexpected quote.");
    } else if (!quoted && (char === "," || char === "\n" || char === "\r")) {
      row.push(cell); cell = "";
      if (char !== ",") {
        if (char === "\r" && source[index + 1] === "\n") index++;
        rows.push(row); row = [];
      }
    } else cell += char;
  }
  if (quoted) throw new Error("A quoted CSV field is incomplete.");
  row.push(cell); rows.push(row);
  return rows.filter(record => record.some(value => value.trim()));
}

function RosterImport({ school, busy, submit }: { school: School; busy: boolean; submit: Submit }) {
  const [selectedClassId, setClassId] = useState(0);
  const classId = school.classrooms.some(room => room.id === selectedClassId) ? selectedClassId : 0;
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<{ ready: RosterRow[]; skipped: number; invalid: number } | null>(null);
  const active = school.learners.filter(row => row.status === "active").length;
  const seats = school.configuration.studentLimit === null ? null : Math.max(0, school.configuration.studentLimit - active);
  function classify(rows: RosterRow[]) {
    const seen = new Set(school.learners.filter(row => row.classId === classId).map(row => row.rollNo));
    const result: NonNullable<typeof preview> = { ready: [], skipped: 0, invalid: 0 };
    for (const row of rows) {
      const name = row.name.trim(), rollNo = row.rollNo.trim(), email = row.email.trim();
      if (!name || name.length > 120 || !rollNo || rollNo.length > 20 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) result.invalid++;
      else if (seen.has(rollNo)) result.skipped++;
      else { seen.add(rollNo); result.ready.push({ name, rollNo, email }); }
    }
    setPreview(result);
  }
  return <div className={styles.import}>
    <label>Section for new students<select value={classId} onChange={event => { setClassId(Number(event.target.value)); setPreview(null); setError(""); }}>
      <option value={0}>Choose section</option>{school.classrooms.map(room => <option key={room.id} value={room.id}>{room.name}</option>)}
    </select></label>
    <form method="post" className={styles.formRow} onSubmit={event => {
      event.preventDefault(); const values = new FormData(event.currentTarget); setError("");
      classify([{ name: String(values.get("name")), rollNo: String(values.get("rollNo")), email: String(values.get("email")) }]);
    }}><label>Student name<input name="name" required maxLength={120} /></label><label>Roll number<input name="rollNo" required maxLength={20} /></label><label>Student or guardian email<input type="email" name="email" required /></label><button disabled={!classId || busy}>Preview student</button></form>
    <label>CSV with name, roll number, and email<input type="file" accept=".csv,text/csv" disabled={!classId || busy} onChange={async event => {
      const file = event.target.files?.[0]; if (!file) return;
      event.target.value = ""; setError(""); setPreview(null);
      try {
        if (file.size > 256_000) throw new Error("Use a CSV under 256 KB.");
        const [header, ...rows] = readCsv((await file.text()).replace(/^\uFEFF/, ""));
        if (!header) throw new Error("The CSV is empty.");
        const columns = header.map(cell => cell.toLowerCase().replace(/[\s_-]/g, ""));
        const name = columns.findIndex(cell => ["name", "studentname"].includes(cell));
        const roll = columns.findIndex(cell => ["rollno", "rollnumber", "roll"].includes(cell));
        const email = columns.findIndex(cell => ["email", "studentemail", "guardianemail"].includes(cell));
        if (name < 0 || roll < 0 || email < 0) throw new Error("Include name, roll number, and email columns.");
        if (rows.length > 200) throw new Error("Use at most 200 rows per upload.");
        classify(rows.map(row => ({ name: row[name] ?? "", rollNo: row[roll] ?? "", email: row[email] ?? "" })));
      } catch (error) { setError(error instanceof Error ? error.message : "The CSV could not be read."); }
    }} /></label>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {classId > 0 && preview && <div className={styles.preview}><p>{preview.ready.length} ready · {preview.skipped} duplicates · {preview.invalid} invalid{seats !== null ? ` · ${seats} seats available` : ""}</p>
      {preview.ready.length > 0 && <details><summary>Preview roster rows</summary><Table titles={["Name", "Roll number", "Email"]}>{preview.ready.map(row => <tr key={row.rollNo}><td>{row.name}</td><td>{row.rollNo}</td><td>{row.email}</td></tr>)}</Table></details>}
      <button type="button" className={styles.primary} disabled={busy || !preview.ready.length || (seats !== null && preview.ready.length > seats)} onClick={async () => {
        if (await submit({ action: "students.import", schoolId: school.id, classId, students: preview.ready })) setPreview(null);
      }}>Create student accounts</button>
    </div>}
  </div>;
}
