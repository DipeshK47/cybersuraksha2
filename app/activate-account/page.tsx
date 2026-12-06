import type { Metadata } from "next";
import { SchoolPasswordForm } from "./SchoolPasswordForm";

export const metadata: Metadata = { title: "Set your password", robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function ActivateAccountPage() {
  return <SchoolPasswordForm />;
}
