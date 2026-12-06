import type { Metadata } from "next";
import { CustomerSignIn } from "./CustomerSignIn";
import styles from "../owner/owner.module.css";

export const metadata: Metadata = { title: "Individual learner sign-in · CyberShiksha" };

export default function CustomerLogin() {
  return <main className={styles.signIn}><CustomerSignIn /></main>;
}
