/* Run with MODIFY_SOURCE=/path/to/server.gs node --test tests/modify-booking.test.cjs */
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const legacy = Boolean(process.env.MODIFY_SOURCE);
const source = fs.readFileSync(process.env.MODIFY_SOURCE || 'apps-script/ModifyBooking.gs', 'utf8');
const notifications = fs.readFileSync('apps-script/TeacherNotifications.gs', 'utf8');

function fixture(onWrite = () => {}) {
  const date = '2099-01-09';
  const slots = ['A','B','C'].map((id, i) => [id,date,(9+i)+':00',i===2]);
  const bookings = slots.slice(0,2).map(([id,day,time]) =>
    [id,id+'@example.invalid','','','',day,time,'已預約',id,'original']);
  const events = [];
  const outbox = [['eventId','action','date','time','status','timestamp']];
  let locked = false;
  let operation = 0;
  function sheet(rows) {
    return {
      getSheetId: () => rows === slots ? 1 : rows === bookings ? 2 : 3,
      getLastRow: () => rows.length+1,
      getRange(row,col,h=1,w=1) {
        const put = values => {
          assert.ok(locked);
          values.forEach((cells,i) => rows[row-2+i].splice(col-1,cells.length,...cells));
          onWrite(++operation);
        };
        return {
          getDisplayValues: () => outbox,
          getValues: () => rows.slice(row-2,row-2+h).map(r=>r.slice(col-1,col-1+w)),
          setValues: put, setValue: value=>put([[value]])
        };
      }
    };
  }
  const context = vm.createContext({
    console: {error() {}},
    LockService: {getScriptLock: () => ({
      waitLock() {if (locked) throw Error('busy'); locked=true;},
      releaseLock() {locked=false;}
    })},
    PropertiesService: {getScriptProperties:()=>({getProperty:()=>'mock'})},
    Utilities: {getUuid:()=>'mock-event', formatDate:()=>'2026-12-07T12:00:00.000'},
    Sheets: {Spreadsheets: {batchUpdate({requests},id) {
      assert.ok(locked);
      assert.equal(id,'mock');
      onWrite(++operation);
      for (const request of requests) {
        if (request.appendCells) {
          assert.equal(request.appendCells.sheetId,3);
          events.push(request.appendCells.rows[0].values.map(cell=>cell.userEnteredValue.stringValue));
          continue;
        }
        const {start,rows,fields}=request.updateCells;
        assert.equal(fields,'userEnteredValue');
        const table={1:slots,2:bookings}[start.sheetId];
        const data=rows[0].values.map(cell=>Object.values(cell.userEnteredValue)[0]);
        table[start.rowIndex-1].splice(start.columnIndex,data.length,...data);
      }
    }}},
    SpreadsheetApp: {
      openById: () => ({getId:()=>'mock', getSpreadsheetTimeZone:()=>'Asia/Taipei', getSheetByName: key => sheet({Bookings:bookings,Slots:slots,TeacherOutbox:outbox}[key])}),
      flush: () => onWrite(++operation)
    },
    cancelDateKey_: String, cancelTimeKey_: String,
    cancelStartTime_: () => Date.UTC(2099,0,9),
    CANCELLATION_MIN_LEAD_MS: 1200000, BOOKING_MIN_LEAD_MS: 7200000
  });
  vm.runInContext(notifications,context);
  vm.runInContext(source,context);
  return {slots,bookings,events, move:(id,email=id+'@example.invalid') =>
    context.modifyBooking_({bookingId:id,newSlotId:'C'},{email})};
}

test('two students target C during the same update; recheck after lock release',()=>{
  let contenderTried=false;
  const f=fixture(step=>{
    if(step===1) {
      contenderTried=true;
      assert.throws(()=>f.move('B'),/busy/);
    }
  });
  assert.equal(f.move('A').ok,true);
  assert.ok(contenderTried);
  if (!legacy) assert.deepEqual(Array.from(f.events[0]).slice(1,5), ['modify','2099-01-09','11:00','PENDING']);
  assert.throws(()=>f.move('B'),/新時段/);
  assert.deepEqual(f.slots.map(row=>row[3]),[true,false,false]);
  assert.deepEqual(f.bookings.map(row=>row[8]),['C','B']);
});

for (let fault=1;fault<=(legacy ? 6 : 1);fault++) {
  test('recover exact original rows after write or flush '+fault,()=>{
    const f=fixture(step=>{if(step===fault) throw Error('simulated write failure');});
    const before=structuredClone([f.slots,f.bookings]);
    assert.throws(()=>f.move('A'),legacy ? /回復原預約/ : /simulated write failure/);
    assert.equal(f.events.length,0);
    assert.deepEqual([f.slots,f.bookings],before);
    assert.equal(f.move('A').ok,true);
  });
}

if (legacy) test('second failure during rollback flags manual reconciliation',()=>{
  const f=fixture(step=>{if(step===2 || step===3) throw Error('fault');});
  assert.throws(()=>f.move('A'),/聯絡管理員/);
});

test('ownership and missing historical slot IDs fail before writes',()=>{
  const f=fixture(()=>assert.fail('unexpected write'));
  assert.throws(()=>f.move('A','B@example.invalid'),/無權/);
  f.bookings[0][8]='';
  assert.throws(()=>f.move('A'),/缺少 slotId/);
});
