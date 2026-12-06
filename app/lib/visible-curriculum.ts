import { getPlayableModule, playableModules } from "../data/module-registry";
import { permitsModule, permitsSubject, type ContentAccess } from "./content-policy";

export function visibleModule(access: ContentAccess, grade: number, module: { title: string; strand: string }) {
  if (!access.subjects.includes(module.strand)) return false;
  if (!access.moduleGrants) return true;
  const playable = getPlayableModule(grade, module.title);
  return Boolean(playable && permitsModule(access, playable, grade));
}

export function visibleSubject(access: ContentAccess, grade: number, subject: { name: string; strand?: string }) {
  return permitsSubject(access, subject) && (!access.moduleGrants || playableModules.some(module =>
    module.strand === (subject.strand ?? subject.name) && permitsModule(access, module, grade),
  ));
}
