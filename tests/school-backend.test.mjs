import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../app/lib/password.ts';
import { SAMPLE_STUDENTS, SAMPLE_TEACHERS } from '../app/lib/sample-school.ts';
import { authenticatorCode, generateAuthenticatorSecret, hashOwnerPassword } from '../app/lib/owner-crypto.ts';

// Exercise real handlers, migrations and D1 transactions in an isolated Worker.
// No fixture endpoint ships with the app, and no persistent database is opened.
const root = fileURLToPath(new URL('../', import.meta.url));
const activationBindings = {
  CYBERSHIKSHA_ACTIVATION_ORIGIN: 'https://school.test',
  CYBERSHIKSHA_ACTIVATION_FROM: 'accounts@example.test',
  CYBERSHIKSHA_ACTIVATION_SECRET: '12'.repeat(32),
};

const routes = [
  ['/api/auth/teacher', 'auth/teacher'], ['/api/auth/student', 'auth/student'],
  ['/api/auth/accept-invite', 'auth/accept-invite'], ['/api/auth/customer', 'auth/customer'],
  ['/api/auth/activate-account', 'auth/activate-account'], ['/api/admin/invites', 'admin/invites'],
  ['/api/owner', 'owner'], ['/api/owner/auth', 'owner/auth'],
  ['/api/register-school', 'register-school'],
  ['/api/admin/school', 'admin/school'], ['/api/admin/classes', 'admin/classes'],
  ['/api/students', 'students'], ['/api/schools', 'schools'], ['/api/chat', 'chat'],
  ['/api/lms/assignments', 'lms/assignments'], ['/api/lms/inbox', 'lms/inbox'],
  ['/api/lms/marks', 'lms/marks'], ['/api/lms/progress', 'lms/progress'],
  ['/api/activity', 'activity'], ['/api/module-runs', 'module-runs'],
  ['/api/academy', 'academy'], ['/api/analytics', 'analytics']
];
const dynamic = [
  ['^/api/admin/teachers/(\\d+)/reset$', 'admin/teachers/[id]/reset', ['id']],
  ['^/api/lms/assignments/(\\d+)$', 'lms/assignments/[id]', ['id']],
  ['^/api/lms/inbox/(\\d+)$', 'lms/inbox/[id]', ['id']],
  ['^/api/lms/students/(\\d+)$', 'lms/students/[id]', ['id']],
  ['^/api/lms/assignments/(\\d+)/submissions/(\\d+)$', 'lms/assignments/[id]/submissions/[studentId]', ['id', 'studentId']],
  ['^/api/students/(\\d+)/reset$', 'students/[id]/reset', ['id']],
];
const imports = [...routes, ...dynamic].map(([,path], i) => `import * as route${i} from './app/api/${path}/route.ts';`).join('\n');
const entry = `${imports}
import { deliverSchoolAccountEmails } from './app/lib/school-account-activation.ts';
export default { async fetch(request) {
 const path = new URL(request.url).pathname;
 if (path === '/__test/account-mail') {
   const sent = [];
   await deliverSchoolAccountEmails(async message => {
     const fail = new URL(request.url).searchParams.get('fail');
     if (fail === 'plan') throw Object.assign(new Error('Simulated plan restriction'), { code: 'E_RECIPIENT_PLAN_RESTRICTED' });
     if (fail) throw Error('Simulated unavailable mail service');
     sent.push(message);
   });
   return Response.json(sent);
 }
 const exact = [${routes.map(([path],i) => `[${JSON.stringify(path)}, route${i}]`).join(',')}].find(([key]) => key === path);
 let handler = exact?.[1]; let params = {};
 ${dynamic.map(([pattern,,keys],i) => `{ const match = path.match(new RegExp(${JSON.stringify(pattern)})); if (match) { handler = route${routes.length+i}; params = ${JSON.stringify(keys)}.reduce((p,k,n) => ({...p,[k]:match[n+1]}),{}); } }`).join('\n')}
 return handler?.[request.method] ? handler[request.method](request, { params: Promise.resolve(params) }) : new Response('Not found', {status:404});
}};`;
const bundle = await build({ stdin: { contents: entry, resolveDir: root }, bundle: true, write: false, format: 'esm', platform: 'neutral', conditions: ['workerd', 'worker'], external: ['cloudflare:workers', 'node:*'], define: { 'process.env.NODE_ENV': '"development"' }, plugins: [{ name: 'sql', setup(builder) { builder.onResolve({filter:/\.sql\?raw$/}, args => ({path:fileURLToPath(new URL(args.path.replace('?raw',''), `file://${args.resolveDir}/`)),namespace:'sql'})); builder.onLoad({filter:/.*/,namespace:'sql'}, async args => ({contents:await readFile(args.path,'utf8'),loader:'text'})); } }] });

