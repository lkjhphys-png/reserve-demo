// Enable the advanced Sheets service. Set BOOKING_DATABASE_ID on this script project.
// TeacherOutbox columns A:F: eventId | action | date | time | status | timestamp
// The server calls this with trusted slot data while holding its booking lock.
function teacherEventRequest_(ss, action, date, time) {
  if (!['create', 'modify', 'cancel'].includes(action)) throw Error('通知類型不正確');
  const sheet = ss.getSheetByName('TeacherOutbox');
  if (!sheet || sheet.getRange(1, 1, 1, 6).getDisplayValues()[0].join('|') !==
      'eventId|action|date|time|status|timestamp') throw Error('教師通知工作表設定不完整');
  const fields = [Utilities.getUuid(), action, date, time, 'PENDING', new Date().toISOString()];
  return {appendCells: {sheetId: sheet.getSheetId(), fields: 'userEnteredValue',
    rows: [{values: fields.map(value => ({userEnteredValue: {stringValue: String(value)}}))}]}};
}

// Install a time trigger after enabling the approved teacher recipient.
// A SENDING record after interruption needs reconciliation before any manual retry.
function dispatchTeacherNotifications() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('TEACHER_MAIL_ENABLED') !== 'true') return;
  const teacher = props.getProperty('TEACHER_EMAIL') || '';
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(teacher)) throw Error('教師收件設定不正確');
  const ss = SpreadsheetApp.openById(props.getProperty('BOOKING_DATABASE_ID'));
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  let sheet, rowNumber, record;
  try {
    sheet = ss.getSheetByName('TeacherOutbox');
    if (!sheet || sheet.getLastRow() < 2 || MailApp.getRemainingDailyQuota() < 1) return;
    const rows = sheet.getRange(2,1,sheet.getLastRow()-1,6).getDisplayValues();
    const index = rows.findIndex(row => row[4] === 'PENDING');
    if (index < 0) return;
    record = rows[index];
    rowNumber = index + 2;
    sheet.getRange(rowNumber,5).setValue('SENDING');
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  const labels = {create:'新增',modify:'修改',cancel:'取消'};
  const label = labels[record[1]];
  if (!label) throw Error('通知紀錄類型異常');
  // Send outside the booking lock. Keep ambiguous deliveries for teacher review.
  MailApp.sendEmail(teacher, '校園預約｜' + label,
    '預約已' + label + '。\n日期：' + record[2] + '\n時段：' + record[3] + '\n通知編號：' + record[0]);
  if (sheet.getRange(rowNumber,1).getDisplayValue() === record[0]) {
    sheet.getRange(rowNumber,5).setValue('SENT');
  }
}
