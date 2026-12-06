"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { postJson } from "../../lib/read-json";
import styles from "../owner.module.css";

export function OwnerSignIn() {
  const router = useRouter();
  const [verify, setVerify] = useState(false);
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError("");
    const { ok, payload } = await postJson<{ error?: string }>("/api/owner/auth", { ...fields, action: verify ? "verify" : "sign-in" });
    setBusy(false);
    if (!ok || payload.error) { setError(payload.error ?? "Sign-in failed."); return; }
    if (verify) {
      router.replace("/owner");
      router.refresh();
    } else setVerify(true);
  }

  return <form method="post" key={verify ? "verification" : "credentials"} className={styles.signInCard} onSubmit={submit}>
    <h1>{verify ? "Verification" : "Owner sign in"}</h1>
    {verify ? <>
      <label>Authenticator code<input name="code" aria-describedby="owner-code-help" inputMode="numeric"
        autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required autoFocus /></label>
      <p id="owner-code-help">Enter the six-digit code from your authenticator app.</p>
    </> : <>
      <label>Email<input name="email" type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)} required /></label>
      <label>Password<input name="password" type="password" autoComplete="current-password" maxLength={128} required /></label>
    </>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <button className={styles.primary} disabled={busy}>{verify ? "Verify" : "Sign in"}</button>
    {verify && <button type="button" className={styles.signInBack} disabled={busy} onClick={() => { setError(""); setVerify(false); }}>Back to sign in</button>}
  </form>;
}
