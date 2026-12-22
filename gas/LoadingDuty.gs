// Separate sheet preserves deposit records and retains one row per duty date.
const DUTY_NAMES = ["Satria", "Masruri", "Marlinto", "Yayan"];
const DUTY_HEADERS = ["date","sales_id","name","status","confirmed_at","final_at","slots","followup","stopped_by","changes","message_ids"];
function dutySheet() {
  let s = getSheetIfExists("Loading_Duty");
  if (!s) {
    s = getDatabaseSpreadsheet().insertSheet("Loading_Duty");
    s.getRange(1,1,1,DUTY_HEADERS.length).setValues([DUTY_HEADERS]);
  }
  const h = readSheet(s).headers;
  if (DUTY_HEADERS.some(k=>h.indexOf(k)<0)) throw new Error("Kolom Loading_Duty tidak lengkap.");
  return s;
}
function dutyPeople() {
  const sales = getSalesDirectory(false);
  const active = getActiveSales();
  return DUTY_NAMES.map(name=>{
    const matches=sales.filter(p=>p.nama.toLowerCase()===name.toLowerCase());
    if(matches.length>1) throw new Error("Nama petugas piket tidak unik: "+name);
    const person=matches[0];
    return {id:person ? person.sales_id : "",name:person ? person.nama : name,
      phone:person ? person.nomor_wa : "",active:!!person && active.some(p=>p.sales_id===person.sales_id)};
  });
}
function dutyDay(d) { return new Date(d+"T00:00:00Z").getUTCDay(); }
function dutyIndex(d,anchor) {
  return ((dutyOrdinal(d,anchor)%4)+4)%4;
}
function dutyOrdinal(d,anchor) {
  const days=Math.round((new Date(d+"T00:00:00Z")-new Date(anchor+"T00:00:00Z"))/86400000);
  const weeks=Math.floor(days/7), rem=((days%7)+7)%7;
  return weeks*6+Math.min(rem,6);
}
function dutyNextDay(date) {
  let next=addDays(date,1); if(dutyDay(next)===0) next=addDays(next,1); return next;
}
function dutyPersonAt(date,anchor,people,rows) {
  let base=anchor, start=0;
  const events=[];
  rows.forEach(r=>dutyJson(r.changes,[]).forEach(c=>{
    if(c.type==="TIDAK_HADIR" && c.moved_to<=date) events.push(c);
  }));
  if(events.length) {
    const event=events.sort((a,b)=>a.at.localeCompare(b.at)).at(-1);
    if(date===event.moved_to) {
      const moved=people.find(p=>p.id===event.old_id && p.active);
      if(moved) return moved;
    }
    base=event.resume_date; start=event.resume_index;
    // Preserve later manual assignments and advance the queue from the actual person.
    let cursor=base, previous=event.old_id, selected=null;
    const queue=people.slice(start).concat(people.slice(0,start)).filter(p=>p.active);
    const manualAt=d=>{
      const row=rows.find(r=>r.date===d);
      const change=row && dutyJson(row.changes,[]).filter(c=>!c.type && c.old_id && c.new_id).at(-1);
      return change ? people.find(p=>p.id===change.new_id && p.active) : null;
    };
    while(cursor<=date) {
      const manual=manualAt(cursor), nextManual=manualAt(dutyNextDay(cursor));
      selected=manual;
      if(!selected) {
        selected=queue.find(p=>p.id!==previous && p.id!==nextManual?.id) || queue.find(p=>p.id!==previous) || queue[0];
      }
      if(!selected) throw new Error("Tidak ada petugas piket aktif.");
      const position=queue.findIndex(p=>p.id===selected.id);
      if(position>=0) queue.push(...queue.splice(position,1));
      previous=selected.id;
      cursor=dutyNextDay(cursor);
    }
    if(selected) return selected;
  }
  const ordered=people.slice(start).concat(people.slice(0,start)).filter(p=>p.active);
  if(!ordered.length) throw new Error("Tidak ada petugas piket aktif.");
  const offset=dutyOrdinal(date,base);
  return ordered[((offset%ordered.length)+ordered.length)%ordered.length];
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
  return t.rows.map(r=>({row:r.rowNumber,...r,date:rowDate(r.date),sales_id:dutyId(r.sales_id)})).filter(r=>r.date);
}
function dutyGet(s,rows,date,people,anchor) {
  let r=rows.find(x=>x.date===date);
  if(r) return r;
  if(dutyDay(date)===0) return null;
  const p=dutyPersonAt(date,anchor,people,rows);
  appendObject(s,{date,sales_id:p.id,name:p.name,status:"SCHEDULED",slots:"{}",followup:"",changes:"[]",message_ids:"[]"});
  r=dutyRead(s).find(x=>x.date===date); rows.push(r); return r;
}
function dutyJson(v,fallback) { try { return JSON.parse(v || JSON.stringify(fallback)); } catch(e) { throw new Error("Riwayat piket tidak valid."); } }
function dutyId(value) { return value === null || value === undefined ? "" : String(value).trim(); }
function dutySave(s,r,updates) { setRowValues(s,readSheet(s).headers,r.row,updates); Object.assign(r,updates); }
function dutyContext() {
  const s=dutySheet(), today=todayJakarta(), people=dutyPeople(), anchor=dutyAnchor(today);
  const rows=dutyRead(s);
  dutyReconcile(s,rows,today,anchor,people);
  return {s,today,people,anchor,rows};
}
function dutyReconcile(s,rows,today,anchor,people) {
  const events=[];
  rows.forEach(r=>{
    const changes=dutyJson(r.changes,[]);
    const own=changes.filter(c=>c.type==="TIDAK_HADIR");
    events.push(...own);
    const last=own.at(-1);
    if(r.date===today && last && (r.sales_id!==last.new_id || r.name!==last.new_name || r.status==="SCHEDULED") && r.status!=="CONFIRMED") {
      dutySave(s,r,{sales_id:last.new_id,name:last.new_name,status:last.status_after,slots:last.slots_after});
    }
  });
  for(const r of rows.filter(x=>x.date>=today && x.status==="SCHEDULED")) {
    const event=events.filter(c=>c.moved_to<=r.date).sort((a,b)=>a.at.localeCompare(b.at)).at(-1);
    if(!event) continue;
    const changes=dutyJson(r.changes,[]);
    const manual=changes.filter(c=>!c.type && c.old_id && c.new_id).at(-1);
    if(manual && r.date!==event.moved_to) continue;
    const person=dutyPersonAt(r.date,anchor,people,rows);
    if(r.sales_id===person.id) continue;
    changes.push({type:"AUTO_REPLAN",old_id:r.sales_id,old_name:r.name,new_id:person.id,
      new_name:person.name,at:event.at,reason:"TIDAK HADIR",message_id:event.message_id});
    dutySave(s,r,{sales_id:person.id,name:person.name,changes:JSON.stringify(changes)});
  }
}
function absentDuty(body) {
  return withLock(()=>{
    const actor=getActor(body.actor_phone,["SUPERVISOR"]), id=cleanMessageId(body.message_id);
    const quoted=cleanMessageId(body.quoted_id), outbound=cleanMessageId(body.outbound_message_id);
    const c=dutyContext();
    if(c.rows.some(r=>dutyJson(r.changes,[]).some(x=>x.type==="TIDAK_HADIR" && x.message_id===id))) return {replay:true};
    const r=c.rows.find(x=>x.date===c.today);
    if(!r || !["SCHEDULED","REMINDED","REPLACED","PENDING_CONFIRMATION"].includes(r.status) || r.stopped_by)
      throw new Error("Tidak ada piket aktif yang dapat diganti.");
    const slots=dutyJson(r.slots,{});
    if(!Object.values(slots).some(s=>s.message_id===quoted && ["SENT","CLAIMED"].includes(s.status)))
      throw new Error("Balas pengingat piket aktif hari ini.");
    const index=c.people.findIndex(p=>p.id===r.sales_id);
    if(index<0) throw new Error("Petugas piket tidak ditemukan.");
    const changes=dutyJson(r.changes,[]);
    const previous=changes.filter(x=>x.type==="TIDAK_HADIR");
    const excluded=new Set(previous.map(x=>x.old_id).concat(r.sales_id));
    let yesterday=addDays(c.today,-1); if(dutyDay(yesterday)===0) yesterday=addDays(yesterday,-1);
    const prior=c.rows.find(x=>x.date===yesterday);
    if(prior) excluded.add(prior.sales_id);
    function nextActive(from,skip) {
      for(let i=1;i<=c.people.length;i++) {
        const p=c.people[(from+i)%c.people.length]; if(p.active && !skip.has(p.id)) return p;
      }
      return null;
    }
    const replacement=nextActive(index,excluded);
    if(!replacement) throw new Error("Tidak ada petugas pengganti aktif.");
    const moved=previous.length ? dutyNextDay(previous.at(-1).moved_to) : dutyNextDay(c.today);
    const resume=dutyNextDay(moved);
    const replacementIndex=c.people.findIndex(p=>p.id===replacement.id);
    const after=nextActive(replacementIndex,new Set([r.sales_id]));
    const resumeIndex=c.people.findIndex(p=>p.id===(after || replacement).id);
    Object.values(slots).forEach(s=>{s.status="SUPERSEDED";});
    const clock=Utilities.formatDate(new Date(),TIME_ZONE,"HH:mm");
    const send=clock>="14:15" && clock<="17:00";
    const minute=Number(clock.slice(0,2))*60+Number(clock.slice(3));
    const slot=String(855+Math.floor((minute-855)/15)*15);
    if(send) slots[slot]={status:"CLAIMED",at:new Date().toISOString(),message_id:outbound,sales_id:replacement.id};
    const status=clock>="17:00" && !send ? "PENDING_CONFIRMATION" : "REPLACED";
    const event={type:"TIDAK_HADIR",status:"TIDAK HADIR",replacement_status:"REPLACED",old_id:r.sales_id,old_name:r.name,
      new_id:replacement.id,new_name:replacement.name,date:c.today,moved_to:moved,resume_date:resume,
      resume_index:resumeIndex,at:new Date().toISOString(),actor:actor.nomor_wa,reason:"TIDAK HADIR",
      message_id:id,quoted_id:quoted,status_after:status,slots_after:JSON.stringify(slots)};
    changes.push(event);
    // Persist the decision first so a later invocation can finish the replan.
    dutySave(c.s,r,{changes:JSON.stringify(changes)});
    dutySave(c.s,r,{sales_id:replacement.id,name:replacement.name,status,slots:event.slots_after});
    dutyReconcile(c.s,c.rows,c.today,c.anchor,c.people);
    return {job:send ? {date:c.today,name:replacement.name,phone:replacement.phone,old_name:event.old_name,kind:"replacement",slot,message_id:outbound} : null};
  });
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
    return {days,people:c.people.filter(p=>p.active)};
  });
}
function confirmDuty(body) {
  return withLock(()=>{
    const actor=getActor(body.actor_phone,["SALES","SUPERVISOR"]), id=cleanMessageId(body.message_id);
    const c=dutyContext();
    const clock=Utilities.formatDate(new Date(),TIME_ZONE,"HH:mm");
    const actorId=dutyId(actor.sales_id), quoted=dutyId(body.quoted_id);
    if(!actorId) return {confirmed:false,reason:"NOT_ASSIGNED"};
    if(c.rows.some(x=>dutyJson(x.message_ids,[]).includes(id))) return {confirmed:false,reason:"ALREADY_CONFIRMED"};
    let prev=addDays(c.today,-1); if(dutyDay(prev)===0) prev=addDays(prev,-1);
    const previous=c.rows.find(x=>x.date===prev);
    // The follow-up acknowledges a finalized record without changing its final status.
    if(previous && dutyId(previous.sales_id)===actorId && previous.status==="BELUM KONFIRMASI" && previous.followup==="SENT") {
      const changes=dutyJson(previous.changes,[]);
      const followup=changes.filter(x=>x.type==="FOLLOWUP_SENT").at(-1);
      const matches=quoted ? (followup ? quoted===followup.message_id : clock<"14:15") : clock<"14:15";
      if(matches) {
        if(changes.some(x=>x.type==="LATE_ACKNOWLEDGED")) return {confirmed:false,reason:"ALREADY_CONFIRMED_LATE"};
        changes.push({type:"LATE_ACKNOWLEDGED",message_id:id,at:new Date().toISOString()});
        dutySave(c.s,previous,{changes:JSON.stringify(changes),message_ids:JSON.stringify(dutyJson(previous.message_ids,[]).concat(id))});
        return {confirmed:true,late:true};
      }
    }
    // A previous unconfirmed duty remains eligible until its next workday at 07:00.
    let r=previous && previous.status==="PENDING_CONFIRMATION" && clock<"07:00" ? previous : null;
    if(!r) r=dutyGet(c.s,c.rows,c.today,c.people,c.anchor);
    if(!r || dutyId(r.sales_id)!==actorId) return {confirmed:false,reason:"NOT_ASSIGNED"};
    if(r.status==="CONFIRMED") return {confirmed:false,reason:"ALREADY_CONFIRMED"};
    if(r.status==="BELUM KONFIRMASI") return {confirmed:false,reason:"CLOSED"};
    dutySave(c.s,r,{status:"CONFIRMED",confirmed_at:new Date(),message_ids:JSON.stringify(dutyJson(r.message_ids,[]).concat(id))});
    return {confirmed:true};
  });
}
function changeDuty(body) {
  return withLock(()=>{
    const actor=getActor(body.actor_phone,["SUPERVISOR"]), id=cleanMessageId(body.message_id);
    const c=dutyContext(), date=validDate(body.date);
    if(date<c.today || dutyDay(date)===0) throw new Error("Tanggal piket tidak dapat diubah.");
    const p=c.people.find(x=>x.active && x.id===body.sales_id);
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
      if(send) jobs.push({date:previous.date,name:previous.name,
        phone:(c.people.find(p=>dutyId(p.id)===dutyId(previous.sales_id)) || {}).phone || "",kind:"followup",slot:"followup"});
    }
    if(dutyDay(c.today)===0) return {jobs};
    dutyGet(c.s,c.rows,c.today,c.people,c.anchor);
    if(clock<"14:15") return {jobs};
    const r=dutyGet(c.s,c.rows,c.today,c.people,c.anchor);
    if(r.status==="CONFIRMED" || r.stopped_by) return {jobs};
    if(clock>="17:00" && ["SCHEDULED","REMINDED","REPLACED"].includes(r.status)) dutySave(c.s,r,{status:"PENDING_CONFIRMATION"});
    if(clock>"17:00") return {jobs};
    const minute=Number(clock.slice(0,2))*60+Number(clock.slice(3));
    const slot=String(855+Math.floor((minute-855)/15)*15);
    const slots=dutyJson(r.slots,{});
    // Only the current slot is eligible. A durable claim prevents duplicate sends.
    if(!slots[slot]) {
      slots[slot]={status:"CLAIMED",at:new Date().toISOString(),message_id:cleanMessageId(body.outbound_message_id),sales_id:r.sales_id};
      dutySave(c.s,r,{slots:JSON.stringify(slots),status:clock==="17:00"?"PENDING_CONFIRMATION":"REMINDED"});
      jobs.push({date:c.today,name:r.name,
        phone:(c.people.find(p=>dutyId(p.id)===dutyId(r.sales_id)) || {}).phone || "",
        kind:"reminder",slot,message_id:body.outbound_message_id});
    }
    return {jobs};
  });
}
function finishDuty(body) {
  return withLock(()=>{
    const s=dutySheet(), r=dutyRead(s).find(x=>x.date===validDate(body.date));
    if(!r) return {};
    if(body.slot==="followup") {
      const updates={followup:body.success?"SENT":"FAILED"};
      if(body.success && body.message_id) {
        const messageId=cleanMessageId(body.message_id), changes=dutyJson(r.changes,[]);
        if(!changes.some(x=>x.type==="FOLLOWUP_SENT" && x.message_id===messageId)) {
          changes.push({type:"FOLLOWUP_SENT",message_id:messageId,at:new Date().toISOString()});
          updates.changes=JSON.stringify(changes);
        }
      }
      dutySave(s,r,updates);
    }
    else {
      const slots=dutyJson(r.slots,{});
      if(slots[body.slot] && slots[body.slot].status!=="SUPERSEDED" &&
          (!body.message_id || slots[body.slot].message_id===body.message_id)) {
        slots[body.slot].status=body.success?"SENT":"FAILED"; dutySave(s,r,{slots:JSON.stringify(slots)});
        if(body.success && r.status==="REPLACED") dutySave(s,r,{status:"REMINDED"});
      }
    }
    return {};
  });
}
