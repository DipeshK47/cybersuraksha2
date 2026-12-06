import { z } from "zod";
import { enrollOwner, finishOwnerSignIn, ownerRequestAllowed, signOutOwner, startOwnerSignIn } from "../../../lib/owner-auth";
import { parseJson, rejectCrossSiteJson } from "../../../lib/validation";

const setupToken = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const code = z.string().regex(/^\d{6}$/);
const form = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sign-in"), email: z.email().max(254).transform(value => value.toLowerCase()), password: z.string().min(1).max(128) }),
  z.object({ action: z.literal("verify"), code }),
  z.object({ action: z.literal("setup-start"), token: setupToken }),
  z.object({ action: z.literal("setup-finish"), token: setupToken, password: z.string().min(16).max(128), code }),
  z.object({ action: z.literal("sign-out") }),
]);

export async function POST(request: Request) {
  const crossSite = rejectCrossSiteJson(request);
  if (crossSite) return crossSite;
  if (!ownerRequestAllowed(request)) return Response.json({ error: "Owner sign-in requires HTTPS." }, { status: 403 });
  const parsed = await parseJson(request, form);
  if (parsed.error) return parsed.error;
  if (parsed.data.action === "sign-in") return startOwnerSignIn(request, parsed.data.email, parsed.data.password);
  if (parsed.data.action === "verify") return finishOwnerSignIn(request, parsed.data.code);
  if (parsed.data.action === "setup-start") return enrollOwner(request, parsed.data.token);
  if (parsed.data.action === "setup-finish") return enrollOwner(request, parsed.data.token, parsed.data);
  return signOutOwner(request);
}
