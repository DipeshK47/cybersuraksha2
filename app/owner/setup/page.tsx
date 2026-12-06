import type { Metadata } from "next";
import { BrandLogo } from "../../components/BrandLogo";
import { OwnerSetup } from "./OwnerSetup";
import styles from "../owner.module.css";

export const metadata: Metadata = {
  title: "Owner setup",
  robots: { index: false, follow: false },
  icons: { icon: "/brand/eevsec-symbol-navy.svg" },
};

export default function OwnerSetupPage() {
  return <main className={styles.signIn} translate="no" data-no-translate>
    <div className={styles.signInFrame}>
      <div className={styles.signInBrand}><BrandLogo /></div>
      <OwnerSetup />
    </div>
  </main>;
}
