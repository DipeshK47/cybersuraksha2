"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { readJson } from "../lib/read-json";
import styles from "../owner/owner.module.css";

export function CustomerSignIn() {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const readActivation = window.setTimeout(() => {
      const found = new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (found) {
        setToken(found);
        window.history.replaceState(null, "", window.location.pathname);
      }
    }, 0);
    return () => window.clearTimeout(readActivation);
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/customer", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: token ? "activate" : "login", token, ...Object.fromEntries(values) }),
      });
      const result = await readJson<{ error?: string }>(response);
      if (!response.ok || result.error) throw new Error(result.error ?? "Sign-in failed.");
      if (token) {
        setToken("");
        setNotice("Password set. Sign in with your email to continue.");
      } else router.push("/dashboard");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Try again.");
    } finally { setBusy(false); }
  }

  return (
    <form method="post" key={token ? "activate" : "login"} className={styles.signInCard} onSubmit={submit}>
      <p className={styles.brand}>CyberShiksha</p>
      <h1>{token ? "Set your password" : "Individual learner sign-in"}</h1>
      {!token && <label>Email<input name="email" type="email" autoComplete="email" required /></label>}
      <label>Password<input name="password" type="password" autoComplete={token ? "new-password" : "current-password"} minLength={token ? 12 : 1} maxLength={128} required /></label>
      {token && <p>Use at least 12 characters.</p>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <button className={styles.primary} disabled={busy}>{token ? "Set password" : "Sign in"}</button>
      <Link href="/student-login">School student sign-in</Link>
    </form>
  );
}
