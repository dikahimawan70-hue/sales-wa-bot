# Sales WhatsApp Bot V2

WhatsApp group bot untuk monitoring setoran sales.

## Development

Environment:

- Windows PC_TEST
- Node.js LTS
- Baileys
- Google Apps Script
- Google Sheets

## Production

Target:

- Linux server
- Node.js
- PM2
- 24/7 operation

## Main Features

- Input setoran
- Edit setoran
- Sales/supervisor permissions
- Dynamic sales
- Target harian
- Periode 4-4-5
- Rekap pribadi
- Rekap tim
- Reminder hourly
- Automatic daily report
- Audit log
- HELP

## Piket loading

Pengingat piket dikirim ke grup dan menyebut petugas terjadwal jika nomor tersedia. Petugas membalas `HADIR` di grup untuk menghentikan pengingat hari itu. Bot memberi tahu jika pengirim tidak terjadwal atau konfirmasi sudah tercatat. Untuk pengingat susulan pukul 07.00 pada hari kerja berikutnya, `HADIR` mencatat konfirmasi terlambat dan mempertahankan status akhir yang sudah ditutup. Balas langsung pesan susulan agar bot dapat mengenali catatan yang dimaksud.

## Supervisor bot configuration

- `Cek sistem` performs a read-only check of WhatsApp/group reachability, the Sheets API response, active sales, Setoran data, today's company period, and reminder settings.
- `Reminder` shows the active schedule and where it comes from. Until a supervisor saves a schedule, the existing `REMINDER_*` environment values remain the fallback.
- `Preview reminder` displays the scheduled times and does not send a WhatsApp message.
- `Riwayat reminder` shows the five latest changes and the supervisor who made each change.
- `Setting reminder ON 18:00 22:00 60` stores the schedule in `Pengaturan`. Use `OFF` to pause reminder sends while preserving the configured window. Changes are recorded in `Config_Log` with the supervisor and before/after values.
- Spreadsheet reminder settings are refreshed by the running bot every five minutes; a command change applies immediately in the current process.

## Security

Sensitive files:

- `.env`
- `auth/`

must never be committed to Git.

## Setup

1. Copy `.env.example` to `.env`; fill in the existing group's ID, the deployed Apps Script URL, and a long random API secret. Keep the same secret in Apps Script **Project Settings → Script Properties** as `GOOGLE_APPS_SCRIPT_SECRET`.
2. Copy all three files in `gas/` into the same spreadsheet-bound Apps Script project. From the spreadsheet editor, run `configureDatabaseSpreadsheet()` once and grant the requested spreadsheet access. It saves the current spreadsheet ID as the `SPREADSHEET_ID` script property. It refuses to replace a different existing ID. A standalone script can instead set `SPREADSHEET_ID` in Script Properties to the intended spreadsheet ID.
3. For a new database, run `setupDatabase()` from [`gas/setupDatabase.gs`](gas/setupDatabase.gs) in the bound spreadsheet. It creates missing tabs and headers without overwriting existing rows and also configures the ID. For an existing database, `configureDatabaseSpreadsheet()` alone is sufficient. The bot reads WhatsApp numbers and roles from `Sales` (`ID`, `Nama`, `Nomor WhatsApp`, `Role`, `Status`); `Pengaturan` (`Parameter`, `Nilai`) is supported for settings. Fill `Periode` with the company's own start/end dates, effective days, target, and `AKTIF` status. The bot reads those dates directly and does not derive periods from the national calendar. Repeated rows with identical date ranges, effective days, and target are treated as copies of the same logical period. Overlapping rows with different rules remain an error. The setup intentionally does not invent sales identities or period dates. Header names may be Indonesian or English equivalents handled by the script.
4. Deploy the Apps Script project as a web app that runs as the spreadsheet owner. For an existing deployment, edit the deployment and select a new version so the web app uses the updated files. Keep `.env` and WhatsApp `auth/` local to the bot host. The web app opens the spreadsheet using `SPREADSHEET_ID` because an active spreadsheet is unavailable in web app executions.
5. `Setoran` must exist with its normal deposit columns. The Apps Script adds missing message ID and update columns without clearing existing data. It creates `Log_Edit`, `Reminder_Log`, and `Daily_Report_Log` when needed. `Setting` may contain a `key` / `value` row named `holiday_dates` with comma-separated `YYYY-MM-DD` dates; Sundays are holidays by default.

## 24/7 operation and recovery

- Use exactly one bot process for each WhatsApp session and group. On Linux, install PM2 once with `npm install --global pm2`, then run `npm ci`, `pm2 start ecosystem.config.cjs`, and `pm2 save`. Run `pm2 startup`, execute the system command it prints, then run `pm2 save` again so the process returns after a server reboot. The ecosystem file sets one forked instance and automatic process restarts. Do not run `npm run dev` on the production server.
- Keep `.env` and `auth/` readable only by the bot service account (for example, `chmod 600 .env` and `chmod 700 auth` on Linux). Keep the server awake and verify its network and disk alerts.
- Check health with `pm2 status` and `pm2 logs sales-wa-bot --lines 100`. Do not paste `.env`, `auth/`, or QR contents into logs or support messages.
- Install PM2 log rotation with `pm2 install pm2-logrotate` and review disk usage regularly; PM2 stores log files on disk by default.
- Temporary WhatsApp drops reconnect with a capped backoff. Reminder slots are retried after a stale five-minute reservation and missed due slots are processed one at a time after the bot returns. A stale daily report claim is also retried after five minutes. A send that succeeded immediately before a process crash may be delivered again when retried; WhatsApp and Sheets do not share an atomic transaction.
- Messages sent while the bot is offline are not replayed as commands. After reconnect, check the setoran/report state before resending a command.
- If the log says the WhatsApp session logged out, stop the process, run `npm start` interactively on the trusted PC_TEST host, scan the QR from WhatsApp **Linked devices**, confirm the connection, then stop the interactive copy and restart the single PM2 process. Never copy the `auth/` folder into a public or shared location.
- The bot currently accepts commands and sends reminders/recaps in the single group configured by `BOT_GROUP_ID`. Adding another group requires deciding whether all groups share the same sales, deposits, reminder schedule, and reports. Until that data boundary is specified, a second group must not be added by simply replacing the ID because that moves the bot's active group.

Run `npm test` for local parser/date and mocked Apps Script workflow checks. These tests do not connect to WhatsApp or a live spreadsheet. `src/test-write.js` is intentionally disabled: it used to write directly to the configured Sheets API. Do not use it against production data.
