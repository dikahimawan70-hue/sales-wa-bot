const TIME_ZONE = "Asia/Jakarta";
const DEFAULT_DAILY_TARGET = 500000;
let databaseSpreadsheet = null;
const COLUMN_GROUPS = [
  ["id", "deposit_id", "id_setoran"], ["tanggal", "date", "tanggal_setoran"], ["periode_id", "period_id"],
  ["sales_name", "nama_sales"], ["amount", "nominal"], ["timestamp", "created_at", "waktu_input", "waktu"],
  ["sender", "penginput"], ["actor", "pengubah"], ["reason", "keterangan"],
  ["old_amount", "nominal_lama"], ["new_amount", "nominal_baru"],
  ["updated_at", "updated_time", "waktu_update"], ["waktu", "time"],
  ["whatsapp_message_id", "message_id"], ["sales_id", "id_sales"],
  ["effective_days", "hari_efektif"], ["daily_target", "target_harian"],
  ["start_date", "tanggal_mulai", "mulai", "start"], ["end_date", "tanggal_selesai", "selesai", "end"],
  ["nomor_wa", "nomor_whatsapp", "phone"], ["nama", "name"]
];
const TABLE_HEADERS = {
  Setoran: ["id", "tanggal", "periode_id", "sales_id", "sales_name", "amount", "sender", "timestamp", "status", "updated_at", "message_id"],
  Log_Edit: ["timestamp", "deposit_id", "sales_id", "sales_name", "tanggal", "old_amount", "new_amount", "actor", "reason", "message_id", "status"],
  Reminder_Log: ["tanggal", "waktu", "sales_id", "sales_name", "status", "whatsapp_message_id", "updated_at"],
  Daily_Report_Log: ["tanggal", "status", "whatsapp_message_id", "updated_at", "dirty", "claim_signature", "sent_signature"],
  Transaction_Log: ["message_id", "actor_phone", "sales_id", "sales_name", "tanggal", "amount", "status", "confirmation_status", "confirmation_message_id", "confirmation_updated_at", "uncertain_notified", "reconcile_attempts", "reconcile_updated_at", "updated_at"],
  Ranking_Log: ["report_key", "report_type", "period_id", "start_date", "end_date", "status", "whatsapp_message_id", "updated_at"],
  Config_Log: ["timestamp", "actor", "config_key", "old_value", "new_value", "message_id", "status"]
};

function doPost(e) {
  try {
    const body = JSON.parse(e && e.postData && e.postData.contents || "{}");
    const expectedSecret = PropertiesService.getScriptProperties().getProperty("GOOGLE_APPS_SCRIPT_SECRET");
    if (!expectedSecret || body.secret !== expectedSecret) {
      Logger.log(JSON.stringify({ authConfigured: Boolean(expectedSecret), authReceived: typeof body.secret === "string", authMatches: Boolean(expectedSecret) && body.secret === expectedSecret }));
      return json({ success: false, error: "Akses API ditolak." });
    }
    const result = dispatch(body);
    return json(Object.assign({ success: true }, result || {}));
  } catch (error) {
    return json({ success: false, error: safeError(error), ...(error.code === "LOCK_BUSY" ? { code: "LOCK_BUSY" } : {}) });
  }
}

function dispatch(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.action !== "string" || !body.action.trim()) {
    const error = "Payload tidak ada. Jangan jalankan dispatch langsung; panggil endpoint melalui doPost dengan HTTP POST.";
    Logger.log(error);
    return { success: false, error: error };
  }
  switch (body.action) {
    case "absentDuty": return absentDuty(body);
    case "listDuty": return listDuty(body);
    case "confirmDuty": return confirmDuty(body);
    case "changeDuty": return changeDuty(body);
    case "stopDuty": return stopDuty(body);
    case "tickDuty": return tickDuty(body);
    case "finishDuty": return finishDuty(body);
    case "lookupUser": return lookupUser(body.nomor_wa);
    case "getActiveSales": return getActiveSalesAction(body);
    case "getSalesDirectory": return getSalesDirectoryAction(body);
    case "setSalesStatus": return setSalesStatus(body);
    case "registerTransaction": return registerTransaction(body);
    case "getTransactionStatus": return getTransactionStatus(body);
    case "markTransactionUncertain": return markTransactionUncertain(body);
    case "markTransactionRejected": return markTransactionRejected(body);
    case "claimTransactionUncertainNotice": return claimTransactionUncertainNotice(body);
    case "claimTransactionConfirmation": return claimTransactionConfirmation(body);
    case "claimNextTransactionConfirmation": return claimNextTransactionConfirmation(body);
    case "claimNextPendingTransaction": return claimNextPendingTransaction(body);
    case "finishTransactionConfirmation": return finishTransactionConfirmation(body);
    case "saveDeposit": return saveDeposit(body);
    case "editDeposit": return editDeposit(body);
    case "getMyDeposit": return getMyDeposit(body);
    case "getPeriodSummary": return getPeriodSummary(body);
    case "getTeamSummary": return getTeamSummary(body);
    case "getTargetInfo": return getTargetInfo(body);
    case "getPeriod": return { period: serializePeriod(getActivePeriod(todayJakarta(), true)) };
    case "setDailyTarget": return setDailyTarget(body);
    case "setEffectiveDays": return setEffectiveDays(body);
    case "getReminderCandidates": return getReminderCandidates(body);
    case "recordReminder": return recordReminder(body);
    case "getReminderConfig": return getReminderConfigAction(body);
    case "setReminderConfig": return setReminderConfig(body);
    case "getSystemCheck": return getSystemCheck(body);
    case "getReminderConfigHistory": return getReminderConfigHistory(body);
    case "getWeeklyRankingConfig": return getWeeklyRankingConfigAction(body);
    case "setWeeklyRankingConfig": return setWeeklyRankingConfig(body);
    case "claimWeeklyRanking": return claimWeeklyRanking(body);
    case "claimNextPeriodRanking": return claimNextPeriodRanking(body);
    case "finishRanking": return finishRanking(body);
    case "claimDailyReport": return claimDailyReport(body);
    case "claimDirtyDailyReport": return claimDirtyDailyReport(body);
    case "finishDailyReport": return finishDailyReport(body);
    default: throw new Error("Perintah API tidak dikenal.");
  }
}

function lookupUser(phone) {
  const normalized = normalizePhone(phone);
  const user = activeUsers().find(function (item) { return item.nomor_wa === normalized; });
  return { user: user ? { nama: user.nama, role: user.role, sales_id: user.sales_id } : null };
}

function getActiveSalesAction(body) {
  getActor(body.actor_phone, ["SUPERVISOR"]);
  return { sales: getActiveSales() };
}

function getActiveSales() {
  return getSalesDirectory(true);
}

function getSalesDirectoryAction(body) {
  getActor(body.actor_phone, ["SUPERVISOR"]);
  return { sales: getSalesDirectory(false) };
}

function getSalesDirectory(activeOnly) {
  const userSheet = getSheetIfExists("User");
  let allUsers;
  if (userSheet) {
    const users = activeUsers().filter(function (user) { return user.role === "SALES" && user.sales_id; });
    allUsers = activeOnly ? users : readTable("User", ["nomor_wa", "nama", "role", "sales_id", "status"]).rows
      .filter(function (row) { return String(value(row, ["role"])).toUpperCase() === "SALES"; })
      .map(function (row) {
        return { nomor_wa: normalizePhone(value(row, ["nomor_wa", "phone"])),
          nama: String(value(row, ["nama", "name"]) || "").trim(),
          role: "SALES", sales_id: String(value(row, ["sales_id"]) || "").trim() };
      }).filter(function (user) { return user.nomor_wa && user.sales_id; });
  } else {
    const table = readTable("Sales", ["nomor_wa", "nama", "role", "status"]);
    allUsers = table.rows.filter(function (row) {
      return String(value(row, ["role"])).trim().toUpperCase() === "SALES" &&
        (!activeOnly || isEnabled(value(row, ["status"])));
    }).map(function (row) {
      return { nomor_wa: normalizePhone(value(row, ["nomor_wa", "nomor_whatsapp", "phone"])),
        nama: String(value(row, ["nama", "name"]) || "").trim(),
        role: "SALES", sales_id: String(value(row, ["sales_id", "id"]) || "").trim() };
    }).filter(function (user) { return user.nomor_wa && user.sales_id; });
  }
  const sales = readTable("Sales", ["status"]);
  return allUsers.map(function (user) {
    const row = sales.rows.find(function (item) {
      return String(value(item, ["id", "sales_id"])).trim() === user.sales_id && (!activeOnly || isEnabled(value(item, ["status"])));
    });
    return row ? { sales_id: user.sales_id, nama: String(value(row, ["nama", "name"]) || user.nama), nomor_wa: user.nomor_wa } : null;
  }).filter(Boolean);
}

function setSalesStatus(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone, ["SUPERVISOR"]);
    const salesId = String(body.sales_id || "").trim();
    const status = body.active === true ? "AKTIF" : "NONAKTIF";
    if (!salesId) throw new Error("Sales tujuan tidak valid.");
    const salesSheet = getSheet("Sales");
    const salesTable = readSheet(salesSheet);
    const salesRow = salesTable.rows.find(function (row) {
      return String(value(row, ["id", "sales_id"])).trim() === salesId;
    });
    if (!salesRow) throw new Error("Sales tujuan tidak ditemukan.");
    const userSheet = getSheetIfExists("User");
    const userTable = userSheet && readTable("User", ["nomor_wa", "nama", "role", "sales_id", "status"]);
    const userRows = userTable ? userTable.rows.filter(function (row) {
      return String(value(row, ["sales_id"])).trim() === salesId &&
        String(value(row, ["role"])).trim().toUpperCase() === "SALES";
    }) : [];
    if (userTable && !userRows.length) throw new Error("Akun WhatsApp sales belum terdaftar.");
    const previousSalesStatus = value(salesRow, ["status"]);
    const previousUserStatuses = userRows.map(function (row) { return { rowNumber: row.rowNumber, status: value(row, ["status"]) }; });
    try {
      if (userTable) userRows.forEach(function (row) { setRowValues(userSheet, userTable.headers, row.rowNumber, { status: status }); });
      setRowValues(salesSheet, salesTable.headers, salesRow.rowNumber, { status: status });
    } catch (error) {
      try {
        setRowValues(salesSheet, salesTable.headers, salesRow.rowNumber, { status: previousSalesStatus });
        if (userTable) previousUserStatuses.forEach(function (row) {
          setRowValues(userSheet, userTable.headers, row.rowNumber, { status: row.status });
        });
      } catch (rollbackError) {
        throw new Error("Pembaruan status gagal dan pemulihan sebagian juga gagal. Periksa baris Sales/User " + salesId + ".");
      }
      throw error;
    }
    return { sales_id: salesId, status: status, actor: actor.nomor_wa };
  });
}

