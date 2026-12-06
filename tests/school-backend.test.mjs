import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { hashPassword } from '../app/lib/password.ts';
import { SAMPLE_STUDENTS, SAMPLE_TEACHERS } from '../app/lib/sample-school.ts';

// Exercise real handlers, migrations and D1 transactions in an isolated Worker.
// No fixture endpoint ships with the app, and no persistent database is opened.
const root = fileURLToPath(new URL('../', import.meta.url));
const routes = [
  ['/api/auth/teacher', 'auth/teacher'], ['/api/auth/student', 'auth/student'],
  ['/api/admin/school', 'admin/school'], ['/api/admin/classes', 'admin/classes'],
  ['/api/students', 'students'], ['/api/schools', 'schools'], ['/api/chat', 'chat'],
  ['/api/lms/assignments', 'lms/assignments'], ['/api/lms/inbox', 'lms/inbox'],
  ['/api/lms/marks', 'lms/marks'], ['/api/lms/progress', 'lms/progress'],
  ['/api/activity', 'activity'], ['/api/module-runs', 'module-runs'],
  ['/api/academy', 'academy'], ['/api/analytics', 'analytics']
];
const dynamic = [
  ['^/api/lms/assignments/(\\d+)$', 'lms/assignments/[id]', ['id']],
  ['^/api/lms/inbox/(\\d+)$', 'lms/inbox/[id]', ['id']],
  ['^/api/lms/students/(\\d+)$', 'lms/students/[id]', ['id']],
  ['^/api/lms/assignments/(\\d+)/submissions/(\\d+)$', 'lms/assignments/[id]/submissions/[studentId]', ['id', 'studentId']],
  ['^/api/students/(\\d+)/reset$', 'students/[id]/reset', ['id']],
];
const imports = [...routes, ...dynamic].map(([,path], i) => `import * as route${i} from './app/api/${path}/route.ts';`).join('\n');
const entry = `${imports}
export default { async fetch(request) {
 const path = new URL(request.url).pathname;
 const exact = [${routes.map(([path],i) => `[${JSON.stringify(path)}, route${i}]`).join(',')}].find(([key]) => key === path);
 let handler = exact?.[1]; let params = {};
 ${dynamic.map(([pattern,,keys],i) => `{ const match = path.match(new RegExp(${JSON.stringify(pattern)})); if (match) { handler = route${routes.length+i}; params = ${JSON.stringify(keys)}.reduce((p,k,n) => ({...p,[k]:match[n+1]}),{}); } }`).join('\n')}
 return handler?.[request.method] ? handler[request.method](request, { params: Promise.resolve(params) }) : new Response('Not found', {status:404});
}};`;
const bundle = await build({ stdin: { contents: entry, resolveDir: root }, bundle: true, write: false, format: 'esm', platform: 'neutral', conditions: ['workerd', 'worker'], external: ['cloudflare:workers', 'node:*'], define: { 'process.env.NODE_ENV': '"development"' }, plugins: [{ name: 'sql', setup(builder) { builder.onResolve({filter:/\.sql\?raw$/}, args => ({path:fileURLToPath(new URL(args.path.replace('?raw',''), `file://${args.resolveDir}/`)),namespace:'sql'})); builder.onLoad({filter:/.*/,namespace:'sql'}, async args => ({contents:await readFile(args.path,'utf8'),loader:'text'})); } }] });

test('school isolation, assignments, grading, marks and curriculum enforcement', async t => {
 // Miniflare 5 (shipped by current wrangler) takes a new options shape; convert the classic one.
 const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'] }));
 const request = (path, cookie, method='GET', body) => mf.dispatchFetch('http://school.test'+path,{method, headers:{...(cookie?{cookie}:{}),...(body?{'content-type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 const json = async (path, cookie, method='GET', body, status=200) => { const r = await request(path,cookie,method,body); const p = await r.json(); assert.equal(r.status,status,JSON.stringify(p)); return p; };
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
  const issued=await json('/api/students',admin,'POST',{className:'9Q',students:[{rollNo:'91',name:'Class Nine History Learner'}]},201);
  const ninthLearner=issued.students[0];
  const ninthCookie=await login('student',{school:'dps-rkp',className:'9Q',rollNo:'91',password:ninthLearner.accessCode});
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
  const issued=await json('/api/students',admin,'POST',{className:'10Q',students:[{rollNo:'101',name:'Class Ten History Learner'}]},201);
  const tenthLearner=issued.students[0];
  const tenthCookie=await login('student',{school:'dps-rkp',className:'10Q',rollNo:'101',password:tenthLearner.accessCode});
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
  const roster=Array.from({length:120},(_,i)=>({rollNo:`R${String(i).padStart(11,'0')}`,name:`Bulk learner ${i}`}));
  const {students:issued}=await json('/api/students',admin,'POST',{className:'7A',students:roster},201);
  assert.equal(issued.length,120);
  assert.equal((await json('/api/academy',admin)).students.filter(s=>s.name.startsWith('Bulk learner')).length,120,'roster beyond 100 students');
  assert.ok((await json('/api/analytics',admin)).students.length>120);
  await json('/api/lms/assignments',admin);
  await json('/api/lms/marks',admin);
  // Reset: the random part survives a long roll, and earlier sessions end.
  const target=issued[0];
  const before=await login('student',{school:'dps-rkp',className:'7A',rollNo:target.rollNo,password:target.accessCode});
  assert.equal((await request('/api/lms/progress',before)).status,200);
  const codes=new Set();
  for(let i=0;i<3;i++) codes.add((await json(`/api/students/${target.id}/reset`,admin,'POST',{})).student.accessCode);
  assert.equal(codes.size,3,'reset codes are random');
  for(const code of codes) assert.equal(code.length,12);
  assert.equal((await request('/api/lms/progress',before)).status,401,'reset revokes existing sessions');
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
 await t.test('school curriculum changes take effect on APIs immediately',async()=>{
  const settings=await json('/api/admin/school',admin);
  await json('/api/admin/school',admin,'PUT',{schoolName:settings.schoolName,grades:[6],subjects:['Cybersecurity']});
  assert.equal((await json('/api/lms/assignments',admin)).classes.length,0);
  assert.equal((await request('/api/activity',student,'POST',{moduleId:chapter.id,type:'module_started',payload:{}})).status,403);
  assert.equal((await request('/api/module-runs',student,'POST',{moduleId:chapter.id})).status,403);
  assert.equal((await request(`/api/lms/inbox/${assignment.id}`,student)).status,403);
  assert.equal((await json('/api/lms/inbox',student)).assignments.length,0);
  assert.equal((await request('/api/admin/classes',admin,'POST',{grade:7,section:'X'})).status,400);
  assert.equal((await request('/api/students',admin,'POST',{className:'7A',students:[{rollNo:'90',name:'New learner'}]})).status,400);
  await json('/api/admin/school',admin,'PUT',{schoolName:settings.schoolName,grades:settings.grades,subjects:settings.subjects});
  assert.equal((await json('/api/lms/assignments',other)).classes.length,1);
 });
 await t.test('malformed cookies fail closed and validation rejects mismatched marks',async()=>{
  assert.equal((await request('/api/lms/assignments','cybersuraksha_session=%')).status,401);
  assert.equal((await request('/api/lms/assignments',admin,'POST',{...body,totalMarks:100})).status,400);
 });
 } finally { await mf.dispose(); }
});
