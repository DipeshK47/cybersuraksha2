import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ownerIdentity } from "../lib/owner-auth";
import { OwnerDashboard } from "./OwnerDashboard";

export const metadata: Metadata = { title: "Owner Dashboard", robots: { index: false, follow: false }, icons: { icon: "/brand/eevsec-symbol-navy.svg" } };

export default async function OwnerPage() {
  if (!await ownerIdentity(await headers())) redirect("/owner/sign-in");
  return <OwnerDashboard />;
}