function registerTransaction(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone);
    const date = validDate(body.date);
    const targetPhone = normalizePhone(body.target_phone || body.actor_phone);
    const target = getActiveSales().find(function (item) { return item.nomor_wa === targetPhone; });
    if (!target) throw new Error("Sales tidak ditemukan atau tidak aktif.");
    if (actor.role === "SALES" && (target.nomor_wa !== actor.nomor_wa || date !== todayJakarta())) {
      throw new Error("Sales hanya boleh memasukkan setoran sendiri untuk hari ini.");
    }
    if (actor.role !== "SALES" && actor.role !== "SUPERVISOR") throw new Error("Akses tidak diizinkan.");
    const amount = validAmount(body.amount);
    getPeriodForDate(date, date === todayJakarta());
    assertWorkday(date);
    const messageId = cleanMessageId(body.message_id);
    const row = registerTransactionRecord(actor, target, date, amount, messageId);
    return { registered: true, status: String(value(row, ["status"]) || "PENDING"), transaction: transactionSummary(row) };
  });
}

function registerTransactionRecord(actor, target, date, amount, messageId) {
  const sheet = ensureTable("Transaction_Log");
  const table = readSheet(sheet);
  const existing = table.rows.find(function (row) { return String(value(row, ["message_id"])) === messageId; });
  if (existing) {
    if (String(value(existing, ["actor_phone"])) !== actor.nomor_wa ||
        String(value(existing, ["sales_id"])) !== target.sales_id ||
        rowDate(value(existing, ["tanggal", "date"])) !== date ||
        Number(value(existing, ["amount", "nominal"])) !== amount) {
      throw new Error("ID transaksi sudah dipakai oleh permintaan setoran yang berbeda.");
    }
    return existing;
  }
  appendObject(sheet, {
    message_id: messageId, actor_phone: actor.nomor_wa, sales_id: target.sales_id,
    sales_name: target.nama, tanggal: date, amount: amount, status: "PENDING",
    confirmation_status: "PENDING", confirmation_message_id: "",
    confirmation_updated_at: "", uncertain_notified: false,
    reconcile_attempts: 0, reconcile_updated_at: new Date(), updated_at: new Date()
  });
  Logger.log(JSON.stringify({ event: "deposit_transaction_registered", status: "PENDING" }));
  return readSheet(sheet).rows.find(function (row) { return String(value(row, ["message_id"])) === messageId; });
}

function findTransaction(messageId) {
  const table = readSheet(ensureTable("Transaction_Log"));
  return table.rows.find(function (row) { return String(value(row, ["message_id"])) === messageId; }) || null;
}

function findDepositByMessageId(messageId) {
  const table = readSheet(ensureTable("Setoran"));
  return table.rows.find(function (row) { return String(value(row, ["message_id"])) === messageId; }) || null;
}

function updateTransaction(row, updates) {
  const sheet = getSheet("Transaction_Log");
  const table = readSheet(sheet);
  const current = table.rows.find(function (item) {
    return String(value(item, ["message_id"])) === String(value(row, ["message_id"]));
  });
  if (current) setRowValues(sheet, table.headers, current.rowNumber, updates);
}

function getTransactionStatus(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone);
    const messageId = cleanMessageId(body.message_id);
    const transaction = findTransaction(messageId);
    if (!transaction) return { status: "NOT_FOUND" };
    if (String(value(transaction, ["actor_phone"])) !== actor.nomor_wa) throw new Error("Akses transaksi tidak diizinkan.");
    const deposit = findDepositByMessageId(messageId);
    if (deposit) {
      const matches = String(value(deposit, ["sales_id"])) === String(value(transaction, ["sales_id"])) &&
        rowDate(value(deposit, ["tanggal", "date"])) === rowDate(value(transaction, ["tanggal", "date"])) &&
        Number(value(deposit, ["amount", "nominal"])) === Number(value(transaction, ["amount", "nominal"])) &&
        String(value(deposit, ["sender", "penginput"])) === actor.nomor_wa;
      if (!matches) return { status: "CONFLICT" };
      updateTransaction(transaction, { status: "SAVED", updated_at: new Date() });
      return { status: "SAVED", transaction: transactionSummary(transaction) };
    }
    return { status: String(value(transaction, ["status"]) || "PENDING"), transaction: transactionSummary(transaction) };
  });
}

function transactionSummary(row) {
  return {
    message_id: String(value(row, ["message_id"])),
    sales_id: String(value(row, ["sales_id"])),
    sales_name: String(value(row, ["sales_name"])),
    date: rowDate(value(row, ["tanggal", "date"])),
    amount: Number(value(row, ["amount", "nominal"])),
    status: String(value(row, ["status"]) || "PENDING"),
    confirmation_status: String(value(row, ["confirmation_status"]) || "PENDING")
  };
}

function markTransactionUncertain(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone);
    const transaction = findTransaction(cleanMessageId(body.message_id));
    if (!transaction) return { status: "NOT_FOUND" };
    if (String(value(transaction, ["actor_phone"])) !== actor.nomor_wa) throw new Error("Akses transaksi tidak diizinkan.");
    const deposit = findDepositByMessageId(String(value(transaction, ["message_id"])));
    if (deposit) {
      const matches = String(value(deposit, ["sales_id"])) === String(value(transaction, ["sales_id"])) &&
        rowDate(value(deposit, ["tanggal", "date"])) === rowDate(value(transaction, ["tanggal", "date"])) &&
        Number(value(deposit, ["amount", "nominal"])) === Number(value(transaction, ["amount", "nominal"])) &&
        String(value(deposit, ["sender", "penginput"])) === actor.nomor_wa;
      if (matches) {
        updateTransaction(transaction, { status: "SAVED", updated_at: new Date() });
        return { status: "SAVED", transaction: transactionSummary(transaction) };
      }
      return { status: "CONFLICT" };
    }
    updateTransaction(transaction, { status: "UNCERTAIN", updated_at: new Date() });
    Logger.log(JSON.stringify({ event: "deposit_reconciliation", outcome: "UNCERTAIN" }));
    return { status: "UNCERTAIN", transaction: transactionSummary(transaction) };
  });
}

function markTransactionRejected(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone);
    const transaction = findTransaction(cleanMessageId(body.message_id));
    if (!transaction) return {};
    if (String(value(transaction, ["actor_phone"])) !== actor.nomor_wa) throw new Error("Akses transaksi tidak diizinkan.");
    if (!findDepositByMessageId(String(value(transaction, ["message_id"])))) {
      updateTransaction(transaction, { status: "REJECTED", updated_at: new Date() });
    }
    return {};
  });
}

function claimTransactionUncertainNotice(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone);
    const transaction = findTransaction(cleanMessageId(body.message_id));
    if (!transaction || String(value(transaction, ["actor_phone"])) !== actor.nomor_wa) return { claimed: false };
    if (String(value(transaction, ["uncertain_notified"])).toUpperCase() === "TRUE") return { claimed: false };
    updateTransaction(transaction, { uncertain_notified: true, updated_at: new Date() });
    return { claimed: true };
  });
}

function claimTransactionConfirmation(body) {
  return withLock(function () {
    const messageId = cleanMessageId(body.message_id);
    const transaction = findTransaction(messageId);
    if (!transaction) return { transaction: null };
    if (body.actor_phone) {
      const actor = getActor(body.actor_phone);
      if (String(value(transaction, ["actor_phone"])) !== actor.nomor_wa) throw new Error("Akses transaksi tidak diizinkan.");
    }
    const deposit = findDepositByMessageId(messageId);
    if (!deposit ||
        String(value(deposit, ["sales_id"])) !== String(value(transaction, ["sales_id"])) ||
        rowDate(value(deposit, ["tanggal", "date"])) !== rowDate(value(transaction, ["tanggal", "date"])) ||
        Number(value(deposit, ["amount", "nominal"])) !== Number(value(transaction, ["amount", "nominal"])) ||
        String(value(deposit, ["sender", "penginput"])) !== String(value(transaction, ["actor_phone"]))) return { transaction: null };
    const status = String(value(transaction, ["confirmation_status"]) || "PENDING").toUpperCase();
    const claimedAt = new Date(value(transaction, ["confirmation_updated_at"])).getTime();
    if (status === "SENT" || (status === "CLAIMED" && Number.isFinite(claimedAt) && claimedAt > Date.now() - 5 * 60 * 1000)) {
      return { transaction: null };
    }
    const outboundMessageId = String(value(transaction, ["confirmation_message_id"]) || body.outbound_message_id || "");
    if (!outboundMessageId) throw new Error("ID konfirmasi tidak tersedia.");
    updateTransaction(transaction, {
      status: "SAVED", confirmation_status: "CLAIMED",
      confirmation_message_id: outboundMessageId, confirmation_updated_at: new Date(), updated_at: new Date()
    });
    return { transaction: Object.assign(transactionSummary(transaction), { outbound_message_id: outboundMessageId }) };
  });
}

