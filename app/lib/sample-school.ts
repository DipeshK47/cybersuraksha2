/**
 * The "Sample" school demo accounts (CYBERSURAKSHA_SAMPLE_SCHOOL=1, and always in development).
 *
 * Three teachers and three students who can all really sign in:
 *   - Udyan teaches Anshi (Class 8A)
 *   - Nilesh teaches Maahi (Class 6A)
 *   - Akash Kavi teaches Vrushti (Class 9A)
 *
 * The passwords are PUBLIC demo credentials. Their PBKDF2 hashes are precomputed in
 * sample-school.json so seeding on a Workers Free plan request costs no hashing CPU.
 * Never put real children's data in this school.
 */
import hashes from "./sample-school.json" with { type: "json" };

export const SAMPLE_SCHOOL = { name: "Sample", slug: "sample" };

export const SAMPLE_TEACHERS = [
  { name: "Udyan", email: "udyan@sample.example", password: "Udyan@123", passwordHash: hashes.udyan, classNames: ["8A"] },
  { name: "Nilesh", email: "nilesh@sample.example", password: "Nilesh@123", passwordHash: hashes.nilesh, classNames: ["6A"] },
  { name: "Akash Kavi", email: "akash@sample.example", password: "Akash@123", passwordHash: hashes.akash, classNames: ["9A"] },
] as const;

export const SAMPLE_STUDENTS = [
  { name: "Anshi", className: "8A", rollNo: "1", password: "Anshi@123", passwordHash: hashes.anshi },
  { name: "Maahi", className: "6A", rollNo: "1", password: "Maahi@123", passwordHash: hashes.maahi },
  { name: "Vrushti", className: "9A", rollNo: "1", password: "Vrushti@123", passwordHash: hashes.vrushti },
] as const;
