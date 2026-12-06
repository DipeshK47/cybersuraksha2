import { z } from "zod";
import { enforceRateLimit } from "../../../lib/rate-limit";
import { activateSchoolAccount, schoolActivationToken } from "../../../lib/school-account-activation";
import { parseJson, rejectCrossSiteJson, schoolAccountPasswordSchema } from "../../../lib/validation";

const activationForm = z.object({
  token: z.string().regex(schoolActivationToken),
  password: schoolAccountPasswordSchema,
}).strict();

export async function POST(request: Request) {
  const url = new URL(request.url);
  if (url.protocol !== "https:" && !(process.env.NODE_ENV === "development" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) {
    return Response.json({ error: "Password setup requires HTTPS." }, { status: 403 });
  }
  const crossSite = rejectCrossSiteJson(request);
  if (crossSite) return crossSite;
  const limited = enforceRateLimit(request, "auth:activate-school-account", 12, 60_000);
  if (limited) return limited;
  const parsed = await parseJson(request, activationForm);
  if (parsed.error) return parsed.error;
  const result = await activateSchoolAccount(parsed.data.token, parsed.data.password);
  if (!result) return Response.json({ error: "This password link can no longer be used. Ask your school for a new one." }, { status: 400 });
  return Response.json({ signIn: result === "teacher" ? "/teacher-login" : "/student-login" });
}