function claimNextPendingTransaction() {
  const sheet = getSheetIfExists("Transaction_Log");
  if (!sheet || sheet.getLastRow() < 2) return { transaction: null };
  const due = readSheet(sheet).rows.some(function (row) {
    const checkedAt = new Date(value(row, ["reconcile_updated_at"])).getTime();
    return String(value(row, ["status"])).toUpperCase() === "PENDING" &&
      (!Number.isFinite(checkedAt) || checkedAt <= Date.now() - 60 * 1000);
  });
  if (!due) return { transaction: null };
  return withLock(function () {
    const rows = readSheet(ensureTable("Transaction_Log")).rows.filter(function (row) {
      return String(value(row, ["status"])).toUpperCase() === "PENDING";
    }).sort(function (a, b) {
      return new Date(value(a, ["updated_at"])).getTime() - new Date(value(b, ["updated_at"])).getTime();
    });
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const checkedAt = new Date(value(row, ["reconcile_updated_at"])).getTime();
      if (Number.isFinite(checkedAt) && checkedAt > Date.now() - 60 * 1000) continue;
      const messageId = String(value(row, ["message_id"]));
      const deposit = findDepositByMessageId(messageId);
      if (deposit &&
          String(value(deposit, ["sales_id"])) === String(value(row, ["sales_id"])) &&
          rowDate(value(deposit, ["tanggal", "date"])) === rowDate(value(row, ["tanggal", "date"])) &&
          Number(value(deposit, ["amount", "nominal"])) === Number(value(row, ["amount", "nominal"])) &&
          String(value(deposit, ["sender", "penginput"])) === String(value(row, ["actor_phone"]))) {
        updateTransaction(row, { status: "SAVED", updated_at: new Date() });
        return { transaction: Object.assign(transactionSummary(row), { actor_phone: String(value(row, ["actor_phone"])), status: "SAVED" }) };
      }
      const attempts = Number(value(row, ["reconcile_attempts"]) || 0) + 1;
      updateTransaction(row, { reconcile_attempts: attempts, reconcile_updated_at: new Date(), updated_at: new Date() });
      Logger.log(JSON.stringify({ event: "deposit_reconciliation", outcome: "CHECK", attempt: attempts }));
      return { transaction: Object.assign(transactionSummary(row), {
        actor_phone: String(value(row, ["actor_phone"])), status: "PENDING", reconcile_attempts: attempts
      }) };
    }
    return { transaction: null };
  });
}

function claimNextTransactionConfirmation(body) {
  const table = readSheet(ensureTable("Transaction_Log"));
  const rows = table.rows.filter(function (row) {
    const status = String(value(row, ["status"])).toUpperCase();
    const confirmation = String(value(row, ["confirmation_status"])).toUpperCase();
    return (status === "PENDING" || status === "SAVED" || status === "UNCERTAIN") && confirmation !== "SENT";
  }).sort(function (a, b) {
    return new Date(value(a, ["updated_at"])).getTime() - new Date(value(b, ["updated_at"])).getTime();
  });
  for (let i = 0; i < rows.length; i++) {
    const claim = claimTransactionConfirmation({
      message_id: String(value(rows[i], ["message_id"])),
      outbound_message_id: body.outbound_message_id
    });
    if (claim.transaction) return claim;
  }
  return { transaction: null };
}

function finishTransactionConfirmation(body) {
  return withLock(function () {
    const transaction = findTransaction(cleanMessageId(body.message_id));
    if (!transaction) return {};
    if (String(value(transaction, ["confirmation_message_id"])) !== String(body.outbound_message_id || "") ||
        String(value(transaction, ["confirmation_status"])).toUpperCase() !== "CLAIMED") return {};
    updateTransaction(transaction, {
      confirmation_status: body.success === true ? "SENT" : "PENDING",
      confirmation_updated_at: new Date(), updated_at: new Date()
    });
    Logger.log(JSON.stringify({ event: "deposit_confirmation", outcome: body.success === true ? "SENT" : "RETRY" }));
    return {};
  });
}

function saveDeposit(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone);
    const date = validDate(body.date);
    const targetPhone = normalizePhone(body.target_phone || body.actor_phone);
    const targetList = getActiveSales();
    const target = targetList.find(function (item) { return item.nomor_wa === targetPhone; });
    if (!target) throw new Error("Sales tidak ditemukan atau tidak aktif.");
    if (actor.role === "SALES" && (target.nomor_wa !== actor.nomor_wa || date !== todayJakarta())) {
      throw new Error("Sales hanya boleh memasukkan setoran sendiri untuk hari ini.");
    }
    if (actor.role !== "SALES" && actor.role !== "SUPERVISOR") throw new Error("Akses tidak diizinkan.");
    const amount = validAmount(body.amount);
    const period = getPeriodForDate(date, date === todayJakarta());
    assertWorkday(date);
    const sheet = ensureTable("Setoran");
    const table = readSheet(sheet);
    const messageId = cleanMessageId(body.message_id);
    const transaction = registerTransactionRecord(actor, target, date, amount, messageId);
    if (String(value(transaction, ["status"])).toUpperCase() === "REJECTED") {
      throw new Error("Transaksi setoran ini sudah ditolak.");
    }
    const replay = table.rows.find(function (row) {
      return String(value(row, ["message_id"])) === messageId;
    });
    if (replay) {
      const matches = depositMatchesSales(replay, target) &&
        rowDate(value(replay, ["tanggal", "date"])) === date &&
        Number(value(replay, ["amount", "nominal"])) === amount &&
        String(value(replay, ["sender", "penginput"])) === actor.nomor_wa;
      if (!matches) throw new Error("ID transaksi sudah dipakai oleh setoran yang berbeda.");
      updateTransaction(transaction, { status: "SAVED", updated_at: new Date() });
      if (actor.role === "SUPERVISOR") ensureSupervisorSaveLog(replay, actor, messageId);
      return { replay: true, deposit_id: replay.id || replay.deposit_id || "" };
    }
    const existing = table.rows.find(function (row) {
      return depositMatchesSales(row, target) &&
        rowDate(value(row, ["tanggal", "date"])) === date && isActive(value(row, ["status"]));
    });
    if (existing) {
      updateTransaction(transaction, { status: "REJECTED", updated_at: new Date() });
      throw new Error("Setoran hari ini sudah ada. Gunakan Edit setoran.");
    }
    const id = Utilities.getUuid();
    const now = new Date();
    appendObject(sheet, {
      id: id, tanggal: date, periode_id: period.id, sales_id: target.sales_id,
      sales_name: target.nama, amount: amount, sender: actor.nomor_wa,
      timestamp: now, status: "AKTIF", updated_at: now, message_id: messageId
    });
    updateTransaction(transaction, { status: "SAVED", updated_at: new Date() });
    Logger.log(JSON.stringify({ event: "deposit_reconciliation", outcome: "SAVED" }));
    if (actor.role === "SUPERVISOR") {
      appendEditLog({
        timestamp: now, deposit_id: id, sales_id: target.sales_id, sales_name: target.nama,
        tanggal: date, old_amount: 0, new_amount: amount, actor: actor.nomor_wa,
        reason: "Input setoran oleh supervisor melalui WhatsApp", message_id: messageId, status: "TERKIRIM"
      });
    }
    return { deposit_id: id };
  });
}

function editDeposit(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone);
    const date = validDate(body.date);
    const targetPhone = normalizePhone(body.target_phone || body.actor_phone);
    const targetList = actor.role === "SUPERVISOR" ? getSalesDirectory(false) : getActiveSales();
    const target = targetList.find(function (item) { return item.nomor_wa === targetPhone; });
    if (!target) throw new Error("Sales tidak ditemukan atau tidak aktif.");
    if (actor.role === "SALES" && (target.nomor_wa !== actor.nomor_wa || date !== todayJakarta())) {
      throw new Error("Sales hanya boleh mengedit setoran sendiri untuk hari ini. Hubungi supervisor untuk tanggal lain.");
    }
    if (actor.role !== "SALES" && actor.role !== "SUPERVISOR") throw new Error("Akses tidak diizinkan.");
    validAmount(body.amount);
    getPeriodForDate(date, date === todayJakarta());
    assertWorkday(date);
    const messageId = cleanMessageId(body.message_id);
    const replayLog = messageId && findEditLog(messageId);
    const replay = replayLog || (messageId && findMessage(messageId));
    if (replay && (!replayLog || String(value(replayLog, ["status"])).toUpperCase() !== "PENDING")) {
      return { replay: true, deposit_id: replay.id || replay.deposit_id || "" };
    }
    const sheet = ensureTable("Setoran");
    const table = readSheet(sheet);
    const match = table.rows.find(function (row) {
      return depositMatchesSales(row, target) &&
        rowDate(value(row, ["tanggal", "date"])) === date && isActive(value(row, ["status"]));
    });
    if (!match) throw new Error("Setoran untuk tanggal tersebut belum ada.");
    const oldAmount = replay ? validAmount(value(replay, ["old_amount", "nominal_lama"])) : validAmount(value(match, ["amount", "nominal"]));
    const newAmount = replay ? validAmount(value(replay, ["new_amount", "nominal_baru"])) : validAmount(body.amount);
    const now = new Date();
    let editLog = replay;
    if (!editLog) {
      appendEditLog({
        timestamp: now, deposit_id: value(match, ["id"]), sales_id: target.sales_id,
        sales_name: target.nama, tanggal: date, old_amount: oldAmount, new_amount: newAmount,
        actor: actor.nomor_wa,
        reason: actor.role === "SUPERVISOR" ? "Edit setoran oleh supervisor melalui WhatsApp" : "Edit setoran sendiri oleh sales",
        message_id: messageId, status: "PENDING"
      });
      editLog = findEditLog(messageId);
    }
    setRowValues(sheet, table.headers, match.rowNumber, {
      amount: newAmount, updated_at: now, message_id: messageId
    });
    if (editLog) setRowValues(getSheet("Log_Edit"), readSheet(getSheet("Log_Edit")).headers, editLog.rowNumber, { status: "TERKIRIM" });
    markDailyReportDirty(date);
    return { deposit_id: String(value(match, ["id"]) || "") };
  });
}

function getMyDeposit(body) {
  const actor = getActor(body.actor_phone);
  const target = targetForActor(actor, body.target_phone);
  const date = validDate(body.date || todayJakarta());
  const deposit = deposits().find(function (row) {
    return row.sales_id === target.sales_id && row.date === date && row.active;
  });
  return { deposit: deposit ? { amount: deposit.amount, date: deposit.date } : null };
}

