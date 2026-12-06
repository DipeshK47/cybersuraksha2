import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { z } from 'zod';
import { SAMPLE_SCHOOL, SAMPLE_STUDENTS, SAMPLE_TEACHERS } from '../app/lib/sample-school.ts';
import { verifyPassword } from '../app/lib/password.ts';

const academy = await readFile(new URL('../db/academy.ts', import.meta.url), 'utf8');

test('the Sample school has the six demo accounts with the agreed teacher/student pairing', () => {
  assert.deepEqual(SAMPLE_SCHOOL, { name: 'Sample', slug: 'sample' });
  const classesOf = Object.fromEntries(SAMPLE_TEACHERS.map((t) => [t.name, t.classNames]));
  const classOf = Object.fromEntries(SAMPLE_STUDENTS.map((s) => [s.name, s.className]));
  assert.deepEqual(classesOf, { Udyan: ['8A'], Nilesh: ['6A'], 'Akash Kavi': ['9A'] });
  assert.deepEqual(classOf, { Anshi: '8A', Maahi: '6A', Vrushti: '9A' });
});

test('every precomputed hash matches its documented password and no other', async () => {
  for (const account of [...SAMPLE_TEACHERS, ...SAMPLE_STUDENTS]) {
    assert.match(account.passwordHash, /^pbkdf2\$10000\$/, account.name);
    assert.equal(await verifyPassword(account.password, account.passwordHash), true, account.name);
    for (const other of [...SAMPLE_TEACHERS, ...SAMPLE_STUDENTS].filter((a) => a !== account))
      assert.equal(await verifyPassword(other.password, account.passwordHash), false, `${account.name} vs ${other.name}`);
  }
});

test('teacher emails pass the login validator', () => {
  for (const { email } of SAMPLE_TEACHERS) assert.equal(z.string().email().safeParse(email).success, true, email);
});

test('the Sample school is opt-in in production and seeds plain teachers only', () => {
  assert.match(academy, /process\.env\.CYBERSURAKSHA_SAMPLE_SCHOOL === "1" \|\| demoSeedAllowed\(\)/);
  assert.match(academy, /await seedMainAccounts\(\);[\s\S]*?if \(sampleSchoolEnabled\(\)\) await seedSampleSchool\(\);/, "seeded after the main accounts");
  assert.match(academy, /role: "teacher",\s+status: "active"/);
});

test('the switch is documented for operators', async () => {
  const doc = await readFile(new URL('../DEPLOYMENT.md', import.meta.url), 'utf8');
  assert.ok(doc.includes('CYBERSURAKSHA_SAMPLE_SCHOOL'));
});
