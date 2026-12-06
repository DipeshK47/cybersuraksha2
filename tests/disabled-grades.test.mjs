import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSource } from './class-9-helpers.mjs';

const policy = await loadSource(`export {availableSchoolGrades,defaultSchoolGrades,permitsModule} from './app/lib/content-policy';`);

test('Classes 3–5 are available for explicit grants and excluded from default access', () => {
  assert.deepEqual(policy.availableSchoolGrades, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.deepEqual(policy.defaultSchoolGrades, [6, 7, 8, 9, 10, 11, 12]);
  const lesson = { id: 'primary-cyber', grades: [3, 4, 5], strand: 'Cybersecurity' };
  const access = { schoolName: 'School', grades: policy.defaultSchoolGrades, subjects: ['Cybersecurity'] };
  assert.equal(policy.permitsModule(access, lesson), false);
  assert.equal(policy.permitsModule({ ...access, grades: [3], moduleGrants: { 3: [lesson.id] } }, lesson, 3), true);
});