function getPeriodSummary(body) {
  const actor = getActor(body.actor_phone);
  const target = targetForActor(actor, body.target_phone);
  const period = getActivePeriod(todayJakarta(), true);
  const rows = deposits().filter(function (row) {
    return row.sales_id === target.sales_id && row.date >= period.start_date && row.date <= period.end_date && row.active;
  }).sort(function (a, b) { return a.date.localeCompare(b.date); });
  const dailyTarget = period.daily_target;
  const total = rows.reduce(function (sum, row) { return sum + row.amount; }, 0);
  return {
    period: serializePeriod(period),
    days: rows.map(function (row) { return { nama: row.date, amount: row.amount, target_met: row.amount >= dailyTarget }; }),
    total: total, target: dailyTarget * period.effective_days,
    achievement_percent: percent(total, dailyTarget * period.effective_days)
  };
}

function getTeamSummary(body) {
  const actor = getActor(body.actor_phone, ["SUPERVISOR"]);
  const sales = getActiveSales();
  if (body.date) {
    const date = validDate(body.date);
    const period = getPeriodForDate(date, date === todayJakarta());
    const rows = deposits().filter(function (row) { return row.date === date && row.active; });
    const details = sales.map(function (person) {
      const deposit = rows.find(function (row) { return row.sales_id === person.sales_id; });
      return { nama: person.nama, amount: deposit ? deposit.amount : 0, target_met: !!deposit && deposit.amount >= period.daily_target };
    });
    const total = details.reduce(function (sum, row) { return sum + row.amount; }, 0);
    const target = sales.length * period.daily_target;
    return { period: serializePeriod(period), sales: details, total: total, team_target: target, achievement_percent: percent(total, target) };
  }
  const period = getActivePeriod(todayJakarta(), true);
  const all = deposits().filter(function (row) {
    return row.date >= period.start_date && row.date <= period.end_date && row.active;
  });
  const details = sales.map(function (person) {
    const total = all.filter(function (row) { return row.sales_id === person.sales_id; })
      .reduce(function (sum, row) { return sum + row.amount; }, 0);
    return { nama: person.nama, amount: total, target_met: total >= period.daily_target * period.effective_days };
  });
  const total = details.reduce(function (sum, row) { return sum + row.amount; }, 0);
  const target = sales.length * period.daily_target * period.effective_days;
  return { period: serializePeriod(period), sales: details, total: total, team_target: target, achievement_percent: percent(total, target) };
}

function getTargetInfo(body) {
  const actor = getActor(body.actor_phone, ["SALES"]);
  const date = validDate(body.date || todayJakarta());
  const period = getPeriodForDate(date, date === todayJakarta());
  const rows = deposits().filter(function (row) {
    return row.sales_id === actor.sales_id && row.date >= period.start_date && row.date <= period.end_date && row.active;
  });
  const todayRow = rows.find(function (row) { return row.date === date; });
  return {
    daily_target: period.daily_target, today_amount: todayRow ? todayRow.amount : 0,
    period_target: period.daily_target * period.effective_days,
    period_total: rows.reduce(function (sum, row) { return sum + row.amount; }, 0)
  };
}

function setDailyTarget(body) {
  return withLock(function () {
    getActor(body.actor_phone, ["SUPERVISOR"]);
    const amount = validAmount(body.amount);
    const period = getActivePeriod(todayJakarta(), true);
    period._rowNumbers.forEach(function (rowNumber) {
      setRowValues(getSheet("Periode"), period._headers, rowNumber, { daily_target: amount });
    });
    return { amount: amount };
  });
}

function setEffectiveDays(body) {
  return withLock(function () {
    getActor(body.actor_phone, ["SUPERVISOR"]);
    const days = Number(body.days);
    if (!Number.isInteger(days) || days < 1 || days > 31) throw new Error("Hari efektif harus bilangan bulat 1–31.");
    const period = getActivePeriod(todayJakarta(), true);
    period._rowNumbers.forEach(function (rowNumber) {
      setRowValues(getSheet("Periode"), period._headers, rowNumber, { effective_days: days });
    });
    return { days: days };
  });
}

function getReminderConfigAction(body) {
  const defaults = body.defaults || {};
  return { reminder: effectiveReminderConfig(defaults) };
}

function setReminderConfig(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone, ["SUPERVISOR"]);
    const messageId = cleanMessageId(body.message_id);
    const logSheet = ensureTable("Config_Log");
    const log = readSheet(logSheet);
    const existingLog = log.rows.find(function (row) {
      return String(value(row, ["message_id"])) === messageId;
    });
    if (existingLog && String(value(existingLog, ["status"])).toUpperCase() === "APPLIED") {
      return { replay: true, reminder: JSON.parse(value(existingLog, ["new_value"])) };
    }

    const config = existingLog
      ? validateReminderConfig(JSON.parse(value(existingLog, ["new_value"])))
      : validateReminderConfig(body.config || {});
    let oldConfig;
    try {
      oldConfig = effectiveReminderConfig(body.defaults || {});
    } catch (error) {
      oldConfig = null;
    }
    let auditRow = existingLog;
    if (!auditRow) {
      appendObject(logSheet, {
        timestamp: new Date(), actor: actor.nomor_wa, config_key: "REMINDER_CONFIG",
        old_value: JSON.stringify(oldConfig), new_value: JSON.stringify(config),
        message_id: messageId, status: "PENDING"
      });
      auditRow = findConfigLog(messageId);
    }
    writeSetting("REMINDER_CONFIG", JSON.stringify(config), "Pengaturan reminder terpusat");
    if (auditRow) setRowValues(logSheet, log.headers, auditRow.rowNumber, { status: "APPLIED" });
    return { reminder: config };
  });
}

function findConfigLog(messageId) {
  const table = readSheet(ensureTable("Config_Log"));
  return table.rows.find(function (row) { return String(value(row, ["message_id"])) === messageId; }) || null;
}

function getSystemCheck(body) {
  getActor(body.actor_phone, ["SUPERVISOR"]);
  const checks = [];
  function check(name, callback) {
    try {
      checks.push({ name: name, status: "OK", detail: callback() });
    } catch (error) {
      checks.push({ name: name, status: "ERROR", detail: safeError(error) });
    }
  }
  check("Sales", function () {
    const sales = getActiveSales();
    if (!sales.length) throw new Error("Belum ada sales aktif.");
    return sales.length + " sales aktif";
  });
  check("Setoran", function () {
    const table = readTable("Setoran", ["amount", "tanggal"]);
    return table.rows.length + " baris data";
  });
  check("Periode", function () {
    const period = getActivePeriod(todayJakarta(), true);
    return period.start_date + " s.d. " + period.end_date + "; " + period.effective_days +
      " hari efektif; target " + formatRupiah(period.daily_target) + "/hari";
  });
  try {
    const reminder = effectiveReminderConfig(body.defaults || {});
    checks.push({
      name: "Pengaturan reminder",
      status: reminder.source === "SPREADSHEET" ? "OK" : "WARN",
      detail: (reminder.source === "SPREADSHEET" ? "Spreadsheet" :
        reminder.source === "MIXED" ? "campuran spreadsheet/server" : "belum dipindahkan dari fallback server") +
        "; " + (reminder.enabled ? "aktif" : "nonaktif") +
        " " + reminder.start + "–" + reminder.end + ", setiap " + reminder.interval_minutes + " menit"
    });
  } catch (error) {
    checks.push({ name: "Pengaturan reminder", status: "ERROR", detail: safeError(error) });
  }
  let operations = {};
  try {
    operations.active_sales = getActiveSales().length;
    const period = getActivePeriod(todayJakarta(), true);
    operations.period = {
      start_date: period.start_date, end_date: period.end_date,
      daily_target: period.daily_target, effective_days: period.effective_days
    };
    operations.reminder = effectiveReminderConfig(body.defaults || {});
  } catch (error) {
    operations.error = safeError(error);
  }
  return { checks: checks, operations: operations };
}

function getReminderConfigHistory(body) {
  getActor(body.actor_phone, ["SUPERVISOR"]);
  const sheet = getSheetIfExists("Config_Log");
  if (!sheet || sheet.getLastRow() < 2) return { changes: [] };
  const table = readSheet(sheet);
  return {
    changes: table.rows.filter(function (row) {
      return String(value(row, ["config_key"])).toUpperCase() === "REMINDER_CONFIG" &&
        String(value(row, ["status"])).toUpperCase() === "APPLIED";
    }).slice(-5).reverse().map(function (row) {
      return {
        timestamp: value(row, ["timestamp"]),
        actor: String(value(row, ["actor"])),
        old_config: parseReminderAuditValue(value(row, ["old_value"])),
        new_config: parseReminderAuditValue(value(row, ["new_value"]))
      };
    })
  };
}

function parseReminderAuditValue(input) {
  try {
    const value = JSON.parse(input);
    return validateReminderConfig(value);
  } catch (error) {
    return null;
  }
}

function validateReminderConfig(input) {
  const enabled = input.enabled;
  const start = normalizeReminderClock(input.start);
  const end = normalizeReminderClock(input.end);
  const interval = Number(input.interval_minutes);
  function minuteOfDay(clock) {
    const match = clock.match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : -1;
  }
  const startMinute = minuteOfDay(start);
  const endMinute = minuteOfDay(end);
  if (typeof enabled !== "boolean" || startMinute < 0 || endMinute < startMinute ||
      !Number.isInteger(interval) || interval < 1 || interval > 1440) {
    throw new Error("Pengaturan reminder tidak valid. Gunakan status aktif/nonaktif, jam HH:MM berurutan, dan interval 1–1440 menit.");
  }
  return { enabled: enabled, start: start, end: end, interval_minutes: interval };
}

