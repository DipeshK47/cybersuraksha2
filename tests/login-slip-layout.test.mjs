import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

test("school roster screens collect an email and do not print passwords", () => {
  const school = read("app/teach/page.tsx");
  const owner = read("app/owner/OwnerDashboard.tsx");
  assert.match(school, /roll number, email, name/);
  assert.match(owner, /Student or guardian email/);
  for (const page of [school, owner]) {
    assert.doesNotMatch(page, /accessCode|Print slips|Download login slips/);
  }
});

test("activation requires an explicit password submission with confirmation", () => {
  const page = read("app/activate-account/SchoolPasswordForm.tsx");
  assert.match(page, /window\.location\.hash/);
  assert.match(page, /window\.history\.replaceState/);
  assert.match(page, /<form method="post" onSubmit=\{save\}>/);
  assert.match(page, /values\.get\("password"\) !== values\.get\("confirmation"\)/);
});
