function modifyBooking_(payload, user) {
  const bookingId = String(payload.bookingId ?? "").trim();
  const newSlotId = String(payload.newSlotId ?? "").trim();
  const email = String(user.email ?? "").trim().toLowerCase();

  if (!bookingId || bookingId.length > 100 || !newSlotId || newSlotId.length > 100) {
    throw new Error("預約或新時段編號不正確");
  }
  if (!email) {
    throw new Error("無法確認登入者身分");
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const ss = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('BOOKING_DATABASE_ID'));
    const bookingsSheet = ss.getSheetByName("Bookings");
    const slotsSheet = ss.getSheetByName("Slots");
    if (!bookingsSheet || !slotsSheet) {
      throw new Error("找不到 Bookings 或 Slots 工作表");
    }

    const bookingLastRow = bookingsSheet.getLastRow();
    const slotLastRow = slotsSheet.getLastRow();
    if (bookingLastRow < 2 || slotLastRow < 2) {
      throw new Error("找不到預約或時段資料");
    }

    const bookings = bookingsSheet.getRange(2, 1, bookingLastRow - 1, 10).getValues();
    const slots = slotsSheet.getRange(2, 1, slotLastRow - 1, 4).getValues();

    // 預約 ID 必須唯一，且屬於已登入學生。
    const bookingMatches = bookings.map((row, index) =>
      String(row[0]).trim() === bookingId ? index : -1
    ).filter(index => index !== -1);
    if (bookingMatches.length !== 1) {
      throw new Error("找不到唯一的預約紀錄");
    }

    const bookingIndex = bookingMatches[0];
    const booking = bookings[bookingIndex];
    if (String(booking[1]).trim().toLowerCase() !== email) {
      throw new Error("無權修改其他學生的預約");
    }
    if (String(booking[7]).trim() !== "已預約") {
      throw new Error("只有已預約的紀錄可以修改");
    }

    const oldSlotId = String(booking[8] ?? "").trim();
    if (!oldSlotId) {
      throw new Error("舊預約缺少 slotId，請聯絡管理員");
    }
    if (oldSlotId === newSlotId) {
      throw new Error("新時段與原時段相同");
    }

    // 時段 ID 必須唯一。
    function findUniqueSlotIndex(id) {
      const matches = slots.map((row, index) =>
        String(row[0]).trim() === id ? index : -1
      ).filter(index => index !== -1);
      if (matches.length !== 1) {
        throw new Error("找不到唯一的時段：" + id);
      }
      return matches[0];
    }

    const oldSlotIndex = findUniqueSlotIndex(oldSlotId);
    const newSlotIndex = findUniqueSlotIndex(newSlotId);
    const oldSlot = slots[oldSlotIndex];
    const newSlot = slots[newSlotIndex];

    const oldDate = cancelDateKey_(oldSlot[1]);
    const oldTime = String(oldSlot[2]).trim();
    const newDate = cancelDateKey_(newSlot[1]);
    const newTime = String(newSlot[2]).trim();

    // Bookings 舊日期、時段必須與 slotId 指向的 Slots 一致。
    if (
      cancelDateKey_(booking[5]) !== oldDate ||
      cancelTimeKey_(booking[6]) !== cancelTimeKey_(oldTime)
    ) {
      throw new Error("原預約與時段資料不一致，請聯絡管理員");
    }

    const now = Date.now();
    if (cancelStartTime_(oldDate, oldTime) - now < CANCELLATION_MIN_LEAD_MS) {
      throw new Error("原預約必須至少提前 20 分鐘才能修改");
    }
    if (cancelStartTime_(newDate, newTime) - now < BOOKING_MIN_LEAD_MS) {
      throw new Error("新時段必須至少提前 2 小時預約");
    }

    function isOpen(value) {
      return value === true || String(value).trim().toUpperCase() === "TRUE";
    }
    if (isOpen(oldSlot[3])) {
      throw new Error("原預約的時段狀態異常，請聯絡管理員");
    }
    if (!isOpen(newSlot[3])) {
      throw new Error("新時段已被預約或未開放，原預約不變");
    }

    // 避免歷史資料與 Slots 狀態不一致造成錯誤釋放／重複預約。
    function belongsToSlot(row, id, date, time) {
      return String(row[8] ?? "").trim() === id || (
        cancelDateKey_(row[5]) === date &&
        cancelTimeKey_(row[6]) === cancelTimeKey_(time)
      );
    }

    const otherActiveBookings = bookings.filter((row, index) =>
      index !== bookingIndex && String(row[7]).trim() === "已預約"
    );
    if (otherActiveBookings.some(row => belongsToSlot(row, oldSlotId, oldDate, oldTime))) {
      throw new Error("原時段存在另一筆有效預約，請聯絡管理員");
    }
    if (otherActiveBookings.some(row => belongsToSlot(row, newSlotId, newDate, newTime))) {
      throw new Error("新時段已有有效預約，原預約不變");
    }

    const slotWrite = (index, open) => ({
      updateCells: {
        start: {sheetId: slotsSheet.getSheetId(), rowIndex: index + 1, columnIndex: 3},
        rows: [{values: [{userEnteredValue: {boolValue: open}}]}],
        fields: 'userEnteredValue'
      }
    });
    // Keep J as a Sheets date-time using the spreadsheet's local time zone.
    const localNow = Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd'T'HH:mm:ss.SSS");
    const serial = Date.parse(localNow + 'Z') / 86400000 + 25569;
    const bookingWrite = {
      updateCells: {
        start: {sheetId: bookingsSheet.getSheetId(), rowIndex: bookingIndex + 1, columnIndex: 5},
        rows: [{values: [
          {stringValue: newDate}, {stringValue: newTime}, {stringValue: String(booking[7])},
          {stringValue: newSlotId}, {numberValue: serial}
        ].map(userEnteredValue => ({userEnteredValue}))}],
        fields: 'userEnteredValue'
      }
    };
    Sheets.Spreadsheets.batchUpdate({requests: [
      slotWrite(newSlotIndex, false), bookingWrite, slotWrite(oldSlotIndex, true),
      teacherEventRequest_(ss, 'modify', newDate, newTime)
    ]}, ss.getId());

    return {
      ok: true,
      message: "預約修改成功",
      bookingId: bookingId,
      date: newDate,
      time: newTime,
      slotId: newSlotId
    };
  } finally {
    lock.releaseLock();
  }
}