function normalizeReminderClock(input) {
  if (input instanceof Date && !isNaN(input.getTime())) {
    return Utilities.formatDate(input, TIME_ZONE, "HH:mm");
  }
  if (typeof input === "number" && isFinite(input) && input >= 0 && input < 1) {
    const totalMinutes = Math.round(input * 1440) % 1440;
    return String(Math.floor(totalMinutes / 60)).padStart(2, "0") + ":" +
      String(totalMinutes % 60).padStart(2, "0");
  }
  const text = String(input || "").trim();
  const match = text.match(/^([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return match ? String(Number(match[1])).padStart(2, "0") + ":" + match[2] : text;
}

function effectiveReminderConfig(defaults) {
  const stored = readSetting("REMINDER_CONFIG");
  if (stored) {
    let parsed;
    try { parsed = JSON.parse(stored); } catch (error) {
      throw new Error("Pengaturan REMINDER_CONFIG pada sheet tidak valid.");
    }
    const validated = validateReminderConfig(parsed);
    validated.source = "SPREADSHEET";
    return validated;
  }
  const legacy = {
    enabled: readSetting("REMINDER_ENABLED"),
    start: readSetting("REMINDER_START"),
    end: readSetting("REMINDER_END"),
    interval_minutes: readSetting("REMINDER_INTERVAL_MINUTES") || readSetting("REMINDER_INTERVAL")
  };
  const hasLegacy = legacy.enabled !== "" || legacy.start !== "" || legacy.end !== "" || legacy.interval_minutes !== "";
  if (hasLegacy) {
    const completeLegacy = legacy.enabled !== "" && legacy.start !== "" && legacy.end !== "" && legacy.interval_minutes !== "";
    if (legacy.enabled === "") legacy.enabled = defaults.enabled !== false;
    else if (/^(?:TRUE|ON|1|AKTIF)$/i.test(String(legacy.enabled))) legacy.enabled = true;
    else if (/^(?:FALSE|OFF|0|NONAKTIF)$/i.test(String(legacy.enabled))) legacy.enabled = false;
    else throw new Error("REMINDER_ENABLED harus ON/OFF atau TRUE/FALSE.");
    legacy.interval_minutes = Number(legacy.interval_minutes || defaults.interval_minutes);
    const validated = validateReminderConfig({
      enabled: legacy.enabled, start: legacy.start || defaults.start,
      end: legacy.end || defaults.end, interval_minutes: legacy.interval_minutes
    });
    validated.source = completeLegacy ? "SPREADSHEET" : "MIXED";
    return validated;
  }
  const fallback = validateReminderConfig({
    enabled: defaults.enabled !== false,
    start: String(defaults.start || "18:00"),
    end: String(defaults.end || "22:00"),
    interval_minutes: Number(defaults.interval_minutes || 60)
  });
  fallback.source = "ENV";
  return fallback;
}

function readSetting(key) {
  const sheet = getSheetIfExists("Pengaturan") || getSheetIfExists("Setting");
  if (!sheet || sheet.getLastRow() < 2) return "";
  const table = readSheet(sheet);
  const map = headerMap(table.headers);
  const keyColumn = findColumn(map, "parameter") === undefined ? findColumn(map, "key") : findColumn(map, "parameter");
  const valueColumn = findColumn(map, "value") === undefined ? findColumn(map, "nilai") : findColumn(map, "value");
  if (keyColumn === undefined || valueColumn === undefined) return "";
  const row = table.rows.find(function (item) {
    return String(item[normalizeHeader(table.headers[keyColumn])]).trim().toUpperCase() === key.toUpperCase();
  });
  return row ? row[normalizeHeader(table.headers[valueColumn])] : "";
}

function writeSetting(key, settingValue, description) {
  let sheet = getSheetIfExists("Pengaturan") || getSheetIfExists("Setting");
  if (!sheet) {
    sheet = getDatabaseSpreadsheet().insertSheet("Pengaturan");
    sheet.getRange(1, 1, 1, 3).setValues([["Parameter", "Nilai", "Keterangan"]]);
  }
  const table = readSheet(sheet);
  const map = headerMap(table.headers);
  const keyColumn = findColumn(map, "parameter") === undefined ? findColumn(map, "key") : findColumn(map, "parameter");
  const valueColumn = findColumn(map, "value") === undefined ? findColumn(map, "nilai") : findColumn(map, "value");
  const descriptionColumn = findColumn(map, "description") === undefined ? findColumn(map, "keterangan") : findColumn(map, "description");
  if (keyColumn === undefined || valueColumn === undefined) {
    throw new Error("Kolom Parameter/Nilai pada sheet Pengaturan tidak tersedia.");
  }
  const existing = table.rows.find(function (row) {
    return String(row[normalizeHeader(table.headers[keyColumn])]).trim().toUpperCase() === key.toUpperCase();
  });
  if (existing) {
    sheet.getRange(existing.rowNumber, valueColumn + 1).setValue(settingValue);
    if (descriptionColumn !== undefined) sheet.getRange(existing.rowNumber, descriptionColumn + 1).setValue(description);
    return;
  }
  const values = table.headers.map(function (header) {
    const name = normalizeHeader(header);
    if (name === normalizeHeader(table.headers[keyColumn])) return key;
    if (name === normalizeHeader(table.headers[valueColumn])) return settingValue;
    if (descriptionColumn !== undefined && name === normalizeHeader(table.headers[descriptionColumn])) return description;
    return "";
  });
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, values.length).setValues([values]);
}

function getReminderCandidates(body) {
  const date = validDate(body.date);
  const time = String(body.time || "");
  if (date !== todayJakarta() || !/^\d{2}:\d{2}$/.test(time)) return { sales: [] };
  const minuteOfDay = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  if (minuteOfDay > 1439) return { sales: [] };
  if (!isWorkday(date)) return { sales: [] };
  return withLock(function () {
    const sheet = ensureTable("Reminder_Log");
    const log = readSheet(sheet);
    const leaseCutoff = Date.now() - 5 * 60 * 1000;
    const slotRows = log.rows.filter(function (row) {
      return rowDate(value(row, ["tanggal", "date"])) === date &&
        String(value(row, ["waktu", "time"]) || (String(value(row, ["jam", "hour"])).padStart(2, "0") + ":00")) === time;
    });
    const already = slotRows.filter(function (row) {
      const status = String(value(row, ["status"])).toUpperCase();
      if (status === "GAGAL") return false;
      if (status !== "PENDING") return true;
      const updated = new Date(value(row, ["updated_at"])).getTime();
      return Number.isFinite(updated) && updated > leaseCutoff;
    }).map(function (row) { return String(value(row, ["sales_id"])); });
    const waiting = slotRows.some(function (row) {
      if (String(value(row, ["status"])).toUpperCase() !== "PENDING") return false;
      const updated = new Date(value(row, ["updated_at"])).getTime();
      return Number.isFinite(updated) && updated > leaseCutoff;
    });
    const depositsToday = deposits().filter(function (row) { return row.date === date && row.active; });
    const candidates = getActiveSales().filter(function (person) {
      return already.indexOf(person.sales_id) < 0 &&
        !depositsToday.some(function (row) { return row.sales_id === person.sales_id; });
    });
    candidates.forEach(function (person) {
      const pending = slotRows.find(function (row) {
        return String(value(row, ["sales_id"])) === person.sales_id && String(value(row, ["status"])).toUpperCase() === "PENDING";
      });
      if (pending) {
        setRowValues(sheet, log.headers, pending.rowNumber, { status: "PENDING", updated_at: new Date() });
        return;
      }
      appendObject(sheet, {
        tanggal: date, waktu: time, sales_id: person.sales_id, sales_name: person.nama,
        status: "PENDING", whatsapp_message_id: "", updated_at: new Date()
      });
    });
    return { sales: candidates, pending: waiting };
  });
}

function recordReminder(body) {
  return withLock(function () {
    const sheet = ensureTable("Reminder_Log");
    const table = readSheet(sheet);
    const ids = Array.isArray(body.sales_ids) ? body.sales_ids.map(String) : [];
    ids.forEach(function (id) {
      const rows = table.rows.filter(function (item) {
        return rowDate(value(item, ["tanggal", "date"])) === validDate(body.date) &&
          String(value(item, ["waktu", "time"]) || (String(value(item, ["jam", "hour"])).padStart(2, "0") + ":00")) === String(body.time || "") &&
          String(value(item, ["sales_id"])) === id;
      });
      const row = rows[rows.length - 1];
      if (row) setRowValues(sheet, table.headers, row.rowNumber, {
        status: body.success === false ? "GAGAL" : "TERKIRIM",
        whatsapp_message_id: String(body.whatsapp_message_id || ""), updated_at: new Date()
      });
    });
    return {};
  });
}


function weeklyRankingDefaults() {
  return { enabled: true, weekday: 6, time: "20:00" };
}

function getWeeklyRankingConfigAction(body) {
  if (body.actor_phone) getActor(body.actor_phone, ["SUPERVISOR"]);
  const raw = setting("WEEKLY_RANKING_CONFIG");
  const config = raw ? JSON.parse(raw) : weeklyRankingDefaults();
  if (typeof config.enabled !== "boolean" || !Number.isInteger(config.weekday) || config.weekday < 0 || config.weekday > 6 ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(config.time))) throw new Error("Konfigurasi ranking mingguan tidak valid.");
  return { config: config };
}

function setWeeklyRankingConfig(body) {
  return withLock(function () {
    const actor = getActor(body.actor_phone, ["SUPERVISOR"]);
    const messageId = cleanMessageId(body.message_id);
    const config = body.config || {};
    if (typeof config.enabled !== "boolean" || !Number.isInteger(config.weekday) || config.weekday < 0 || config.weekday > 6 ||
        !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(config.time))) throw new Error("Format ranking: aktif/nonaktif, hari 0-6, dan jam HH:MM.");
    const logSheet = ensureTable("Config_Log");
    const log = readSheet(logSheet);
    const existing = log.rows.find(function (row) { return String(value(row, ["message_id"])) === messageId; });
    if (existing) return { config: JSON.parse(value(existing, ["new_value"])) };
    const old = getWeeklyRankingConfigAction({}).config;
    const serialized = JSON.stringify({ enabled: config.enabled, weekday: config.weekday, time: config.time });
    writeSetting("WEEKLY_RANKING_CONFIG", serialized, "Jadwal ranking mingguan");
    appendObject(logSheet, {
      timestamp: new Date(), actor: actor.nomor_wa, config_key: "WEEKLY_RANKING_CONFIG",
      old_value: JSON.stringify(old), new_value: serialized, message_id: messageId, status: "APPLIED"
    });
    return { config: JSON.parse(serialized) };
  });
}

