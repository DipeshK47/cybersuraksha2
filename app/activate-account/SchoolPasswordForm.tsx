"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { AuthCard } from "../components/AuthCard";
import { postJson } from "../lib/read-json";

export function SchoolPasswordForm() {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [signIn, setSignIn] = useState("");

  useEffect(() => {
    const readLink = window.setTimeout(() => {
      const secret = new URLSearchParams(window.location.hash.slice(1)).get("token");
      setToken(secret ?? "");
      if (secret) window.history.replaceState(null, "", window.location.pathname);
    }, 0);
    return () => window.clearTimeout(readLink);
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const values = new FormData(event.currentTarget);
    if (values.get("password") !== values.get("confirmation")) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    const { ok, payload } = await postJson<{ signIn?: string; error?: string }>("/api/auth/activate-account", {
      token, password: values.get("password"),
    });
    setBusy(false);
    if (!ok || !payload.signIn) setError(payload.error ?? "The password could not be saved.");
    else {
      setToken("");
      setSignIn(payload.signIn);
    }
  }

  if (signIn) return <AuthCard title="Password set"><Link className="authSubmit" href={signIn}>Sign in</Link></AuthCard>;

  return <AuthCard title="Set your password">
    {token ? <form method="post" onSubmit={save}>
      <label htmlFor="activation-password">New password</label>
      <input id="activation-password" name="password" type="password" autoComplete="new-password" minLength={15} maxLength={128} aria-describedby="activation-password-help" required />
      <p id="activation-password-help">Use at least 15 characters.</p>
      <label htmlFor="activation-confirmation">Confirm password</label>
      <input id="activation-confirmation" name="confirmation" type="password" autoComplete="new-password" minLength={15} maxLength={128} required />
      {error && <p className="authStatus authStatusError" role="alert">{error}</p>}
      <button type="submit" className="authSubmit" disabled={busy}>Save password</button>
    </form> : <p>{token === null ? "Opening link…" : "Open the password link from your CyberShiksha email."}</p>}
  </AuthCard>;
}
