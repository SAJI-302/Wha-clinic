const express = require("express");
const helmet = require("helmet");
const compression = require("compression");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Redis } = require("@upstash/redis");
const path = require("path");

const app = express();
app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use(express.json({ limit: "40kb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/api", rateLimit({ windowMs: 60 * 1000, limit: 1000, standardHeaders: true, legacyHeaders: false }));

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
if (!JWT_SECRET || !redisUrl || !redisToken) {
  console.error("Missing JWT_SECRET or Upstash REST credentials. Set them in Render Environment.");
  process.exit(1);
}
const redis = new Redis({ url: redisUrl, token: redisToken });
const K = {
  users: "wc:users", doctors: "wc:doctors", services: "wc:services",
  settings: "wc:settings", patients: "wc:patients", appointments: "wc:appointments",
  tokenCounters: "wc:counters"
};
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Karachi" });
const safe = (s, n=100) => String(s || "").trim().slice(0, n);
const money = n => Math.max(0, Number(n) || 0);

async function seed() {
  let doctors = await redis.get(K.doctors);
  if (!doctors) {
    doctors = [
      { id:"wahab", name:"Dr. Wahab", specialty:"Children Specialist", fee:2500, hours:"4:00 PM onwards", active:true },
      { id:"miral", name:"Dr. Miral", specialty:"Gynaecologist", fee:2500, hours:"Available 24 hours", active:true }
    ];
    await redis.set(K.doctors, doctors);
  }
  let services = await redis.get(K.services);
  if (!services) await redis.set(K.services, ["Children Specialist", "Gynaecologist", "Chest Specialist", "ENT Specialist"]);
  let settings = await redis.get(K.settings);
  if (!settings) await redis.set(K.settings, { clinicName:"Wahab Clinic", address:"", phone:"", wahabClosingTime:"To be updated", currency:"PKR" });

  let users = await redis.get(K.users) || [];
  const defaults = [
    { username: safe(process.env.ADMIN_USERNAME || "admin",40), password: process.env.ADMIN_PASSWORD, role:"admin", name:"Clinic Admin" },
    { username: safe(process.env.RECEPTION_USERNAME || "reception",40), password: process.env.RECEPTION_PASSWORD, role:"reception", name:"Reception" },
    { username:"wahab", password:process.env.DOCTOR_WAHAB_PASSWORD, role:"doctor", doctorId:"wahab", name:"Dr. Wahab" },
    { username:"miral", password:process.env.DOCTOR_MIRAL_PASSWORD, role:"doctor", doctorId:"miral", name:"Dr. Miral" }
  ];
  for (const u of defaults) {
    if (!u.password) continue;
    if (!users.some(x => x.username === u.username)) {
      users.push({ ...u, passwordHash: await bcrypt.hash(u.password, 12) });
    }
  }
  await redis.set(K.users, users);
}
function auth(req,res,next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i,"");
  try { req.user = jwt.verify(token, JWT_SECRET); next(); }
  catch { res.status(401).json({ error:"Please sign in again." }); }
}
function allow(...roles) { return (req,res,next) => roles.includes(req.user.role) ? next() : res.status(403).json({error:"Access denied."}); }
async function get(key, fallback) { const v = await redis.get(key); return v == null ? fallback : v; }
async function list(key) { return await get(key, []); }
async function save(key, val) { await redis.set(key, val); return val; }

// one change at a time so no token record is lost
let chain = Promise.resolve();
const locked = fn => (req,res) => { chain = chain.then(() => fn(req,res)).catch(e => { console.error(e); if(!res.headersSent) res.status(500).json({error:"Server error. Please try again."}); }); };
process.on("unhandledRejection", e => console.error("Unhandled", e));

const full = async doctor => doctor.limit>0 && (await list(K.appointments)).filter(a=>a.date===today()&&a.doctorId===doctor.id&&a.status!=="Cancelled").length>=doctor.limit;

app.get("/api/health", (req,res) => res.json({ ok:true, service:"Wahab Clinic" }));
app.post("/api/login", async (req,res) => {
  const username = safe(req.body.username,40), password = String(req.body.password || "");
  const users = await list(K.users);
  const user = users.find(u => u.username === username);
  if (!user || !(await bcrypt.compare(password, user.passwordHash))) return res.status(401).json({error:"Incorrect username or password."});
  const token = jwt.sign({ username:user.username, role:user.role, name:user.name, doctorId:user.doctorId || null }, JWT_SECRET, {expiresIn:"12h"});
  res.json({ token, user:{ username:user.username, role:user.role, name:user.name, doctorId:user.doctorId || null } });
});
app.get("/api/public", async (req,res) => res.json({ doctors:(await list(K.doctors)).filter(d=>d.active), services:await list(K.services), settings:await get(K.settings,{clinicName:"Wahab Clinic"}) }));
app.post("/api/book", locked(async (req,res) => {
  const name=safe(req.body.name,80), phone=safe(req.body.phone,30), doctorId=safe(req.body.doctorId,30);
  if (!name || !phone || !doctorId) return res.status(400).json({error:"Name, phone and doctor are required."});
  const doctors=await list(K.doctors), doctor=doctors.find(d=>d.id===doctorId && d.active);
  if (!doctor) return res.status(400).json({error:"Selected doctor is unavailable."});
  if (digits(phone).length<10) return res.status(400).json({error:"Please enter your full mobile number."});
  const old=(await list(K.appointments)).find(a=>a.date===today()&&a.doctorId===doctorId&&["Waiting","In Progress"].includes(a.status)&&digits(a.phone)===digits(phone)&&a.name.toLowerCase()===name.toLowerCase());
  if (old) return res.json({ appointment:old });
  if (await full(doctor)) return res.status(409).json({error:"All tokens for today are booked."});
  const day=today(), counterKey=`${K.tokenCounters}:${day}:${doctorId}`;
  const number=await redis.incr(counterKey);
  const prefix=doctorId==="wahab"?"W":"M";
  const appointment={ id:`${day}-${doctorId}-${number}`, date:day, name, phone, doctorId, doctorName:doctor.name, token:`${prefix}-${String(number).padStart(3,"0")}`, fee:money(doctor.fee), status:"Waiting", payment:"Pending", createdAt:new Date().toISOString(), source:"Online", txn:safe(req.body.txn,40) };
  const all=await list(K.appointments); all.push(appointment); await save(K.appointments,all);
  res.json({ appointment, queue:all.filter(a=>a.date===day && a.doctorId===doctorId && a.status==="Waiting").length });
}));
const digits = p => String(p||"").replace(/\D/g,"").slice(-10);
// patient login: only today's tokens for this number
app.post("/api/my", rateLimit({ windowMs: 60*1000, limit: 120 }), async (req,res) => {
  try {
    const phone=digits(req.body.phone);
    if(phone.length<10) return res.status(400).json({error:"Please enter your full mobile number."});
    const rows=(await list(K.appointments)).filter(a=>a.date===today() && a.status!=="Cancelled" && digits(a.phone)===phone);
    res.json({ tickets:rows.map(a=>({token:a.token,name:a.name,doctorId:a.doctorId})) });
  } catch(e) { console.error(e); res.status(500).json({error:"Please try again."}); }
});
app.get("/api/queue/:doctorId", async (req,res) => {
  try {
    const day=today(), doctorId=safe(req.params.doctorId,30), mine=safe(req.query.my,12);
    const rows=(await list(K.appointments)).filter(a=>a.date===day && a.doctorId===doctorId && a.status!=="Cancelled");
    const waiting=rows.filter(a=>a.status==="Waiting").sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
    const me=rows.find(a=>a.token===mine);
    res.json({ total:rows.length, done:rows.filter(a=>a.status==="Completed").length, waiting:waiting.length,
      current:rows.filter(a=>a.status==="In Progress").map(a=>a.token), next:waiting[0]?.token || null,
      mine: me ? { status:me.status, ahead:Math.max(0,waiting.indexOf(me)) } : null });
  } catch(e) { console.error(e); res.status(500).json({error:"Queue unavailable."}); }
});
app.post("/api/next/:doctorId", auth, allow("admin","reception","doctor"), locked(async (req,res) => {
  const doctorId=safe(req.params.doctorId,30), day=today();
  if(req.user.role==="doctor" && req.user.doctorId!==doctorId) return res.status(403).json({error:"Access denied."});
  const all=await list(K.appointments), mine=all.filter(a=>a.date===day && a.doctorId===doctorId);
  mine.filter(a=>a.status==="In Progress").forEach(a=>a.status="Completed");
  const next=mine.filter(a=>a.status==="Waiting").sort((a,b)=>a.createdAt.localeCompare(b.createdAt))[0];
  if(next) next.status="In Progress";
  await save(K.appointments,all); res.json({ token: next ? next.token : null });
}));
app.get("/api/dashboard", auth, allow("admin","reception","doctor"), async (req,res) => {
  const [appointments,doctors,services,settings]=await Promise.all([list(K.appointments),list(K.doctors),list(K.services),get(K.settings,{clinicName:"Wahab Clinic"})]);
  const visible=req.user.role==="doctor" ? appointments.filter(a=>a.doctorId===req.user.doctorId) : appointments;
  const day=today(), todays=visible.filter(a=>a.date===day);
  const paid=todays.filter(a=>a.payment==="Paid").reduce((s,a)=>s+money(a.fee),0);
  res.json({ user:req.user, appointments:visible.sort((a,b)=>b.createdAt.localeCompare(a.createdAt)), doctors, services, settings, stats:{today:todays.length, waiting:todays.filter(a=>a.status==="Waiting").length, completed:todays.filter(a=>a.status==="Completed").length, income:paid} });
});
app.post("/api/walkin", auth, allow("admin","reception"), locked(async (req,res) => {
  const name=safe(req.body.name,80), phone=safe(req.body.phone,30), doctorId=safe(req.body.doctorId,30);
  if(!name||!phone||!doctorId) return res.status(400).json({error:"Complete all fields."});
  const doctors=await list(K.doctors), doctor=doctors.find(d=>d.id===doctorId&&d.active);
  if(!doctor) return res.status(400).json({error:"Doctor unavailable."});
  if (await full(doctor)) return res.status(409).json({error:"All tokens for today are booked."});
  const number=await redis.incr(`${K.tokenCounters}:${today()}:${doctorId}`);
  const token=`${doctorId==="wahab"?"W":"M"}-${String(number).padStart(3,"0")}`;
  const a={id:`${today()}-${doctorId}-${number}`,date:today(),name,phone,doctorId,doctorName:doctor.name,token,fee:money(doctor.fee),status:"Waiting",payment:"Pending",createdAt:new Date().toISOString(),source:"Walk-in"};
  const all=await list(K.appointments); all.push(a); await save(K.appointments,all); res.json({appointment:a});
}));
app.patch("/api/appointment/:id", auth, allow("admin","reception","doctor"), locked(async (req,res) => {
  const all=await list(K.appointments), idx=all.findIndex(a=>a.id===req.params.id);
  if(idx<0) return res.status(404).json({error:"Appointment not found."});
  const a=all[idx];
  if(req.user.role==="doctor" && a.doctorId!==req.user.doctorId) return res.status(403).json({error:"Access denied."});
  const status=["Waiting","In Progress","Completed","Cancelled"].includes(req.body.status)?req.body.status:null;
  const payment=["Pending","Paid"].includes(req.body.payment)?req.body.payment:null;
  if(status) a.status=status; if(payment) a.payment=payment;
  await save(K.appointments,all); res.json({appointment:a});
}));
app.put("/api/doctors", auth, allow("admin"), async (req,res) => {
  const doctors=Array.isArray(req.body.doctors)?req.body.doctors:[]; 
  const cleaned=doctors.slice(0,30).map((d,i)=>({id:safe(d.id,30)||`doctor-${i+1}`,name:safe(d.name,80),specialty:safe(d.specialty,80),fee:money(d.fee),hours:safe(d.hours,80),jazzcash:safe(d.jazzcash,30),jazzTitle:safe(d.jazzTitle,60),bank:safe(d.bank,60),account:safe(d.account,40),bankTitle:safe(d.bankTitle,60),limit:Math.floor(money(d.limit)),active:d.active!==false})).filter(d=>d.name&&d.specialty);
  await save(K.doctors,cleaned); res.json({doctors:cleaned});
});
app.put("/api/services", auth, allow("admin"), async (req,res) => {
  const services=[...new Set((Array.isArray(req.body.services)?req.body.services:[]).map(s=>safe(s,80)).filter(Boolean))].slice(0,50);
  await save(K.services,services); res.json({services});
});
app.put("/api/settings", auth, allow("admin"), async (req,res) => {
  const old=await get(K.settings,{}), s={...old,clinicName:safe(req.body.clinicName,100)||"Wahab Clinic",address:safe(req.body.address,180),phone:safe(req.body.phone,30),wahabClosingTime:safe(req.body.wahabClosingTime,50)||"To be updated"};
  await save(K.settings,s); res.json({settings:s});
});
app.get("/api/reports", auth, allow("admin"), async (req,res) => {
  const all=await list(K.appointments);
  const from=safe(req.query.from,10)||today(), to=safe(req.query.to,10)||today();
  const rows=all.filter(a=>a.date>=from&&a.date<=to);
  const paid=rows.filter(a=>a.payment==="Paid").reduce((s,a)=>s+money(a.fee),0);
  res.json({from,to,total:rows.length,paid,pending:rows.filter(a=>a.payment==="Pending").reduce((s,a)=>s+money(a.fee),0),byDoctor:(await list(K.doctors)).map(d=>({doctor:d.name,patients:rows.filter(a=>a.doctorId===d.id).length,income:rows.filter(a=>a.doctorId===d.id&&a.payment==="Paid").reduce((s,a)=>s+money(a.fee),0)}))});
});
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
seed().then(()=>app.listen(PORT,()=>console.log(`Wahab Clinic running on ${PORT}`))).catch(e=>{console.error("Startup failed",e);process.exit(1);});
