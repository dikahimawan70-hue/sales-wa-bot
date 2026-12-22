import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {dutyDate,dutySlot,roster,dutyMessage,handleDutyConfirmation} from "./loading-duty.js";
const ctx=vm.createContext({});
vm.runInContext(readFileSync(new URL("../gas/LoadingDuty.gs",import.meta.url),"utf8"),ctx);
test("rotasi tetap dan Minggu dilewati",()=>{
  const dates=["2026-12-14","2026-12-15","2026-12-16","2026-12-17","2026-12-18","2026-12-19","2026-12-21"];
  assert.deepEqual(dates.map(d=>roster[ctx.dutyIndex(d,dates[0])]),["Satria","Masruri","Marlinto","Yayan","Satria","Masruri","Marlinto"]);
  assert.equal(ctx.dutyDay("2026-12-20"),0);
});
test("slot 14:15 hingga 17:00 WIB",()=>{
  assert.equal(dutySlot("14:14"),null);
  assert.equal(dutySlot("14:15"),855);
  assert.equal(dutySlot("14:29"),855);
  assert.equal(dutySlot("14:30"),870);
  assert.equal(dutySlot("17:00"),1020);
  assert.equal(dutySlot("17:01"),null);
  assert.equal(dutyDate(new Date("2026-12-13T17:15:00Z")).date,"2026-12-14");
});

test("pengingat piket menyertakan mention dan petunjuk respons grup",()=>{
  const message=dutyMessage({kind:"reminder",name:"Petugas Uji",phone:"1001"});
  assert.deepEqual(message.mentions,["1001@s.whatsapp.net"]);
  assert.match(message.text,/HADIR di grup ini/);
  assert.match(dutyMessage({kind:"followup",name:"Petugas Uji"}).text,/konfirmasi terlambat/);
});

test("HADIR meneruskan ID balasan dan selalu memberi hasil kepada pengirim",async()=>{
  const message={key:{id:"reply-1"},message:{extendedTextMessage:{contextInfo:{stanzaId:"reminder-1"}}}};
  const replies=[];
  await handleDutyConfirmation({message,senderPhone:"1001",reply:async text=>replies.push(text),
    callApi:async(action,body)=>{
      assert.equal(action,"confirmDuty");
      assert.deepEqual(body,{actor_phone:"1001",message_id:"reply-1",quoted_id:"reminder-1"});
      return {confirmed:false,reason:"NOT_ASSIGNED"};
    }});
  assert.match(replies[0],/tidak terjadwal/);
  await handleDutyConfirmation({message,senderPhone:"1001",reply:async text=>replies.push(text),callApi:async()=>({confirmed:true,late:true})});
  assert.equal(replies[1],"✅ OK Terima kasih!");
  await handleDutyConfirmation({message,senderPhone:"1001",reply:async text=>replies.push(text),callApi:async()=>({confirmed:true})});
  assert.match(replies[2],/Terima kasih/);
});

function simulation(date,clock) {
  const rows=[], people=roster.map((name,i)=>({name,id:String(i),phone:String(i)}));
  const c=vm.createContext({
    TIME_ZONE:"Asia/Jakarta", Utilities:{formatDate:()=>clock},
    withLock:f=>f(), todayJakarta:()=>date, validDate:d=>d, cleanMessageId:id=>id,
    addDays:(d,n)=>new Date(new Date(d+"T00:00:00Z").getTime()+n*86400000).toISOString().slice(0,10),
    getActor:(phone,roles)=>{ const role=phone==="super"?"SUPERVISOR":"SALES";
      if(!roles.includes(role)) throw Error("forbidden"); return {sales_id:phone,nomor_wa:phone,role}; }
  });
  vm.runInContext(readFileSync(new URL("../gas/LoadingDuty.gs",import.meta.url),"utf8"),c);
  c.dutyContext=()=>({s:{},today:date,people,anchor:"2026-12-14",rows});
  c.dutySave=(s,r,u)=>Object.assign(r,u);
  c.dutyGet=(s,rs,d)=>{
    if(c.dutyDay(d)===0) return null;
    let r=rs.find(x=>x.date===d);
    if(!r){const p=people[c.dutyIndex(d,"2026-12-14")];
      r={date:d,sales_id:p.id,name:p.name,status:"SCHEDULED",slots:"{}",changes:"[]",message_ids:"[]"};rs.push(r);}
    return r;
  };
  return {c,rows};
}
test("klaim slot tahan restart dan konfirmasi menghentikan pengingat",()=>{
  const {c,rows}=simulation("2026-12-14","14:15");
  assert.equal(c.tickDuty({outbound_message_id:"a"}).jobs.length,1);
  assert.equal(c.tickDuty({outbound_message_id:"b"}).jobs.length,0);
  assert.equal(c.confirmDuty({actor_phone:"1",message_id:"x"}).confirmed,false);
  assert.equal(c.confirmDuty({actor_phone:"0",message_id:"y"}).confirmed,true);
  assert.equal(c.confirmDuty({actor_phone:"0",message_id:"y"}).confirmed,false);
  assert.equal(c.tickDuty({outbound_message_id:"z"}).jobs.length,0);
  assert.equal(rows[0].status,"CONFIRMED");
});
test("17:00 menunggu dan Senin 07:00 menutup piket Sabtu",()=>{
  const sat=simulation("2026-12-19","17:00");
  sat.c.tickDuty({outbound_message_id:"a"});
  assert.equal(sat.rows[0].status,"PENDING_CONFIRMATION");
  const sun=simulation("2026-12-20","07:00"); sun.rows.push(sat.rows[0]);
  assert.equal(sun.c.tickDuty({outbound_message_id:"b"}).jobs.length,0);
  const mon=simulation("2026-12-21","07:00"); mon.rows.push(sat.rows[0]);
  assert.equal(mon.c.tickDuty({outbound_message_id:"c"}).jobs[0].kind,"followup");
  assert.equal(mon.rows[0].status,"BELUM KONFIRMASI");
  assert.equal(mon.c.tickDuty({outbound_message_id:"d"}).jobs.length,0);
});
test("perintah perubahan dan stop memerlukan supervisor",()=>{
  const {c}=simulation("2026-12-14","14:15");
  assert.throws(()=>c.changeDuty({actor_phone:"0",message_id:"x"}),/forbidden/);
  assert.throws(()=>c.stopDuty({actor_phone:"0",message_id:"x"}),/forbidden/);
  c.stopDuty({actor_phone:"super",message_id:"x"});
  assert.equal(c.tickDuty({outbound_message_id:"a"}).jobs.length,0);
});

test("anchor dari sel tanggal Sheets tetap dibaca sebagai tanggal Jakarta",()=>{
  const c=vm.createContext({Utilities:{formatDate:(date,zone)=>{
    const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{
      timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit"
    }).formatToParts(date).map(x=>[x.type,x.value]));
    return p.year+"-"+p.month+"-"+p.day;
  }}});
  vm.runInContext(readFileSync(new URL("../gas/Code.gs",import.meta.url),"utf8")+"\n"+
    readFileSync(new URL("../gas/LoadingDuty.gs",import.meta.url),"utf8"),c);
  vm.runInContext('readSetting=()=>new Date("2026-12-13T17:00:00Z")',c);
  assert.equal(c.dutyAnchor("2026-12-19"),"2026-12-14");
});