test('school isolation, assignments, grading, marks and curriculum enforcement', async t => {
 // Miniflare 5 (shipped by current wrangler) takes a new options shape; convert the classic one.
 const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'], bindings: activationBindings, d1Databases: ['DB'] }));
 const request = (path, cookie, method='GET', body) => mf.dispatchFetch((path === '/api/auth/activate-account' ? 'https://school.test' : 'http://school.test')+path,{method, headers:{...(cookie?{cookie}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const json = async (path, cookie, method='GET', body, status=200) => { const r = await request(path,cookie,method,body); const p = await r.json(); assert.equal(r.status,status,JSON.stringify(p)); return p; };
 const mailToken = async email => {
   let received = await json('/__test/account-mail');
   while (!received.some(message => message.to === email) && received.length === 24) received = await json('/__test/account-mail');
   const message = received.find(message => message.to === email);
   assert.ok(message, 'the binding received an email for the expected address');
   const match = message.text.match(/https:\/\/school\.test\/activate-account#token=([^\s]+)/);
   assert.ok(match, 'email contains a fragment-based link to the configured domain');
   return match[1];
 };
 const learnerPassword = 'Long learner password 2026!';
 const activate = async (token, password = learnerPassword, status = 200) =>
   json('/api/auth/activate-account', null, 'POST', { token, password }, status);
 const login = async (kind,body) => {const r=await request('/api/auth/'+kind,null,'POST',body);assert.equal(r.status,200,await r.clone().text());return r.headers.getSetCookie()[0].split(';')[0];};
 try {
 const admin = await login('teacher',{email:'admin@dpsrkp.edu.in',password:'Admin@123'});
 const student = await login('student',{school:'dps-rkp',className:'7A',rollNo:'20',password:'DPS20SAFE'});
 const workspace = await json('/api/lms/assignments',admin);
 const classroom = workspace.classes.find(c=>c.name==='7A');
 const learner = workspace.students.find(s=>s.rollNo==='20'&&s.classId===classroom.id);
 const chapter = workspace.modules.find(m=>m.grades.includes(7)); // any chapter Class 7 can use
 const db = await mf.getD1Database('DB');
 const hash = await hashPassword('SchoolTest@123');
 await db.prepare("INSERT INTO schools (id,name,slug) VALUES (200,'Second School','second-school')").run();
 await db.prepare("INSERT INTO classes (id,school_id,grade,section,name) VALUES (200,200,7,'A','7A')").run();
 await db.prepare("INSERT INTO teachers (id,school_id,name,email,password_hash,role,status) VALUES (200,200,'Other admin','other@school.test',?,'school_admin','active'),(201,1,'Teacher','limited@school.test',?,'teacher','active')").bind(hash,hash).run();
 await db.prepare("INSERT INTO teacher_classes (teacher_id,class_id) VALUES (201,?)").bind(classroom.id).run();
 await db.prepare("INSERT INTO students (id,school_id,class_id,class_name,roll_no,name,password_hash) VALUES (200,200,200,'7A','20','Other learner',?)").bind(hash).run();
 const other = await login('teacher',{email:'other@school.test',password:'SchoolTest@123'});
 const otherStudent = await login('student',{school:'second-school',className:'7A',rollNo:'20',password:'SchoolTest@123'});
 const limited = await login('teacher',{email:'limited@school.test',password:'SchoolTest@123'});
 await t.test('matching class/roll numbers across schools work and school lists are real',async()=>{
  // The dev demo school, the Sample demo school (db/academy.ts) and the second school above.
  assert.deepEqual((await json('/api/schools')).schools.map(s=>s.slug).sort(),['dps-rkp','sample','second-school']);
  const second=await json('/api/lms/assignments',other);
  assert.deepEqual(second.students.map(s=>s.id),[200]);
  assert.equal((await request(`/api/lms/students/${learner.id}`,other)).status,404);
  assert.equal((await request('/api/admin/school',limited)).status,403);
 });
 await t.test('Sample school demo: all six accounts sign in and each teacher sees only their own student',async()=>{
  // Credentials come from app/lib/sample-school.ts, the single place the public demo logins live.
  const [udyanAccount,nileshAccount,akashAccount]=SAMPLE_TEACHERS, [anshiAccount,maahiAccount,vrushtiAccount]=SAMPLE_STUDENTS;
  const signIn=account=>login('teacher',{email:account.email,password:account.password});
  const studentSignIn=account=>({school:'sample',className:account.className,rollNo:account.rollNo,password:account.password});
  const udyan=await signIn(udyanAccount), nilesh=await signIn(nileshAccount), akash=await signIn(akashAccount);
  await login('student',studentSignIn(anshiAccount));
  await login('student',studentSignIn(maahiAccount));
  await login('student',studentSignIn(vrushtiAccount));
  assert.equal((await request('/api/auth/student',null,'POST',{...studentSignIn(maahiAccount),password:anshiAccount.password})).status,401);
  const u=await json('/api/lms/assignments',udyan), n=await json('/api/lms/assignments',nilesh);
  assert.deepEqual(u.students.map(s=>s.name),['Anshi']);
  assert.deepEqual(u.classes.map(c=>c.name),['8A']);
  assert.deepEqual(n.students.map(s=>s.name),['Maahi']);
  assert.deepEqual(n.classes.map(c=>c.name),['6A']);
  const a=await json('/api/lms/assignments',akash);
  assert.deepEqual(a.students.map(s=>s.name),['Vrushti']);
  assert.deepEqual(a.classes.map(c=>c.name),['9A']);
  assert.equal((await request('/api/admin/school',udyan)).status,403);
 });
 const q1={id:randomUUID(),prompt:'Which message is safe?',topic:'Phishing',type:'choice',options:['Ask an adult','Share a password'],correctAnswer:'Ask an adult',marks:2};
 const q2={id:randomUUID(),prompt:'Explain how you would verify a caller.',topic:'Phishing',type:'text',options:[],marks:3};
 let body={title:'School assessment',classId:classroom.id,moduleIds:[],questions:[q1,q2],totalMarks:5,dueAt:Date.now()+86400000};
 let assignment;
 await t.test('drafts can be edited; keys and drafts stay private',async()=>{
  ({assignment}=await json('/api/lms/assignments',admin,'POST',body,201));
  assert.equal((await request(`/api/lms/inbox/${assignment.id}`,student)).status,404);
  assert.equal((await request(`/api/lms/assignments/${assignment.id}`,other)).status,404);
  assert.equal((await request(`/api/lms/assignments/${assignment.id}`,limited,'PATCH',{publish:true})).status,403);
  body={...body,title:'Edited school assessment'};
  await json(`/api/lms/assignments/${assignment.id}`,admin,'PUT',body);
  await json(`/api/lms/assignments/${assignment.id}`,admin,'PATCH',{publish:true});
  assert.equal((await request(`/api/lms/assignments/${assignment.id}`,admin,'PUT',body)).status,409);
  const inbox=await json(`/api/lms/inbox/${assignment.id}`,student);
  assert.equal(inbox.assignment.title,body.title);
  assert.ok(!inbox.assignment.questions.includes('correctAnswer'));
  assert.equal((await request(`/api/lms/inbox/${assignment.id}`,otherStudent)).status,404);
  assert.equal((await request(`/api/lms/assignments/${assignment.id}`,student)).status,401);
 });
 await t.test('server marks choices, validates answers and prevents duplicate submissions',async()=>{
  assert.equal((await request(`/api/lms/inbox/${assignment.id}`,student,'POST',{answers:{[q1.id]:'Invented'}})).status,400);
  const answers={[q1.id]:'Share a password',[q2.id]:'Call the known number instead of the caller’s number.'};
  const results=await Promise.all([request(`/api/lms/inbox/${assignment.id}`,student,'POST',{answers}),request(`/api/lms/inbox/${assignment.id}`,student,'POST',{answers})]);
  assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
  const detail=await json(`/api/lms/assignments/${assignment.id}`,admin);
  const row=detail.students.find(s=>s.id===learner.id);
  assert.equal(row.progress.status,'Awaiting grading');
  assert.equal(row.progress.marks,null);
  assert.equal(JSON.parse(row.submission.grades)[0].marks,0);
  assert.equal((await request(`/api/lms/assignments/${assignment.id}/submissions/${learner.id}`,student,'PATCH',{grades:[]})).status,401);
 });
 const grades=[{questionId:q1.id,marks:0,feedback:'Never share passwords.'},{questionId:q2.id,marks:2,feedback:'Also ask a trusted adult.'}];
 await t.test('teacher grading is bounded and scoped; feedback reaches students and marks records',async()=>{
  const endpoint=`/api/lms/assignments/${assignment.id}/submissions/${learner.id}`;
  assert.equal((await request(endpoint,admin,'PATCH',{grades:[{...grades[0],marks:99},grades[1]]})).status,400);
  assert.equal((await request(endpoint,other,'PATCH',{grades})).status,404);
  assert.equal((await request(endpoint,limited,'PATCH',{grades})).status,403);
  await json(endpoint,admin,'PATCH',{grades,feedback:'Review phishing and practise verification.'});
  const inbox=await json(`/api/lms/inbox/${assignment.id}`,student);
  assert.match(inbox.submission.feedback,/Review phishing/);
  const row=(await json('/api/lms/marks',admin)).rows.find(r=>r.student.id===learner.id&&r.assignmentId===assignment.id);
  assert.equal(row.progress.marks,2);
  assert.equal((await json('/api/lms/marks',other)).rows.length,0);
  const deadlines=await json('/api/chat',admin,'POST',{message:'Show deadlines'});
  assert.ok(deadlines.answer.includes(body.title));
  assert.ok(!(await json('/api/chat',other,'POST',{message:'Show deadlines'})).answer.includes(body.title));
  assert.match((await json('/api/chat',admin,'POST',{message:'What is our timetable?'})).answer,/No school timetable/);
  const own=await json('/api/lms/progress',student);
  assert.equal(own.student.id,learner.id);
  assert.equal(own.insights.find(i=>i.source==='Assignment').wrong,2);
 });
 await t.test('Class 8 replacement retains stored legacy marks while current APIs deny the old content',async()=>{
  const eighth=workspace.classes.find(c=>c.name==='8B');
  const eighthLearner=workspace.students.find(s=>s.classId===eighth.id&&s.rollNo==='31');
  const eighthCookie=await login('student',{school:'dps-rkp',className:'8B',rollNo:'31',password:'DPS31SAFE'});
  const legacyId='cyber-middle-ct-flowchart-architect';
  await db.prepare('INSERT INTO learning_attempts (id,student_id,module_id,started_at,last_active_at,completed_at,score,legacy) VALUES (?,?,?,?,?,?,?,?)').bind('fixture:class8:legacy',eighthLearner.id,legacyId,1,3,3,75,1).run();
  await db.prepare('INSERT INTO learning_events (id,attempt_id,type,payload,created_at) VALUES (?,?,?,?,?)').bind('fixture:class8:event','fixture:class8:legacy','question_answered',JSON.stringify({id:'flowchart-architect-check-1',correct:false,feedback:'Historical lesson evidence remains readable.'}),2).run();
  const teacherRow=await db.prepare('SELECT id FROM teachers WHERE email=?').bind('teacher@dpsrkp.edu.in').first();
  await db.prepare('INSERT INTO assignments (id,school_id,teacher_id,class_id,title,module_ids,due_at,total_marks,created_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(300,1,teacherRow.id,eighth.id,'Historical Class 8 lesson',JSON.stringify([legacyId]),Date.now()+86400000,20,1,2).run();
  await db.prepare('INSERT INTO assignment_students (assignment_id,student_id) VALUES (?,?)').bind(300,eighthLearner.id).run();
  const historical=await json(`/api/lms/students/${eighthLearner.id}`,admin);
  assert.equal(historical.attempts.find(a=>a.id==='fixture:class8:legacy').score,75);
  assert.ok(historical.events.some(e=>e.id==='fixture:class8:event'));
  const oldReport=await json('/api/lms/assignments/300',admin);
  assert.equal(oldReport.students.find(s=>s.id===eighthLearner.id).progress.marks,15);
  assert.equal((await request(`/api/lms/students/${eighthLearner.id}`,other)).status,404);
  assert.equal((await request('/api/lms/inbox/300',eighthCookie)).status,403);
  assert.equal((await request('/api/activity',eighthCookie,'POST',{moduleId:legacyId,type:'module_started',payload:{}})).status,403);
  assert.equal((await request('/api/module-runs',eighthCookie,'POST',{moduleId:legacyId})).status,403);
  const current=workspace.modules.filter(m=>m.grades.includes(8));
  assert.equal(current.length,32);
  assert.ok(current.every(m=>m.id.startsWith('cyber-class8-')));
  assert.equal((await request('/api/activity',eighthCookie,'POST',{moduleId:current[0].id,type:'module_started',payload:{}})).status,200);
 });
 await t.test('Class 9 replacement preserves legacy evidence and marks while denying old and other-grade APIs',async()=>{
  const created=await json('/api/admin/classes',admin,'POST',{grade:9,section:'Q',name:'9Q'},201);
  const issued=await json('/api/students',admin,'POST',{className:'9Q',students:[{rollNo:'91',name:'Class Nine History Learner',email:'class9@example.test'}]},201);
  const ninthLearner=issued.students[0];
  await activate(await mailToken('class9@example.test'));
  const ninthCookie=await login('student',{school:'dps-rkp',className:'9Q',rollNo:'91',password:learnerPassword});
  const legacyId='cyber-upper-ct-algorithm-optimization';
  await db.prepare('INSERT INTO learning_attempts (id,student_id,module_id,started_at,last_active_at,completed_at,score,legacy) VALUES (?,?,?,?,?,?,?,?)').bind('fixture:class9:legacy',ninthLearner.id,legacyId,1,3,3,75,1).run();
  await db.prepare('INSERT INTO learning_events (id,attempt_id,type,payload,created_at) VALUES (?,?,?,?,?)').bind('fixture:class9:event','fixture:class9:legacy','question_answered',JSON.stringify({id:'algorithm-optimization-check-1',correct:false,feedback:'Keep the historical reasoning visible.'}),2).run();
  const teacherRow=await db.prepare('SELECT id FROM teachers WHERE email=?').bind('teacher@dpsrkp.edu.in').first();
  await db.prepare('INSERT INTO assignments (id,school_id,teacher_id,class_id,title,module_ids,due_at,total_marks,created_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(301,1,teacherRow.id,created.class.id,'Historical Class 9 lesson',JSON.stringify([legacyId]),Date.now()+86400000,20,1,2).run();
  await db.prepare('INSERT INTO assignment_students (assignment_id,student_id) VALUES (?,?)').bind(301,ninthLearner.id).run();
  const history=await json(`/api/lms/students/${ninthLearner.id}`,admin);
  assert.equal(history.attempts.find(a=>a.id==='fixture:class9:legacy').score,75);
  assert.ok(history.events.some(e=>e.id==='fixture:class9:event'));
  const oldReport=await json('/api/lms/assignments/301',admin);
  assert.equal(oldReport.students.find(s=>s.id===ninthLearner.id).progress.marks,15);
  assert.equal((await request(`/api/lms/students/${ninthLearner.id}`,other)).status,404);
  assert.equal((await request('/api/lms/inbox/301',ninthCookie)).status,403);
  const current=workspace.modules.filter(m=>m.grades.includes(9));
  assert.equal(current.length,32);
  assert.ok(current.every(m=>m.id.startsWith('cyber-class9-')));
  const otherGrade=workspace.modules.find(m=>m.id.startsWith('cyber-class8-')).id;
  for(const moduleId of [legacyId,otherGrade]){
   assert.equal((await request('/api/activity',ninthCookie,'POST',{moduleId,type:'module_started',payload:{}})).status,403);
   assert.equal((await request('/api/module-runs',ninthCookie,'POST',{moduleId})).status,403);
  }
  assert.equal((await request('/api/activity',ninthCookie,'POST',{moduleId:current[0].id,type:'module_started',payload:{}})).status,200);
 });
 await t.test('Class 10 replacement preserves legacy marks and evidence while denying old module access',async()=>{
  const created=await json('/api/admin/classes',admin,'POST',{grade:10,section:'Q',name:'10Q'},201);
  const issued=await json('/api/students',admin,'POST',{className:'10Q',students:[{rollNo:'101',name:'Class Ten History Learner',email:'class10@example.test'}]},201);
  const tenthLearner=issued.students[0];
  await activate(await mailToken('class10@example.test'));
  const tenthCookie=await login('student',{school:'dps-rkp',className:'10Q',rollNo:'101',password:learnerPassword});
  const legacyId='cyber-upper-ct-algorithm-optimization';
  await db.prepare('INSERT INTO learning_attempts (id,student_id,module_id,started_at,last_active_at,completed_at,score,legacy) VALUES (?,?,?,?,?,?,?,?)').bind('fixture:class10:legacy',tenthLearner.id,legacyId,1,3,3,75,1).run();
  await db.prepare('INSERT INTO learning_events (id,attempt_id,type,payload,created_at) VALUES (?,?,?,?,?)').bind('fixture:class10:event','fixture:class10:legacy','question_answered',JSON.stringify({id:'algorithm-optimization-check-1',correct:false,feedback:'Preserve the original Class 10 reasoning.'}),2).run();
  const teacherRow=await db.prepare('SELECT id FROM teachers WHERE email=?').bind('teacher@dpsrkp.edu.in').first();
  await db.prepare('INSERT INTO assignments (id,school_id,teacher_id,class_id,title,module_ids,due_at,total_marks,created_at,published_at) VALUES (?,?,?,?,?,?,?,?,?,?)').bind(401,1,teacherRow.id,created.class.id,'Historical Class 10 lesson',JSON.stringify([legacyId]),Date.now()+86400000,20,1,2).run();
  await db.prepare('INSERT INTO assignment_students (assignment_id,student_id) VALUES (?,?)').bind(401,tenthLearner.id).run();
  const history=await json(`/api/lms/students/${tenthLearner.id}`,admin);
  assert.equal(history.attempts.find(a=>a.id==='fixture:class10:legacy').score,75);
  assert.ok(history.events.some(e=>e.id==='fixture:class10:event'));
  const oldReport=await json('/api/lms/assignments/401',admin);
  assert.equal(oldReport.students.find(s=>s.id===tenthLearner.id).progress.marks,15);
  assert.equal((await request(`/api/lms/students/${tenthLearner.id}`,other)).status,404);
  assert.equal((await request('/api/lms/inbox/401',tenthCookie)).status,403);
  const current=workspace.modules.filter(m=>m.grades.includes(10));
  assert.equal(current.length,32);
  assert.ok(current.every(m=>m.id.startsWith('cyber-class10-')));
  for(const moduleId of [legacyId,workspace.modules.find(m=>m.id.startsWith('cyber-class9-')).id]){
   assert.equal((await request('/api/activity',tenthCookie,'POST',{moduleId,type:'module_started',payload:{}})).status,403);
   assert.equal((await request('/api/module-runs',tenthCookie,'POST',{moduleId})).status,403);
  }
  assert.equal((await request('/api/activity',tenthCookie,'POST',{moduleId:current[0].id,type:'module_started',payload:{}})).status,200);
 });
 await t.test('security review regressions: resets, roster limits, login CSRF and the assistant',async()=>{
  // A school-sized import: one request, 120 learners, a 12-character roll each.
  const roster=Array.from({length:120},(_,i)=>({rollNo:`R${String(i).padStart(11,'0')}`,name:`Bulk learner ${i}`,email:`bulk-${i}@example.test`}));
  const {students:issued}=await json('/api/students',admin,'POST',{className:'7A',students:roster},201);
  assert.equal(issued.length,120);
  assert.equal((await json('/api/academy',admin)).students.filter(s=>s.name.startsWith('Bulk learner')).length,120,'roster beyond 100 students');
  assert.ok((await json('/api/analytics',admin)).students.length>120);
  await json('/api/lms/assignments',admin);
  await json('/api/lms/marks',admin);
  const target=issued[0];
  assert.equal('accessCode' in target,false);
  const credentials = { school:'dps-rkp', className:'7A', rollNo:target.rollNo, password:learnerPassword };
  assert.equal((await request('/api/auth/student',null,'POST',credentials)).status,401);
  const initial = await mailToken(roster[0].email);
  await activate(initial);
  await activate(initial, learnerPassword, 400);
  const before = await login('student', credentials);
  assert.equal((await request('/api/lms/progress',before)).status,200);
  assert.equal((await request(`/api/students/${target.id}/reset`,other,'POST',{})).status,404);
  await json(`/api/students/${target.id}/reset`,admin,'POST',{ email:'different@example.test' });
  assert.equal((await request('/api/lms/progress',before)).status,401,'reset revokes existing sessions');
  assert.equal((await request('/api/auth/student',null,'POST',credentials)).status,401);
  await db.prepare("UPDATE school_account_activations SET next_attempt_at = expires_at WHERE recipient_email <> ? AND recipient_email LIKE 'bulk-%' AND sent_at IS NULL").bind(roster[0].email).run();
  const obsolete = await mailToken(roster[0].email);
  assert.equal((await request(`/api/students/${target.id}/reset`,admin,'POST',{})).status,429);
  await db.prepare("UPDATE school_account_activations SET created_at = created_at - 31000 WHERE student_id = ?").bind(target.id).run();
  await json(`/api/students/${target.id}/reset`,admin,'POST',{});
  const replacement = await mailToken(roster[0].email);
  assert.notEqual(obsolete,replacement);
  await activate(obsolete, learnerPassword, 400);
  const changedPassword = 'New learner password 2026!';
  const concurrent = await Promise.all([request('/api/auth/activate-account',null,'POST',{token:replacement,password:changedPassword}),
    request('/api/auth/activate-account',null,'POST',{token:replacement,password:changedPassword})]);
  assert.deepEqual(concurrent.map(response=>response.status).sort(),[200,400]);
  assert.equal((await request('/api/auth/student',null,'POST',credentials)).status,401);
  await login('student',{...credentials,password:changedPassword});
  // Login CSRF: a text/plain form or a foreign Origin cannot sign anyone in.
  const creds=JSON.stringify({school:'dps-rkp',className:'7A',rollNo:'20',password:'DPS20SAFE'});
  assert.equal((await mf.dispatchFetch('http://school.test/api/auth/student',{method:'POST',headers:{'content-type':'text/plain'},body:creds})).status,415);
  assert.equal((await mf.dispatchFetch('http://school.test/api/auth/student',{method:'POST',headers:{'content-type':'application/json',origin:'http://evil.test'},body:creds})).status,403);
  assert.equal((await mf.dispatchFetch('http://school.test/api/auth/student',{method:'POST',headers:{'content-type':'application/json',origin:'http://school.test'},body:creds})).status,200);
  // The assistant needs a session and validates its body.
  assert.equal((await request('/api/chat',null,'POST',{message:'What is a pattern?'})).status,401);
  assert.equal((await mf.dispatchFetch('http://school.test/api/chat',{method:'POST',headers:{cookie:student,'content-type':'application/json'},body:'null'})).status,400);
  assert.equal((await request('/api/chat',student,'POST',{message:123})).status,400);
  assert.equal((await request('/api/chat',student,'POST',{message:'Hi',history:[{role:'user',text:'x'.repeat(5000)}]})).status,400);
  assert.ok((await json('/api/chat',student,'POST',{message:'What is a pattern?'})).answer);
 });
 await t.test('email delivery retries, shared guardian mailboxes stay account-scoped, and links expire', async () => {
  const guardian = 'shared-guardian@example.test';
  const result = await json('/api/students',admin,'POST',{className:'7A',students:[
   {rollNo:'91-mail',name:'First sibling',email:guardian},{rollNo:'92-mail',name:'Second sibling',email:guardian},
  ]},201);
  assert.equal(await (await request('/api/students/'+learner.id+'/reset',limited,'POST',{email:guardian})).status,403);
  assert.deepEqual(await json('/__test/account-mail?fail=1'),[]);
  const failures = await db.prepare('SELECT attempts, sent_at FROM school_account_activations WHERE recipient_email = ?').bind(guardian).all();
  assert.deepEqual(failures.results,[{attempts:1,sent_at:null},{attempts:1,sent_at:null}]);
  assert.deepEqual(await json('/__test/account-mail'),[],'a failed send waits before retrying');
  await db.prepare('UPDATE school_account_activations SET next_attempt_at = 1 WHERE recipient_email = ?').bind(guardian).run();
  const messages = (await json('/__test/account-mail')).filter(message => message.to === guardian);
  assert.equal(messages.length,2);
  assert.ok(messages.every(message=>!message.text.includes(learnerPassword)));
  const codeFor = name => messages.find(message=>message.text.includes(name)).text.match(/#token=([^\s]+)/)[1];
  const first = codeFor('First sibling');
  const second = codeFor('Second sibling');
  assert.notEqual(first,second);
  await activate(first);
  const secondLogin={school:'dps-rkp',className:'7A',rollNo:'92-mail',password:learnerPassword};
  assert.equal((await request('/api/auth/student',null,'POST',secondLogin)).status,401);
  await db.prepare('UPDATE school_account_activations SET expires_at = 1 WHERE student_id = ?').bind(result.students[1].id).run();
  await activate(second,learnerPassword,400);
  assert.equal((await request('/api/auth/student',null,'POST',secondLogin)).status,401);
 });
 await t.test('school curriculum changes take effect on APIs immediately',async()=>{
  const settings=await json('/api/admin/school',admin);
  await json('/api/admin/school',admin,'PUT',{schoolName:settings.schoolName,grades:[6],subjects:['Cybersecurity']});
  assert.equal((await json('/api/lms/assignments',admin)).classes.length,0);
  assert.equal((await request('/api/activity',student,'POST',{moduleId:chapter.id,type:'module_started',payload:{}})).status,403);
  assert.equal((await request('/api/module-runs',student,'POST',{moduleId:chapter.id})).status,403);
  assert.equal((await request(`/api/lms/inbox/${assignment.id}`,student)).status,403);
  assert.equal((await json('/api/lms/inbox',student)).assignments.length,0);
  assert.equal((await request('/api/admin/classes',admin,'POST',{grade:7,section:'X'})).status,400);
  assert.equal((await request('/api/students',admin,'POST',{className:'7A',students:[{rollNo:'90',name:'New learner',email:'new-learner@example.test'}]})).status,400);
  await json('/api/admin/school',admin,'PUT',{schoolName:settings.schoolName,grades:settings.grades,subjects:settings.subjects});
  assert.equal((await json('/api/lms/assignments',other)).classes.length,1);
 });
 await t.test('malformed cookies fail closed and validation rejects mismatched marks',async()=>{
  assert.equal((await request('/api/lms/assignments','cybersuraksha_session=%')).status,401);
  assert.equal((await request('/api/lms/assignments',admin,'POST',{...body,totalMarks:100})).status,400);
 });
 } finally { await mf.dispose(); }
});

test('owner grants, capacity, lifecycle, and individual learner accounts', async () => {
 const email = 'owner@example.test';
 const password = 'Owner integration test only 2026';
 const authenticator = generateAuthenticatorSecret();
 const passwordHash = await hashOwnerPassword(password);
 const mf = new Miniflare(convertV4MiniflareOptions({
   modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-05-15',
   compatibilityFlags: ['nodejs_compat'], bindings: {
     ...activationBindings,
     CYBERSHIKSHA_OWNER_ENABLED: '1', CYBERSHIKSHA_OWNER_EMAIL: email,
     CYBERSHIKSHA_OWNER_PASSWORD_HASH: passwordHash, CYBERSHIKSHA_OWNER_AUTHENTICATOR_SECRET: authenticator,
     CYBERSHIKSHA_OWNER_STORAGE_SECRET: 'e3'.repeat(32),
   }, d1Databases: ['DB'],
 }));
 const request = (path, { method = 'GET', body, cookie, headers } = {}) =>
   mf.dispatchFetch('http://localhost' + path, {
     method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
     ...(body ? { body: JSON.stringify(body) } : {}),
   });
 async function expect(path, status, input) {
   const response = await request(path, input);
   const body = await response.text();
   assert.equal(response.status, status, `${path}: ${body}`);
   return { response, data: JSON.parse(body) };
 }
 const session = response => {
   const value = response.headers.getSetCookie().find(line => !line.includes('Max-Age=0'));
   assert.ok(value);
   return value.split(';')[0];
 };
 try {
   await expect('/api/owner', 403, { headers: { 'CF-Access-Authenticated-User-Email': 'owner@example.test' } });
   const legacy = await mf.getD1Database('DB');
   for (const name of ['0000_baseline', '0001_student_sessions', '0002_keen_zaladane', '0003_aspiring_hiroim', '0004_icy_toro']) {
     const ddl = await readFile(new URL(`../drizzle/${name}.sql`, import.meta.url), 'utf8');
     await legacy.batch(ddl.split('--> statement-breakpoint').filter(chunk => chunk.trim()).map(chunk => legacy.prepare(chunk.trim())));
   }
   await legacy.batch([
     legacy.prepare('CREATE TABLE _migrations (tag TEXT PRIMARY KEY, applied_at TEXT DEFAULT CURRENT_TIMESTAMP)'),
     legacy.prepare("INSERT INTO _migrations(tag) VALUES ('0000_baseline'),('0001_student_sessions'),('0002_keen_zaladane'),('0003_aspiring_hiroim'),('0004_icy_toro')"),
     legacy.prepare("INSERT INTO schools (id,name,slug) VALUES (91,'Existing School','existing')"),
     legacy.prepare("INSERT INTO schools (id,name,slug) VALUES (92,'Sample','sample')"),
     legacy.prepare("INSERT INTO school_settings (school_id,grades,subjects) VALUES (91,'[7]','[\"Cybersecurity\"]')"),
   ]);
   const authenticate = (body, cookie) => ({ method: 'POST', body, cookie });
   assert.equal((await request('/api/owner/local-login', authenticate({ token: 'disposable-owner-test' }))).status, 404);
   await expect('/api/owner', 403, { cookie: 'cybershiksha_owner_dev=123.abc' });
   await expect('/api/owner/auth', 401, authenticate({ action: 'sign-in', email, password: 'incorrect password' }));
   const signIn = authenticate({ action: 'sign-in', email, password });
   const challenge = session((await expect('/api/owner/auth', 200, signIn)).response);
   const otherChallenge = session((await expect('/api/owner/auth', 200, signIn)).response);
   await expect('/api/owner', 403, { cookie: challenge });
   const now = Math.floor(Date.now() / 30_000);
   const codes = [now - 1, now, now + 1].map(step => authenticatorCode(authenticator, step));
   const incorrect = ['000000', '000001', '000002', '000003'].find(code => !codes.includes(code));
   await expect('/api/owner/auth', 422, authenticate({ action: 'verify', code: incorrect }, challenge));
   const code = codes[1];
   const owner = session((await expect('/api/owner/auth', 200, authenticate({ action: 'verify', code }, challenge))).response);
   await expect('/api/owner/auth', 422, authenticate({ action: 'verify', code }, otherChallenge));
   await expect('/api/owner/auth', 401, authenticate({ action: 'verify', code }, challenge));
   const action = (body, status = 200) => expect('/api/owner', status, { method: 'POST', cookie: owner, body }).then(result => result.data);
   const verifyOwner = path => expect(path, 200, { cookie: owner }).then(result => result.data);

   const secondEmail = 'second-owner@example.test';
   const secondPassword = 'Second Owner Test Only! 2026';
   const inviteOwner = { action: 'owner.invite', email: secondEmail };
   const tokenFrom = ({ acceptUrl }) => new URLSearchParams(new URL(acceptUrl).hash.slice(1)).get('token');
   await action({ ...inviteOwner, email }, 409);
   const replacedToken = tokenFrom(await action(inviteOwner));
   const token = tokenFrom(await action(inviteOwner));
   await expect('/api/owner/auth', 400, authenticate({ action: 'setup-start', token: replacedToken }));
   const setup = (await expect('/api/owner/auth', 200, authenticate({ action: 'setup-start', token }))).data;
   assert.equal(setup.email, secondEmail);
   assert.match(setup.secret, /^[A-Z2-7]{32}$/);
   const setupTime = Math.floor(Date.now() / 30_000);
   const setupCodes = [setupTime - 1, setupTime, setupTime + 1].map(step => authenticatorCode(setup.secret, step));
   const badCode = ['000000', '000001', '000002', '000003'].find(value => !setupCodes.includes(value));
   const finishSetup = { action: 'setup-finish', token, password: secondPassword };
   await expect('/api/owner/auth', 422, authenticate({ ...finishSetup, code: badCode }));
   const invitedOwner = session((await expect('/api/owner/auth', 200, authenticate({ ...finishSetup, code: setupCodes[1] }))).response);
   await expect('/api/owner/auth', 400, authenticate({ ...finishSetup, code: setupCodes[1] }));
   await expect('/api/owner/auth', 400, authenticate({ action: 'setup-start', token }));
   const ownerView = (await expect('/api/owner', 200, { cookie: invitedOwner })).data;
   assert.equal(ownerView.ownerAccess, null);
   await expect('/api/owner', 403, authenticate({ ...inviteOwner, email: 'unauthorized-owner@example.test' }, invitedOwner));
   await expect('/api/owner', 403, authenticate({ action: 'owner.revoke', email }, invitedOwner));
   await action(inviteOwner, 409);
   const accounts = (await verifyOwner('/api/owner')).ownerAccess.accounts;
   assert.equal(accounts.find(account => account.email === secondEmail).active, true);
   assert.equal(accounts.find(account => account.email === secondEmail).canManageOwners, false);
   const stored = await legacy.prepare('SELECT * FROM owner_accounts WHERE email = ?').bind(secondEmail).first();
   assert.equal(stored.invite_hash, null);
   assert.notEqual(stored.authenticator, setup.secret);
   assert.notEqual(stored.password_hash, secondPassword);
   assert.ok(!JSON.stringify(accounts).includes(stored.authenticator));

   const delegateLogin = { action: 'sign-in', email: secondEmail, password: secondPassword };
   const delegateChallenge = session((await expect('/api/owner/auth', 200, authenticate(delegateLogin))).response);
   await expect('/api/owner', 403, { cookie: delegateChallenge });
   await expect('/api/owner/auth', 422, authenticate({ action: 'verify', code: setupCodes[1] }, delegateChallenge));
   const verifiedOwner = session((await expect('/api/owner/auth', 200, authenticate({ action: 'verify', code: setupCodes[2] }, delegateChallenge))).response);
   await expect('/api/owner', 200, { cookie: verifiedOwner });
   await legacy.prepare('UPDATE owner_accounts SET can_manage_owners = 1 WHERE email = ?').bind(secondEmail).run();
   const promotedView = (await expect('/api/owner', 200, { cookie: verifiedOwner })).data;
   assert.equal(promotedView.ownerAccess.signedInEmail, secondEmail);
   assert.equal(promotedView.ownerAccess.primaryEmail, email);

   const promotedAction = async (body, status = 200) =>
     (await expect('/api/owner', status, authenticate(body, verifiedOwner))).data;
   const thirdEmail = 'third-owner@example.test';
   const firstThirdToken = tokenFrom(await promotedAction({ action: 'owner.invite', email: thirdEmail, canManageOwners: true }));
   const replacementThirdToken = tokenFrom(await promotedAction({ action: 'owner.invite', email: thirdEmail }));
   const latestOwners = (await expect('/api/owner', 200, { cookie: verifiedOwner })).data.ownerAccess;
   assert.equal(latestOwners.accounts.find(account => account.email === thirdEmail).canManageOwners, true);
   await expect('/api/owner/auth', 400, authenticate({ action: 'setup-start', token: firstThirdToken }));
   await expect('/api/owner/auth', 200, authenticate({ action: 'setup-start', token: replacementThirdToken }));
   await promotedAction({ action: 'owner.revoke', email }, 409);
   await promotedAction({ action: 'owner.revoke', email: secondEmail }, 409);
   await promotedAction({ action: 'owner.revoke', email: thirdEmail });
   await expect('/api/owner/auth', 400, authenticate({ action: 'setup-start', token: replacementThirdToken }));
   const history = (await verifyOwner('/api/owner')).history;
   assert.ok(history.some(entry => entry.action === 'owner.revoke' && entry.owner === secondEmail && entry.target === thirdEmail));

   await action({ action: 'owner.revoke', email: secondEmail });
   await expect('/api/owner', 403, { cookie: invitedOwner });
   await expect('/api/owner', 403, { cookie: verifiedOwner });
   await expect('/api/owner/auth', 401, authenticate(delegateLogin));
   await action({ action: 'owner.revoke', email }, 409);

   assert.equal((await verifyOwner('/api/owner?school=92')).demo, true);
   await action({ action: 'school.delete', schoolId: 92, confirmedName: 'Sample' });
   const publicSchools = await expect('/api/schools', 200);
   assert.ok(publicSchools.data.schools.every(school => school.slug !== 'sample'));

   const overview = await verifyOwner('/api/owner');
   const allowed = overview.catalog.modules.find(module => module.grades.includes(7) && module.strand === 'Cybersecurity');
   const denied = overview.catalog.modules.find(module => module.id !== allowed.id && module.grades.includes(7) && module.strand === 'Cybersecurity');
   const migrated = await verifyOwner('/api/owner?school=91');
   assert.deepEqual(migrated.configuration.grant.grades, [7]);
   assert.ok(migrated.configuration.grant.moduleGrants['7'].includes(allowed.id));
   assert.equal(migrated.configuration.grant.moduleGrants['8'], undefined);

   const registration = await expect('/api/register-school', 201, { method: 'POST', body: {
     schoolName: 'Pilot School', contactName: 'Pilot contact', contactEmail: 'contact@example.test', studentCount: 1,
   } });
   const requestId = registration.data.registration.id;
   await action({ action: 'request.review', requestId, status: 'approved', notes: 'Pilot' });
   const profile = { name: 'Pilot School' };
   const create = { action: 'school.create', profile, requestId };
   const { id: schoolId } = await action(create, 201);
   assert.equal((await action(create)).id, schoolId);
   const primaryModules = [3, 4, 5].map(grade => {
     assert.ok(overview.catalog.grades.includes(grade));
     const lesson = overview.catalog.modules.find(module => module.grades.includes(grade));
     assert.ok(lesson, `Class ${grade} has a playable module`);
     return [grade, lesson];
   });
   await legacy.prepare("INSERT INTO school_settings (school_id, grades, subjects) VALUES (?, ?, ?)").bind(schoolId, '[7]', '["Cybersecurity"]').run();
   const activeGrant = {
     status: 'active', grades: [3, 4, 5, 7], subjects: [...new Set(['Cybersecurity', ...primaryModules.map(([, module]) => module.strand)])],
     moduleGrants: { 7: [allowed.id], ...Object.fromEntries(primaryModules.map(([grade, module]) => [grade, [module.id]])) },
     startsAt: null, endsAt: null,
   };
   const configuration = { grant: activeGrant, studentLimit: 1, teacherLimit: 1, sectionLimit: 1, delegated: true };
   const publish = (revision, next = configuration, status = 200) => action({ action: 'school.update', schoolId, revision, profile, configuration: next }, status);

   await publish(0);
   await publish(0, configuration, 409);
   let school = await verifyOwner(`/api/owner?school=${schoolId}`);
   assert.equal(school.revision, 1);
   assert.ok(school.history.some(entry => entry.action === 'school.update'));
   assert.equal('code' in school, false);
   assert.equal('templates' in overview, false);
   await action({ action: 'template.save', name: 'Retired', configuration }, 400);
   const schoolSlug = (await legacy.prepare('SELECT slug FROM schools WHERE id = ?').bind(schoolId).first()).slug;
   assert.match(schoolSlug, /^school-[a-f0-9-]{36}$/);
   const addSection = section => ({ action: 'class.create', schoolId, classroom: { grade: 7, section } });
   const { id: unusedClassId } = await action(addSection('B'), 201);
   const deleteSection = classId => ({ action: 'class.delete', schoolId, classId });
   await expect('/api/owner', 403, { method: 'POST', body: deleteSection(unusedClassId) });
   await action({ ...deleteSection(unusedClassId), schoolId: 91 }, 404);
   await action(addSection('A'), 409);
   await action(deleteSection(unusedClassId));
   await action(deleteSection(unusedClassId), 404);
   const afterDelete = await verifyOwner(`/api/owner?school=${schoolId}`);
   assert.deepEqual(afterDelete.classrooms, []);
   const deletionHistory = afterDelete.history.filter(entry => entry.action === 'class.delete');
   assert.equal(deletionHistory.length, 1);
   assert.equal(deletionHistory[0].target, String(unusedClassId));
   assert.equal(JSON.parse(deletionHistory[0].metadata).name, '7B');

   for (const [grade] of primaryModules) {
     const { id } = await action({ action: 'class.create', schoolId, classroom: { grade, section: 'A' } }, 201);
     await action(deleteSection(id));
   }
   const { id: classId } = await action(addSection('A'), 201);
   const { id: legacyClassId } = await action({ ...addSection('A'), schoolId: 91 }, 201);
   await legacy.prepare("INSERT INTO students (school_id, class_name, roll_no, name, password_hash, status) VALUES (91, '7A', '01', 'Legacy Learner', 'fixture', 'suspended')").run();
   await action({ ...deleteSection(legacyClassId), schoolId: 91 }, 409);
   const invite = { action: 'teacher.invite', schoolId, name: 'Pilot Admin', email: 'pilot-admin@example.test', role: 'school_admin' };
   const first = await action(invite, 201);
   assert.equal(first.activation, 'queued');
   assert.equal('acceptUrl' in first, false);
   await action(invite, 409);
   await action({ ...invite, email: 'second-teacher@example.test' }, 409);
   const passwordForSchool = 'Pilot Test Only 2026!';
   const teacherLogin = { method: 'POST', body: { email: invite.email, password: passwordForSchool } };
   const schoolToken = async (targetEmail) => {
     const { data } = await expect('/__test/account-mail', 200);
     const message = data.find(message => message.to === targetEmail);
     assert.ok(message);
     assert.match(message.text, /https:\/\/school\.test\/activate-account#token=/);
     return message.text.match(/#token=([^\s]+)/)[1];
   };
   const setPassword = (token, extra = {}) => ({ method: 'POST', body: { token, password: passwordForSchool, ...extra } });
   await expect('/api/auth/teacher', 401, teacherLogin);
   await expect('/__test/account-mail?fail=plan', 200);
   const blocked = await verifyOwner(`/api/owner?school=${schoolId}`);
   assert.equal(blocked.staff[0].delivery, 'Blocked by email plan');
   await legacy.prepare('UPDATE school_account_activations SET next_attempt_at = 0 WHERE teacher_id = ?').bind(first.teacher.id).run();
   const teacherToken = await schoolToken(invite.email);
   await expect('/api/auth/activate-account', 400, setPassword(teacherToken, { schoolId: 91 }));
   await expect('/api/auth/activate-account', 200, setPassword(teacherToken));
   const teacher = session((await expect('/api/auth/teacher', 200, teacherLogin)).response);
   await expect('/api/owner', 403, { cookie: teacher });
   const curriculum = await expect('/api/admin/school', 200, { cookie: teacher });
   assert.deepEqual([...curriculum.data.grades].sort((a, b) => a - b), [3, 4, 5, 7]);
   await expect('/api/admin/school', 403, { method: 'PUT', cookie: teacher, body: { schoolName: 'Pilot School', grades: [7, 8], subjects: ['Cybersecurity'] } });

   const makeDraft = (cookie = teacher) => expect('/api/lms/assignments', 201, { method: 'POST', cookie, body: {
     title: 'Draft assessment', classId, moduleIds: [], totalMarks: 2, dueAt: Date.now() + 86400000,
     questions: [{ id: randomUUID(), prompt: 'How can you check if a message is safe?', topic: 'Phishing', type: 'text', options: [], marks: 2 }],
   } });
   const draft = await makeDraft();
   await action(deleteSection(classId), 409);
   await expect(`/api/lms/assignments/${draft.data.assignment.id}`, 200, { cookie: teacher });
   await legacy.prepare('DELETE FROM assignments WHERE id = ?').bind(draft.data.assignment.id).run();

   const importRoster = rollNo => request('/api/owner', { method: 'POST', cookie: owner, body: {
     action: 'students.import', schoolId, classId, students: [{ name: 'Pilot Learner', rollNo, email: 'pilot-learner@example.test' }],
   } });
   const imports = await Promise.all([importRoster('01'), importRoster('02')]);
   assert.deepEqual(imports.map(response => response.status).sort(), [201, 409]);
   const { students: [learner] } = await imports.find(response => response.ok).json();
   const replay = await importRoster(learner.rollNo);
   assert.equal(replay.status, 201);
   assert.deepEqual(await replay.json(), { students: [], skipped: 1 });
   await action(deleteSection(classId), 409);
   const initialStudentToken = await schoolToken('pilot-learner@example.test');
   await expect('/api/auth/activate-account', 400, { ...setPassword(initialStudentToken), body: { token: initialStudentToken, password: 'short' } });
   await expect('/api/auth/activate-account', 200, setPassword(initialStudentToken));
   const studentLogin = { method: 'POST', body: { school: schoolSlug, className: '7A', rollNo: learner.rollNo, password: passwordForSchool } };
   const student = session((await expect('/api/auth/student', 200, studentLogin)).response);
   const run = moduleId => ({ method: 'POST', cookie: student, body: { moduleId, rank: 'EXPLORER', drill: 30, recall: 50 } });
   await expect('/api/module-runs', 403, run(denied.id));

   await publish(1, { ...configuration, grant: { ...activeGrant, endsAt: Date.now() - 1000 } });
   await expect('/api/lms/progress', 401, { cookie: student });
   await expect('/api/auth/student', 403, studentLogin);
   await publish(2);
   await expect('/api/lms/progress', 401, { cookie: student });
   await expect('/api/auth/student', 200, studentLogin);
   school = await verifyOwner(`/api/owner?school=${schoolId}`);
   assert.equal(school.learners[0].id, learner.id);

   const { id: customerId } = await action({ action: 'customer.create', name: 'Individual Learner', email: 'individual@example.test' }, 201);
   await action({ action: 'customer.update', customerId, revision: 0, name: 'Individual Learner', grant: activeGrant });
   const activation = await action({ action: 'customer.activate', customerId });
   const activate = { method: 'POST', body: { action: 'activate', token: new URLSearchParams(new URL(activation.acceptUrl).hash.slice(1)).get('token'), password: 'IndividualTestOnly!2026' } };
   await expect('/api/auth/customer', 200, activate);
   await expect('/api/auth/customer', 400, activate);
   const individual = session((await expect('/api/auth/customer', 200, { method: 'POST', body: { action: 'login', email: 'individual@example.test', password: activate.body.password } })).response);
   await expect('/api/lms/progress', 200, { cookie: individual });
   await expect('/api/lms/assignments', 401, { cookie: individual });
   await expect('/api/owner', 403, { cookie: individual });
   const restoredTeacher = session((await expect('/api/auth/teacher', 200, teacherLogin)).response);
   const assignmentToDelete = (await makeDraft(restoredTeacher)).data.assignment.id;
   const demoProfile = { name: 'Demo prospect' };
   const { id: demoSchoolId } = await action({ action: 'school.create', profile: demoProfile, demo: true }, 201);
   assert.equal((await verifyOwner(`/api/owner?school=${demoSchoolId}`)).demo, true);
   assert.equal((await verifyOwner(`/api/owner?school=${schoolId}`)).demo, false);
   await action({ action: 'school.update', schoolId: demoSchoolId, revision: 0, profile: demoProfile,
     configuration: { ...configuration, teacherLimit: 2 },
   });
   const demoAdmin = { action: 'teacher.demo.create', schoolId: demoSchoolId, name: 'Demo Principal',
     email: 'demo-principal@example.test', role: 'school_admin', password: 'Demo-only test password 2026!' };
   await expect('/api/owner', 403, { method: 'POST', cookie: restoredTeacher, body: demoAdmin });
   await action({ ...demoAdmin, schoolId }, 403);
   await action({ ...demoAdmin, password: 'short' }, 400);
   const newAdmin = await action(demoAdmin, 201);
   assert.deepEqual(Object.keys(newAdmin), ['id']);
   await action(demoAdmin, 409);
   const demoTeacher = { ...demoAdmin, name: 'Demo Teacher', email: 'demo-teacher@example.test',
     role: 'teacher', password: 'Different demo password 2026!' };
   await action(demoTeacher, 201);
   await action({ ...demoTeacher, email: 'extra-demo@example.test' }, 409);
   const demoLogin = async ({ email, password, role }) => {
     const { data, response } = await expect('/api/auth/teacher', 200, { method: 'POST', body: { email, password } });
     assert.equal(data.teacher.role, role);
     return session(response);
   };
   const demoAdminCookie = await demoLogin(demoAdmin);
   const demoTeacherCookie = await demoLogin(demoTeacher);
   assert.equal((await expect('/api/admin/school', 200, { cookie: demoAdminCookie })).data.schoolName, demoProfile.name);
   await expect('/api/admin/school', 403, { cookie: demoTeacherCookie });
   assert.equal(await legacy.prepare('SELECT id FROM school_account_activations WHERE school_id = ?').bind(demoSchoolId).first(), null);
   const demoSchool = await verifyOwner(`/api/owner?school=${demoSchoolId}`);
   assert.ok(demoSchool.history.some(entry => entry.action === 'teacher.demo.create' && entry.target === String(newAdmin.id)));
   assert.equal(JSON.stringify(demoSchool).includes(demoAdmin.password), false);
   assert.equal(JSON.stringify(demoSchool).includes(demoTeacher.password), false);

   const removeSchool = { action: 'school.delete', schoolId, confirmedName: profile.name };
   await expect('/api/owner', 403, { method: 'POST', cookie: restoredTeacher, body: removeSchool });
   await action({ ...removeSchool, confirmedName: 'Existing School' }, 400);
   await action(removeSchool);
   assert.equal(await legacy.prepare('SELECT id FROM assignments WHERE id = ?').bind(assignmentToDelete).first(), null);
   await expect(`/api/owner?school=${schoolId}`, 404, { cookie: owner });
   await expect('/api/auth/student', 401, studentLogin);
   await expect('/api/auth/teacher', 401, teacherLogin);
   assert.ok((await verifyOwner('/api/owner?school=91')).classrooms.some(room => room.id === legacyClassId));
   const deleted = (await verifyOwner('/api/owner')).history.find(entry => entry.action === 'school.delete');
   assert.deepEqual(JSON.parse(deleted.metadata), { name: profile.name, slug: schoolSlug });
   assert.equal(deleted.target, String(schoolId));
   await expect('/api/owner/auth', 200, authenticate({ action: 'sign-out' }, owner));
   await expect('/api/owner', 403, { cookie: owner });
 } finally { await mf.dispose(); }
});