function buildWeeklyRanking(date) {
  const holidays = workdayHolidays();
  const period = getActivePeriod(date, false);
  const endDate = date < period.end_date ? date : period.end_date;
  let elapsedDays = 0;
  for (let cursor = period.start_date; cursor <= endDate; cursor = addDays(cursor, 1)) {
    if (isWorkday(cursor, holidays)) elapsedDays++;
  }
  elapsedDays = Math.min(elapsedDays, period.effective_days);
  if (!elapsedDays) return null;
  const sales = getActiveSales();
  const activeIds = sales.map(function (person) { return person.sales_id; });
  const rows = deposits().filter(function (row) {
    return activeIds.indexOf(row.sales_id) >= 0 && row.date >= period.start_date && row.date <= endDate;
  });
  const ranking = sales.map(function (person) {
    const own = rows.filter(function (row) { return row.sales_id === person.sales_id; });
    const total = own.reduce(function (sum, row) { return sum + row.amount; }, 0);
    const byDate = {};
    own.forEach(function (row) { byDate[row.date] = (byDate[row.date] || 0) + row.amount; });
    const target = period.daily_target * elapsedDays;    return {
      sales_id: person.sales_id, name: person.nama, total: total, target: target,
      achievement: percent(total, target),
      achieved_days: Math.min(elapsedDays, Object.keys(byDate).filter(function (day) {
        return isWorkday(day, holidays) && byDate[day] >= period.daily_target;
      }).length)
    };
  }).sort(function (a, b) { return b.achievement - a.achievement || b.total - a.total; });
  const total = ranking.reduce(function (sum, item) { return sum + item.total; }, 0);
  const teamTarget = ranking.length * period.daily_target * elapsedDays;
  return {
    period_id: period.id, start_date: period.start_date, end_date: endDate, effective_days: elapsedDays,
    daily_target: period.daily_target, ranking: ranking.slice(0, 3), active_sales: ranking.length,
    team_total: total, team_target: teamTarget, team_achievement: percent(total, teamTarget)
  };
}

function claimWeeklyRanking(body) {
  const date = validDate(body.date);
  if (date > todayJakarta()) return { report: null };
  const report = buildWeeklyRanking(date);
  if (!report) return { report: null, complete: true };
  const key = "WEEKLY:" + report.period_id + ":" + date;
  return claimRankingReport(key, "WEEKLY", report.period_id, report.start_date, date, report, body);
}


function finishRanking(body) {
  return withLock(function () {
    const key = String(body.report_key || "");
    const sheet = ensureTable("Ranking_Log");
    const table = readSheet(sheet);
    const row = table.rows.find(function (item) { return String(value(item, ["report_key"])) === key; });
    if (!row || String(value(row, ["status"])).toUpperCase() !== "CLAIMED") return {};
    setRowValues(sheet, table.headers, row.rowNumber, {
      status: body.success === true ? "TERKIRIM" : "GAGAL",
      whatsapp_message_id: String(body.whatsapp_message_id || value(row, ["whatsapp_message_id"]) || ""), updated_at: new Date()
    });
    return {};
  });
}

function buildPeriodEndRanking(period) {
  const holidays = workdayHolidays();
  const allSales = getSalesDirectory(false);
  const activeIds = getActiveSales().map(function (person) { return person.sales_id; });
  const rows = deposits().filter(function (row) {
    return row.date >= period.start_date && row.date <= period.end_date;
  });
  const eligible = allSales.filter(function (person) {
    return activeIds.indexOf(person.sales_id) >= 0 || rows.some(function (row) { return row.sales_id === person.sales_id; });
  });
  const target = period.daily_target * period.effective_days;
  const ranking = eligible.map(function (person) {
    const own = rows.filter(function (row) { return row.sales_id === person.sales_id; });
    const total = own.reduce(function (sum, row) { return sum + row.amount; }, 0);
    const byDate = {};
    own.forEach(function (row) { byDate[row.date] = (byDate[row.date] || 0) + row.amount; });
    const achievedDays = Math.min(period.effective_days, Object.keys(byDate).filter(function (date) {
      return isWorkday(date, holidays) && byDate[date] >= period.daily_target;
    }).length);
    return {
      sales_id: person.sales_id, name: person.nama, total: total, target: target,
      achievement: percent(total, target), achieved_days: achievedDays,
      missed_days: Math.max(0, period.effective_days - achievedDays)
    };
  }).sort(function (a, b) { return b.achievement - a.achievement || b.total - a.total; });
  const teamTotal = ranking.reduce(function (sum, person) { return sum + person.total; }, 0);
  const teamTarget = ranking.length * target;
  return {
    period_id: period.id, start_date: period.start_date, end_date: period.end_date,
    effective_days: period.effective_days, daily_target: period.daily_target,
    ranking: ranking.slice(0, 3), active_sales: activeIds.length, ranked_sales: ranking.length,
    team_total: teamTotal, team_target: teamTarget, team_achievement: percent(teamTotal, teamTarget),
    team_shortfall: Math.max(0, teamTarget - teamTotal)
  };
}

function claimNextPeriodRanking(body) {
  const periods = readTable("Periode", []).rows.map(function (row) {
    return {
      start_date: rowDate(value(row, ["start_date", "tanggal_mulai", "mulai", "start"])),
      end_date: rowDate(value(row, ["end_date", "tanggal_selesai", "selesai", "end"]))
    };
  }).filter(function (period) {
    return period.start_date && period.end_date && period.end_date <= todayJakarta();
  }).sort(function (a, b) { return a.end_date.localeCompare(b.end_date); });
  const seen = {};
  const log = getSheetIfExists("Ranking_Log");
  const entries = log ? readSheet(log).rows : [];
  let pending = false;
  for (let i = 0; i < periods.length; i++) {
    const period = getActivePeriod(periods[i].end_date, false);
    const identity = (period.id || "PERIOD") + ":" + period.start_date + ":" + period.end_date;
    if (seen[identity]) continue;
    seen[identity] = true;
    const key = "PERIOD:" + identity;
    const existing = entries.find(function (row) { return String(value(row, ["report_key"])) === key; });
    const state = rankingClaimState(existing);
    if (state === "complete") continue;
    if (state === "pending") { pending = true; continue; }
    const report = buildPeriodEndRanking(period);
    return claimRankingReport(key, "PERIOD", identity, period.start_date, period.end_date, report, body);
  }
  return { report: null, complete: !pending };
}

function rankingClaimState(existing) {
  if (!existing) return "available";
  const status = String(value(existing, ["status"])).toUpperCase();
  const updatedAt = new Date(value(existing, ["updated_at"])).getTime();
  if (status === "TERKIRIM") return "complete";
  if (Number.isFinite(updatedAt) && (
      (status === "CLAIMED" && updatedAt > Date.now() - 5 * 60 * 1000) ||
      (status === "GAGAL" && updatedAt > Date.now() - 60 * 1000))) return "pending";
  return "available";
}

// Calculate reports before taking the shared lock. Recheck the claim under lock.
function claimRankingReport(key, type, periodId, start, end, report, body) {
  return withLock(function () {
    const sheet = ensureTable("Ranking_Log");
    const table = readSheet(sheet);
    const existing = table.rows.find(function (row) { return String(value(row, ["report_key"])) === key; });
    const state = rankingClaimState(existing);
    if (state !== "available") return { report: null, complete: state === "complete" };
    const outboundId = String(value(existing, ["whatsapp_message_id"]) || body.outbound_message_id || "");
    if (!outboundId) throw new Error("ID pesan ranking tidak tersedia.");
    if (existing) setRowValues(sheet, table.headers, existing.rowNumber, {
      status: "CLAIMED", whatsapp_message_id: outboundId, updated_at: new Date()
    });
    else appendObject(sheet, {
      report_key: key, report_type: type, period_id: periodId,
      start_date: start, end_date: end, status: "CLAIMED",
      whatsapp_message_id: outboundId, updated_at: new Date()
    });
    return { report: Object.assign({ report_key: key, outbound_message_id: outboundId }, report) };
  });
}


function addDays(date, days) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function claimDailyReport(body) {
  const date = validDate(body.date);
  if (!isWorkday(date)) return { report: null };
  const log = getSheetIfExists("Daily_Report_Log");
  if (!log && date !== todayJakarta()) return { report: null };
  if (log && log.getLastRow() > 1) {
    const row = readSheet(log).rows.find(function (item) { return rowDate(value(item, ["tanggal", "date"])) === date; });
    if (row) {
      const status = String(value(row, ["status"])).toUpperCase();
      const dirty = String(value(row, ["dirty"])).toUpperCase() === "TRUE";
      const claimedAt = new Date(value(row, ["updated_at"])).getTime();
      if ((status === "TERKIRIM" && !dirty) ||
          (status === "CLAIMED" && Number.isFinite(claimedAt) && claimedAt > Date.now() - 5 * 60 * 1000)) return { report: null };
    }
  }
  const candidates = getActiveSales();
  if (!candidates.length) return { report: null };
  const depositsToday = deposits().filter(function (row) { return row.date === date && row.active; });
  if (!candidates.every(function (person) { return depositsToday.some(function (row) { return row.sales_id === person.sales_id; }); })) {
    return { report: null };
  }
  return withLock(function () {
    const sales = getActiveSales();
    if (!sales.length) return { report: null };
    const sheet = ensureTable("Daily_Report_Log");
    const table = readSheet(sheet);
    const existing = table.rows.find(function (row) { return rowDate(value(row, ["tanggal", "date"])) === date; });
    const existingStatus = existing && String(value(existing, ["status"])).toUpperCase();
    const dirty = existing && String(value(existing, ["dirty"])).toUpperCase() === "TRUE";
    const previouslySent = Boolean(existing && (value(existing, ["sent_signature"]) || existingStatus === "TERKIRIM"));
    if (date !== todayJakarta() && (!previouslySent || !dirty)) return { report: null };
    const leaseCutoff = Date.now() - 5 * 60 * 1000;
    const claimedAt = existing && new Date(value(existing, ["updated_at"])).getTime();
    if (existingStatus === "CLAIMED" && Number.isFinite(claimedAt) && claimedAt > leaseCutoff) return { report: null };
    if (existingStatus === "TERKIRIM" && !dirty) return { report: null };
    const today = deposits().filter(function (row) { return row.date === date && row.active; });
    if (!sales.every(function (person) { return today.some(function (row) { return row.sales_id === person.sales_id; }); })) {
      return { report: null };
    }
    const signature = JSON.stringify(sales.map(function (person) {
      const row = today.find(function (item) { return item.sales_id === person.sales_id; });
      return [person.sales_id, row.amount];
    }));
    const period = getPeriodForDate(date, date === todayJakarta());
    const details = sales.map(function (person) {
      const row = today.find(function (item) { return item.sales_id === person.sales_id; });
      return person.nama + ": " + formatRupiah(row.amount) + (row.amount >= period.daily_target ? " ✅" : " ❌");
    });
    const total = sales.reduce(function (sum, person) {
      const row = today.find(function (item) { return item.sales_id === person.sales_id; });
      return sum + (row ? row.amount : 0);
    }, 0);
    const target = sales.length * period.daily_target;
    const text = "📊 Rekap setoran " + date + "\n" + details.join("\n") +
      "\nTotal: " + formatRupiah(total) + "\nTarget tim: " + formatRupiah(target) +
      "\nPencapaian: " + percent(total, target) + "%";
    if (existing) setRowValues(sheet, table.headers, existing.rowNumber, {
      status: "CLAIMED", dirty: true, claim_signature: signature, updated_at: new Date()
    });
    else appendObject(sheet, {
      tanggal: date, status: "CLAIMED", whatsapp_message_id: "", updated_at: new Date(),
      dirty: true, claim_signature: signature, sent_signature: ""
    });
    return { report: { date: date, text: text, signature: signature, update: previouslySent } };
  });
}

