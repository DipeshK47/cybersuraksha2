import { z } from "zod";
import { finishOwnerSignIn, ownerRequestAllowed, signOutOwner, startOwnerSignIn } from "../../../lib/owner-auth";
import { parseJson, rejectCrossSiteJson } from "../../../lib/validation";

const form = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sign-in"), email: z.email().max(254).transform(value => value.toLowerCase()), password: z.string().min(1).max(128) }),
  z.object({ action: z.literal("verify"), code: z.string().regex(/^\d{6}$/) }),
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
  return signOutOwner(request);
}
