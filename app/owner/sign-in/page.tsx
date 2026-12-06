import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { BrandLogo } from "../../components/BrandLogo";
import { ownerIdentity } from "../../lib/owner-auth";
import { OwnerSignIn } from "./OwnerSignIn";
import styles from "../owner.module.css";

export const metadata: Metadata = { title: "Owner sign in", robots: { index: false, follow: false }, icons: { icon: "/brand/eevsec-symbol-navy.svg" } };

export default async function OwnerSignInPage() {
  if (await ownerIdentity(await headers())) redirect("/owner");
  return <main className={styles.signIn} translate="no" data-no-translate>
    <div className={styles.signInFrame}>
      <div className={styles.signInBrand}><BrandLogo /></div>
      <OwnerSignIn />
    </div>
  </main>;
}
