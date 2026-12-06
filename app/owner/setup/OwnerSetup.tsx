"use client";

import Image from "next/image";
import Link from "next/link";
import qrcode from "qrcode-generator";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { postJson } from "../../lib/read-json";
import styles from "../owner.module.css";

type Enrollment = { email: string; secret: string; qr: string };

export function OwnerSetup() {
  const token = useRef("");
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    token.current ||= new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    if (window.location.hash) window.history.replaceState(window.history.state, "", window.location.pathname);
    let ignore = false;
    if (!token.current) {
      queueMicrotask(() => { if (!ignore) setError("Open the setup link from the primary owner."); });
    } else {
      void postJson<{ email?: string; secret?: string; error?: string }>("/api/owner/auth", {
        action: "setup-start", token: token.current,
      }).then(({ ok, payload }) => {
        if (ignore) return;
        if (!ok || !payload.email || !payload.secret) {
          setError(payload.error ?? "This setup link could not be opened.");
          return;
        }
        const issuer = "CyberShiksha";
        const label = encodeURIComponent(`${issuer}:${payload.email}`);
        const code = qrcode(0, "M");
        code.addData(`otpauth://totp/${label}?secret=${payload.secret}&issuer=${issuer}`);
        code.make();
        setEnrollment({ email: payload.email, secret: payload.secret, qr: code.createDataURL(4, 16) });
      });
    }
    return () => { ignore = true; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const password = fields.get("password");
    if (password !== fields.get("confirmPassword")) {
      setError("The passwords do not match.");
      return;
    }
    setBusy(true);
    setError("");
    const { ok, payload } = await postJson<{ error?: string }>("/api/owner/auth", {
      action: "setup-finish", token: token.current, password, code: fields.get("code"),
    });
    if (ok) {
      window.location.replace("/owner");
      return;
    }
    setBusy(false);
    setError(payload.error ?? "Owner setup could not be completed.");
  }

  return <form method="post" className={styles.signInCard} onSubmit={submit}>
    <h1>Set up owner access</h1>
    {enrollment ? <>
      <label>Email<input value={enrollment.email} readOnly autoComplete="username" /></label>
      <label>Password<input name="password" type="password" autoComplete="new-password" minLength={16} maxLength={128} required />
        <small>At least 16 characters</small>
      </label>
      <label>Confirm password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={16} maxLength={128} required /></label>
      <p>Scan the QR code in Duo Mobile or another authenticator app.</p>
      <Image className={styles.setupQr} src={enrollment.qr} width={224} height={224} alt="Authenticator setup QR code" unoptimized />
      <details><summary>Enter the setup key manually</summary><label>Time-based setup key<input readOnly value={enrollment.secret} /></label></details>
      <label>Authenticator code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></label>
    </> : !error && <p role="status">Opening setup link…</p>}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {enrollment ? <button className={styles.primary} disabled={busy}>Activate owner account</button> : <Link href="/owner/sign-in">Owner sign in</Link>}
  </form>;
}
