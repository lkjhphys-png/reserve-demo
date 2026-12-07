const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('apps-script/TeacherNotifications.gs','utf8');
function setup({enabled=true,quota=1,fail=false}={}) {
  const row=['test-event','modify','2099-01-09','11:00','PENDING',''];
  const messages=[];
  let locked=false;
  const sheet={
    getLastRow:()=>2,
    getRange:(r,c)=>({
      getDisplayValues:()=>[row.slice()], getDisplayValue:()=>row[c-1],
      setValue:value=>{row[c-1]=value;}
    })
  };
  const context=vm.createContext({
    PropertiesService:{getScriptProperties:()=>({getProperty:key=>({
      TEACHER_EMAIL:'teacher@example.invalid',TEACHER_MAIL_ENABLED:String(enabled),BOOKING_DATABASE_ID:'mock'
    })[key]})},
    LockService:{getScriptLock:()=>({tryLock:()=>locked=true,releaseLock:()=>{locked=false;}})},
    SpreadsheetApp:{openById:()=>({getSheetByName:()=>sheet}),flush(){}},
    MailApp:{getRemainingDailyQuota:()=>quota,sendEmail(...args){
      assert.equal(locked,false);
      messages.push(args);
      if(fail) throw Error('delivery unknown');
    }}
  });
  vm.runInContext(source,context);
  return {row,messages,run:()=>context.dispatchTeacherNotifications()};
}
test('successful dispatch runs once with configured recipient',()=>{
  const f=setup(); f.run(); f.run();
  assert.equal(f.row[4],'SENT'); assert.equal(f.messages.length,1);
  assert.equal(f.messages[0][0],'teacher@example.invalid');
});
test('disabled or out of quota leaves event pending',()=>{
  for(const option of [{enabled:false},{quota:0}]) {
    const f=setup(option); f.run();
    assert.equal(f.messages.length,0); assert.equal(f.row[4],'PENDING');
  }
});
test('uncertain delivery cannot automatically resend',()=>{
  const f=setup({fail:true}); assert.throws(f.run,/delivery unknown/); f.run();
  assert.equal(f.messages.length,1); assert.equal(f.row[4],'SENDING');
});
