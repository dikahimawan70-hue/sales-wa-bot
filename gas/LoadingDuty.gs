// Separate sheet preserves deposit records and retains one row per duty date.
const DUTY_NAMES = ["Satria", "Masruri", "Marlinto", "Yayan"];
const DUTY_HEADERS = ["date","sales_id","name","status","confirmed_at","final_at","slots","followup","stopped_by","changes","message_ids"];
function dutySheet() {
  let s = getSheetIfExists("Loading_Duty");
  if (!s) {
    s = SpreadsheetApp.getActiveSpreadsheet().insertSheet("Loading_Duty");
    s.getRange(1,1,1,DUTY_HEADERS.length).setValues([DUTY_HEADERS]);
  }
  const h = readSheet(s).headers;
  if (DUTY_HEADERS.some(k=>h.indexOf(k)<0)) throw new Error("Kolom Loading_Duty tidak lengkap.");
  return s;
}
function dutyPeople() {
  const sales = getActiveSales();
  return DUTY_NAMES.map(name=>{
    const matches=sales.filter(p=>p.nama.toLowerCase()===name.toLowerCase());
    if(matches.length!==1) throw new Error("Petugas piket belum terdaftar unik dan aktif: "+name);
    return {id:matches[0].sales_id,name:matches[0].nama,phone:matches[0].nomor_wa};
  });
}
function dutyDay(d) { return new Date(d+"T00:00:00Z").getUTCDay(); }
function dutyIndex(d,anchor) {
  const days=Math.round((new Date(d+"T00:00:00Z")-new Date(anchor+"T00:00:00Z"))/86400000);
  const weeks=Math.floor(days/7), rem=((days%7)+7)%7;
  return ((weeks*6+Math.min(rem,6))%4+4)%4;
}
function dutyAnchor(today) {
  let anchor=readSetting("LOADING_DUTY_ANCHOR");
  if (!anchor) {
    anchor=addDays(today,-((dutyDay(today)+6)%7));
    writeSetting("LOADING_DUTY_ANCHOR",anchor,"Senin awal rotasi piket loading, Satria");
  }
  anchor=rowDate(anchor);
  validDate(anchor);
  if(dutyDay(anchor)!==1) throw new Error("Anchor piket harus hari Senin.");
  return anchor;
}
function dutyRead(s) {
  const t=readSheet(s);
  return t.rows.map(r=>({row:r.rowNumber,...r,date:rowDate(r.date)})).filter(r=>r.date);
}
function dutyGet(s,rows,date,people,anchor) {
  let r=rows.find(x=>x.date===date);
  if(r) return r;
  if(dutyDay(date)===0) return null;
  const p=people[dutyIndex(date,anchor)];
  appendObject(s,{date,sales_id:p.id,name:p.name,status:"SCHEDULED",slots:"{}",followup:"",changes:"[]",message_ids:"[]"});
  r=dutyRead(s).find(x=>x.date===date); rows.push(r); return r;
}
function dutyJson(v,fallback) { try { return JSON.parse(v || JSON.stringify(fallback)); } catch(e) { throw new Error("Riwayat piket tidak valid."); } }
function dutySave(s,r,updates) { setRowValues(s,readSheet(s).headers,r.row,updates); Object.assign(r,updates); }
function dutyContext() {
  const s=dutySheet(), today=todayJakarta(), people=dutyPeople(), anchor=dutyAnchor(today);
  return {s,today,people,anchor,rows:dutyRead(s)};
}
function listDuty(body) {
  getActor(body.actor_phone,["SUPERVISOR"]);
  return withLock(()=>{
    const c=dutyContext(), days=[];
    for(let i=0;i<8;i++) {
      const date=addDays(c.today,i); if(dutyDay(date)===0) continue;
      const r=dutyGet(c.s,c.rows,date,c.people,c.anchor);
      days.push({date,name:r.name,status:r.status});
    }
    return {days,people:c.people};
  });
}
function confirmDuty(body) {
  return withLock(()=>{
    const actor=getActor(body.actor_phone,["SALES","SUPERVISOR"]), id=cleanMessageId(body.message_id);
    const c=dutyContext();
    // A previous unconfirmed duty remains eligible until its next workday at 07:00.
    const clock=Utilities.formatDate(new Date(),TIME_ZONE,"HH:mm");
    let prev=addDays(c.today,-1); if(dutyDay(prev)===0) prev=addDays(prev,-1);
    let r=c.rows.find(x=>x.date===prev && x.status==="PENDING_CONFIRMATION" && clock<"07:00");
    if(!r) r=dutyGet(c.s,c.rows,c.today,c.people,c.anchor);
    if(!r || r.sales_id!==actor.sales_id || ["CONFIRMED","BELUM KONFIRMASI"].includes(r.status)) return {confirmed:false};
    if(c.rows.some(x=>dutyJson(x.message_ids,[]).includes(id))) return {confirmed:false};
    dutySave(c.s,r,{status:"CONFIRMED",confirmed_at:new Date(),message_ids:JSON.stringify(dutyJson(r.message_ids,[]).concat(id))});
    return {confirmed:true};
  });
}
function changeDuty(body) {
  return withLock(()=>{
    const actor=getActor(body.actor_phone,["SUPERVISOR"]), id=cleanMessageId(body.message_id);
    const c=dutyContext(), date=validDate(body.date);
    if(date<c.today || dutyDay(date)===0) throw new Error("Tanggal piket tidak dapat diubah.");
    const p=c.people.find(x=>x.id===body.sales_id);
    if(!p) throw new Error("Petugas tidak aktif.");
    const r=dutyGet(c.s,c.rows,date,c.people,c.anchor);
    const changes=dutyJson(r.changes,[]);
    if(changes.some(x=>x.message_id===id)) return {};
    if(r.status!=="SCHEDULED" || Object.keys(dutyJson(r.slots,{})).length) throw new Error("Piket yang sudah berjalan tidak dapat diganti.");
    changes.push({old_id:r.sales_id,old_name:r.name,new_id:p.id,new_name:p.name,date,at:new Date().toISOString(),actor:actor.nomor_wa,message_id:id});
    dutySave(c.s,r,{sales_id:p.id,name:p.name,changes:JSON.stringify(changes)});
    return {};
  });
}
function stopDuty(body) {
  return withLock(()=>{
    const actor=getActor(body.actor_phone,["SUPERVISOR"]), id=cleanMessageId(body.message_id);
    const c=dutyContext(), r=dutyGet(c.s,c.rows,c.today,c.people,c.anchor);
    if(!r) return {};
    const changes=dutyJson(r.changes,[]);
    if(!changes.some(x=>x.message_id===id)) changes.push({type:"STOP",actor:actor.nomor_wa,at:new Date().toISOString(),message_id:id});
    dutySave(c.s,r,{stopped_by:actor.nomor_wa,changes:JSON.stringify(changes)});
    return {};
  });
}
function tickDuty(body) {
  return withLock(()=>{
    const c=dutyContext(), clock=Utilities.formatDate(new Date(),TIME_ZONE,"HH:mm"), jobs=[];
    // Finalize existing overdue records without replaying missed messages.
    for(const previous of c.rows) {
      if(["CONFIRMED","BELUM KONFIRMASI"].includes(previous.status) || previous.date>=c.today) continue;
      let due=addDays(previous.date,1); if(dutyDay(due)===0) due=addDays(due,1);
      if(due>c.today || (due===c.today && clock<"07:00")) continue;
      const send=due===c.today && clock==="07:00" && !previous.stopped_by && !previous.followup;
      dutySave(c.s,previous,{status:"BELUM KONFIRMASI",final_at:new Date(),followup:send?"CLAIMED":"SKIPPED"});
      if(send) jobs.push({date:previous.date,name:previous.name,kind:"followup",slot:"followup"});
    }
    if(dutyDay(c.today)===0) return {jobs};
    dutyGet(c.s,c.rows,c.today,c.people,c.anchor);
    if(clock<"14:15") return {jobs};
    const r=dutyGet(c.s,c.rows,c.today,c.people,c.anchor);
    if(r.status==="CONFIRMED" || r.stopped_by) return {jobs};
    if(clock>="17:00" && r.status==="SCHEDULED") dutySave(c.s,r,{status:"PENDING_CONFIRMATION"});
    if(clock>"17:00") return {jobs};
    const minute=Number(clock.slice(0,2))*60+Number(clock.slice(3));
    const slot=String(855+Math.floor((minute-855)/15)*15);
    const slots=dutyJson(r.slots,{});
    // Only the current slot is eligible. A durable claim prevents duplicate sends.
    if(!slots[slot]) {
      slots[slot]={status:"CLAIMED",at:new Date().toISOString(),message_id:cleanMessageId(body.outbound_message_id)};
      dutySave(c.s,r,{slots:JSON.stringify(slots)});
      jobs.push({date:c.today,name:r.name,kind:"reminder",slot,message_id:body.outbound_message_id});
    }
    return {jobs};
  });
}
function finishDuty(body) {
  return withLock(()=>{
    const s=dutySheet(), r=dutyRead(s).find(x=>x.date===validDate(body.date));
    if(!r) return {};
    if(body.slot==="followup") dutySave(s,r,{followup:body.success?"SENT":"FAILED"});
    else {
      const slots=dutyJson(r.slots,{});
      if(slots[body.slot]) { slots[body.slot].status=body.success?"SENT":"FAILED"; dutySave(s,r,{slots:JSON.stringify(slots)}); }
    }
    return {};
  });
}