function finishDailyReport(body) {
  return withLock(function () {
    const date = validDate(body.date);
    const sheet = ensureTable("Daily_Report_Log");
    const table = readSheet(sheet);
    const row = table.rows.find(function (item) { return rowDate(value(item, ["tanggal", "date"])) === date; });
    if (!row) throw new Error("Penanda rekap harian tidak ditemukan.");
    const signature = String(body.signature || "");
    if (!signature || String(value(row, ["claim_signature"]) || "") !== signature) return {};
    const latestSignature = dailyReportSignature(date);
    const sent = body.success === true;
    setRowValues(sheet, table.headers, row.rowNumber, {
      status: sent ? "TERKIRIM" : "GAGAL",
      whatsapp_message_id: String(body.whatsapp_message_id || ""), updated_at: new Date(),
      sent_signature: sent ? signature : value(row, ["sent_signature"]),
      dirty: !sent || latestSignature !== signature
    });
    return {};
  });
}

function claimDirtyDailyReport() {
  const sheet = getSheetIfExists("Daily_Report_Log");
  if (!sheet || sheet.getLastRow() < 2) return { report: null };
  const dates = readSheet(sheet).rows.filter(function (row) {
    const date = rowDate(value(row, ["tanggal", "date"]));
    return date && date < todayJakarta() &&
      String(value(row, ["dirty"])).toUpperCase() === "TRUE";
  }).map(function (row) { return rowDate(value(row, ["tanggal", "date"])); }).sort();
  for (let i = 0; i < dates.length; i++) {
    const result = claimDailyReport({ date: dates[i] });
    if (result.report) return result;
  }
  return { report: null };
}

function markDailyReportDirty(date) {
  const sheet = getSheetIfExists("Daily_Report_Log");
  if (!sheet || sheet.getLastRow() < 2) return;
  const table = readSheet(ensureTable("Daily_Report_Log"));
  const row = table.rows.find(function (item) { return rowDate(value(item, ["tanggal", "date"])) === date; });
  if (row) setRowValues(sheet, table.headers, row.rowNumber, { dirty: true, updated_at: new Date() });
}

function dailyReportSignature(date) {
  const sales = getActiveSales();
  if (!sales.length) return "";
  const rows = deposits().filter(function (row) { return row.date === date && row.active; });
  if (!sales.every(function (person) { return rows.some(function (row) { return row.sales_id === person.sales_id; }); })) return "";
  return JSON.stringify(sales.map(function (person) {
    const row = rows.find(function (item) { return item.sales_id === person.sales_id; });
    return [person.sales_id, row.amount];
  }));
}

function appendEditLog(data) {
  appendObject(ensureTable("Log_Edit"), data);
}

function findMessage(id) {
  const tables = ["Setoran", "Log_Edit"];
  for (let i = 0; i < tables.length; i++) {
    const sheet = ensureTable(tables[i]);
    const table = readSheet(sheet);
    const row = table.rows.find(function (item) { return String(value(item, ["message_id"]) || "") === id; });
    if (row) {
      row._table = tables[i];
      return row;
    }
  }
  return null;
}

function findEditLog(id) {
  const table = readSheet(ensureTable("Log_Edit"));
  return table.rows.find(function (row) { return String(value(row, ["message_id"]) || "") === id; }) || null;
}

function ensureSupervisorSaveLog(deposit, actor, messageId) {
  if (findEditLog(messageId)) return;
  appendEditLog({
    timestamp: value(deposit, ["timestamp"]) || new Date(),
    deposit_id: value(deposit, ["id"]), sales_id: value(deposit, ["sales_id"]),
    sales_name: value(deposit, ["sales_name"]), tanggal: rowDate(value(deposit, ["tanggal", "date"])),
    old_amount: 0, new_amount: validAmount(value(deposit, ["amount", "nominal"])), actor: actor.nomor_wa,
    reason: "Input setoran oleh supervisor melalui WhatsApp", message_id: messageId, status: "TERKIRIM"
  });
}

function deposits() {
  const table = readTable("Setoran", ["amount"]);
  const sales = readTable("Sales", ["status"]).rows.map(function (row) {
    return {
      sales_id: String(value(row, ["sales_id", "id"]) || "").trim(),
      nomor_wa: normalizePhone(value(row, ["nomor_wa", "nomor_whatsapp", "phone"]))
    };
  });
  return table.rows.map(function (row) {
    const phone = normalizePhone(value(row, ["nomor_wa", "nomor_whatsapp", "phone"]));
    const matchedSales = phone && sales.find(function (person) { return person.nomor_wa === phone; });
    return {
      id: value(row, ["id"]), sales_id: String(value(row, ["sales_id"]) || (matchedSales && matchedSales.sales_id) || "").trim(),
      date: rowDate(value(row, ["tanggal", "date"])), amount: Number(value(row, ["amount", "nominal"]) || 0),
      active: isActive(value(row, ["status"]))
    };
  }).filter(function (row) { return row.date && Number.isSafeInteger(row.amount); });
}

function activeUsers() {
  const userSheet = getSheetIfExists("User");
  const table = userSheet
    ? readTable("User", ["nomor_wa", "nama", "role", "sales_id", "status"])
    : readTable("Sales", ["nomor_wa", "nama", "role", "status"]);
  return table.rows.filter(function (row) { return isEnabled(value(row, ["status"])); })
    .map(function (row) {
      return {
        nomor_wa: normalizePhone(value(row, ["nomor_wa", "nomor_whatsapp", "phone"])),
        nama: String(value(row, ["nama", "name"]) || "").trim(),
        role: String(value(row, ["role"]) || "").trim().toUpperCase(),
        sales_id: String(value(row, ["sales_id", "id"]) || "").trim()
      };
    }).filter(function (row) { return row.nomor_wa && (row.role === "SALES" || row.role === "SUPERVISOR"); });
}

function getActor(phone, roles) {
  const normalized = normalizePhone(phone);
  if (!normalized) throw new Error("Nomor pengirim tidak valid.");
  const actor = activeUsers().find(function (user) { return user.nomor_wa === normalized; });
  if (!actor) throw new Error("Nomor pengirim tidak terdaftar atau tidak aktif.");
  if (roles && roles.indexOf(actor.role) < 0) throw new Error("Perintah ini hanya untuk supervisor.");
  return actor;
}

function targetForActor(actor, targetPhone) {
  if (actor.role === "SALES") {
    const target = getActiveSales().find(function (person) { return person.sales_id === actor.sales_id; });
    if (!target) throw new Error("Profil sales tidak aktif.");
    return target;
  }
  if (actor.role === "SUPERVISOR" && targetPhone) {
    const target = getSalesDirectory(false).find(function (person) { return person.nomor_wa === normalizePhone(targetPhone); });
    if (!target) throw new Error("Sales tidak ditemukan atau tidak aktif.");
    return target;
  }
  if (actor.role === "SUPERVISOR") throw new Error("Sales tujuan harus dipilih.");
  throw new Error("Akses tidak diizinkan.");
}

function getActivePeriod(date, mustBeActive) {
  const table = readTable("Periode", []);
  const found = table.rows.filter(function (row) {
    const start = rowDate(value(row, ["start_date", "tanggal_mulai", "mulai", "start"]));
    const end = rowDate(value(row, ["end_date", "tanggal_selesai", "selesai", "end"]));
    const active = isEnabled(value(row, ["status"]));
    return start && end && date >= start && date <= end && (!mustBeActive || active);
  });
  const groups = [];
  found.forEach(function (row) {
    const signature = JSON.stringify([
      rowDate(value(row, ["start_date", "tanggal_mulai", "mulai", "start"])),
      rowDate(value(row, ["end_date", "tanggal_selesai", "selesai", "end"])),
      Number(value(row, ["daily_target", "target_harian"]) || setting("target_harian") || DEFAULT_DAILY_TARGET),
      Number(value(row, ["effective_days", "hari_efektif"]))
    ]);
    let group = groups.find(function (items) { return items.signature === signature; });
    if (!group) {
      group = { signature: signature, rows: [] };
      groups.push(group);
    }
    group.rows.push(row);
  });
  if (groups.length > 1) {
    const rows = groups.reduce(function (result, group) {
      return result.concat(group.rows.map(function (item) { return item.rowNumber; }));
    }, []).join(", ");
    throw new Error("Tanggal " + date + " cocok dengan beberapa baris Periode: " + rows + ". Sesuaikan rentang/status dengan kalender perusahaan.");
  }
  if (!groups.length) throw new Error("Periode untuk tanggal tersebut belum dikonfigurasi.");
  const matchingRows = groups[0].rows;
  const row = matchingRows[0];
  const dailyTarget = Number(value(row, ["daily_target", "target_harian"]) || setting("target_harian") || DEFAULT_DAILY_TARGET);
  const effectiveDays = Number(value(row, ["effective_days", "hari_efektif"]));
  if (!Number.isSafeInteger(dailyTarget) || dailyTarget < 1 || !Number.isInteger(effectiveDays) || effectiveDays < 1 || effectiveDays > 31) {
    throw new Error("Target atau hari efektif pada sheet Periode tidak valid.");
  }
  const startDate = rowDate(value(row, ["start_date", "tanggal_mulai", "mulai", "start"]));
  const endDate = rowDate(value(row, ["end_date", "tanggal_selesai", "selesai", "end"]));
  const replicated = matchingRows.length > 1;
  return {
    id: replicated ? "P-" + startDate + "-" + endDate : String(value(row, ["id", "periode_id", "period_id"]) || ""),
    name: replicated ? "Periode " + startDate + " s.d. " + endDate : String(value(row, ["nama", "name"]) || ""),
    start_date: startDate,
    end_date: endDate,
    daily_target: dailyTarget, effective_days: effectiveDays,
    _rowNumber: row.rowNumber, _rowNumbers: matchingRows.map(function (item) { return item.rowNumber; }),
    _headers: table.headers
  };
}

function getPeriodForDate(date, mustBeActive) {
  return getActivePeriod(date, mustBeActive);
}

function serializePeriod(period) {
  return {
    id: period.id, name: period.name, start_date: period.start_date, end_date: period.end_date,
    daily_target: period.daily_target, effective_days: period.effective_days
  };
}

function assertWorkday(date) {
  if (!isWorkday(date)) throw new Error("Tanggal tersebut merupakan hari libur dan tidak menerima setoran.");
}

function isWorkday(date, holidays) {
  if (new Date(date + "T00:00:00Z").getUTCDay() === 0) return false;
  return (holidays || workdayHolidays()).indexOf(date) < 0;
}

function workdayHolidays() {
  return String(setting("holiday_dates") || "").split(/[,\n;]/).map(function (item) { return item.trim(); });
}

function setting(key) {
  const sheet = getSheetIfExists("Setting") || getSheetIfExists("Pengaturan");
  if (!sheet || sheet.getLastRow() < 2) return "";
  const rows = sheet.getDataRange().getValues();
  const headers = headerMap(rows[0]);
  const keyIndex = headers.key === undefined ? headers.parameter : headers.key;
  const valueIndex = headers.value === undefined ? headers.nilai : headers.value;
  if (keyIndex === undefined || valueIndex === undefined) return "";
  const row = rows.slice(1).find(function (item) { return String(item[keyIndex]).trim().toLowerCase() === key.toLowerCase(); });
  return row ? row[valueIndex] : "";
}

function depositMatchesSales(row, target) {
  const salesId = String(value(row, ["sales_id"]) || "").trim();
  if (salesId) return salesId === target.sales_id;
    return normalizePhone(value(row, ["nomor_wa", "nomor_whatsapp", "phone"])) === target.nomor_wa;
}

function todayJakarta() {
  return Utilities.formatDate(new Date(), TIME_ZONE, "yyyy-MM-dd");
}

function validDate(input) {
  const text = String(input || "");
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error("Tanggal harus berformat YYYY-MM-DD.");
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (date.toISOString().slice(0, 10) !== text) throw new Error("Tanggal kalender tidak valid.");
  return text;
}

function rowDate(value) {
  if (value instanceof Date && !isNaN(value.getTime())) return Utilities.formatDate(value, TIME_ZONE, "yyyy-MM-dd");
  const text = String(value || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return validDate(text);
  const match = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (match) return validDate(match[3] + "-" + match[2].padStart(2, "0") + "-" + match[1].padStart(2, "0"));
  return "";
}

function validAmount(value) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error("Nominal harus berupa rupiah bulat positif.");
  return amount;
}

function normalizePhone(value) {
  const phone = String(value || "").replace(/\D/g, "");
  return phone || "";
}

function cleanMessageId(value) {
  const id = String(value || "").trim();
  if (!id || id.length > 200 || /[\r\n]/.test(id)) throw new Error("ID pesan tidak valid.");
  return id;
}

function isActive(value) {
  const status = String(value === undefined ? "" : value).trim().toUpperCase();
  return status === "" || status === "AKTIF" || status === "ACTIVE" || status === "TRUE" || status === "1";
}

function isEnabled(value) {
  const status = String(value === undefined ? "" : value).trim().toUpperCase();
  return status === "AKTIF" || status === "ACTIVE" || status === "TRUE" || status === "1";
}

function percent(value, target) {
  return target > 0 ? Math.round(value * 10000 / target) / 100 : 0;
}

function formatRupiah(value) {
  return "Rp" + Number(value || 0).toLocaleString("id-ID");
}

function withLock(callback) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    const error = new Error("Layanan sedang sibuk. Coba kembali.");
    error.code = "LOCK_BUSY";
    throw error;
  }
  try { return callback(); } finally { lock.releaseLock(); }
}

function ensureTable(name) {
  let sheet = getSheetIfExists(name);
  if (!sheet) {
    sheet = getDatabaseSpreadsheet().insertSheet(name);
    sheet.getRange(1, 1, 1, TABLE_HEADERS[name].length).setValues([TABLE_HEADERS[name]]);
  } else {
    ensureHeaders(sheet, TABLE_HEADERS[name]);
  }
  return sheet;
}

function ensureHeaders(sheet, headers) {
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    return;
  }
  const current = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const normalized = headerMap(current);
  const missing = headers.filter(function (name) { return findColumn(normalized, name) === undefined; });
  if (missing.length) sheet.getRange(1, current.length + 1, 1, missing.length).setValues([missing]);
}

function getSheet(name) {
  const sheet = getSheetIfExists(name);
  if (!sheet) throw new Error("Sheet " + name + " belum tersedia.");
  return sheet;
}

function getSheetIfExists(name) {
  return getDatabaseSpreadsheet().getSheetByName(name);
}

// Web apps do not have an active spreadsheet. Open the configured database explicitly.
function getDatabaseSpreadsheet() {
  if (databaseSpreadsheet) return databaseSpreadsheet;
  const id = PropertiesService.getScriptProperties().getProperty("SPREADSHEET_ID");
  if (!id) throw new Error("Database spreadsheet belum dikonfigurasi. Jalankan configureDatabaseSpreadsheet dari editor spreadsheet.");
  try {
    databaseSpreadsheet = SpreadsheetApp.openById(id);
  } catch (error) {
    throw new Error("Database spreadsheet tidak dapat dibuka. Periksa SPREADSHEET_ID dan akses spreadsheet pada Apps Script.");
  }
  if (!databaseSpreadsheet) throw new Error("Database spreadsheet tidak dapat dibuka. Periksa SPREADSHEET_ID dan akses spreadsheet pada Apps Script.");
  return databaseSpreadsheet;
}

function readTable(name, required) {
  return validateTable(getSheet(name), required || []);
}

function readSheet(sheet) {
  return validateTable(sheet, []);
}

function validateTable(sheet, required) {
  if (sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) throw new Error("Header sheet " + sheet.getName() + " belum tersedia.");
  const values = sheet.getDataRange().getValues();
  const headers = values[0].map(String);
  const map = headerMap(headers);
  const missing = required.filter(function (name) { return findColumn(map, name) === undefined; });
  if (missing.length) throw new Error("Kolom sheet " + sheet.getName() + " belum lengkap: " + missing.join(", "));
  const rows = values.slice(1).map(function (cells, index) {
    const row = { rowNumber: index + 2 };
    headers.forEach(function (header, column) { row[normalizeHeader(header)] = cells[column]; });
    return row;
  });
  return { headers: headers, rows: rows };
}

function headerMap(headers) {
  const map = {};
  headers.forEach(function (header, index) { map[normalizeHeader(header)] = index; });
  return map;
}

function normalizeHeader(value) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

function value(row, aliases) {
  if (!row) return "";
  for (let i = 0; i < aliases.length; i++) {
    const key = normalizeHeader(aliases[i]);
    if (row[key] !== undefined) return row[key];
  }
  return "";
}

function appendObject(sheet, object) {
  const table = readSheet(sheet);
  const values = table.headers.map(function (header) {
    const names = columnNames(header);
    for (let i = 0; i < names.length; i++) {
      const key = normalizeHeader(names[i]);
      if (object[key] !== undefined) return object[key];
    }
    return "";
  });
  sheet.getRange(sheet.getLastRow() + 1, 1, 1, values.length).setValues([values]);
}

function setRowValues(sheet, headers, rowNumber, updates) {
  const map = headerMap(headers);
  Object.keys(updates).forEach(function (key) {
    const column = findColumn(map, key);
    if (column === undefined) throw new Error("Kolom " + key + " tidak tersedia pada sheet " + sheet.getName() + ".");
    sheet.getRange(rowNumber, column + 1).setValue(updates[key]);
  });
}

function columnNames(name) {
  const normalized = normalizeHeader(name);
  const group = COLUMN_GROUPS.find(function (items) { return items.map(normalizeHeader).indexOf(normalized) >= 0; });
  return group || [normalized];
}

function findColumn(map, name) {
  const names = columnNames(name);
  for (let i = 0; i < names.length; i++) {
    const index = map[normalizeHeader(names[i])];
    if (index !== undefined) return index;
  }
  return undefined;
}

function safeError(error) {
  const message = String(error && error.message || "");
  if (message.length > 240 || /Exception|Error:|at doPost|\.gs:\d+/i.test(message)) return "Permintaan tidak dapat diproses. Periksa konfigurasi sheet.";
  return message || "Permintaan tidak dapat diproses.";
}

function json(value) {
  return ContentService.createTextOutput(JSON.stringify(value))
    .setMimeType(ContentService.MimeType.JSON);
}

