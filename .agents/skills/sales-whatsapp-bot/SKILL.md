---
name: sales-whatsapp-bot
description: Use when building, changing, or reviewing this sales WhatsApp bot, including deposits, permissions, reports, periods, reminders, Google Sheets, WhatsApp connection, and deployment.
---

# Sales WhatsApp Bot

Apply this skill to implementation and review work for the sales team bot. Preserve the business rules below; ask before changing an ambiguous rule that affects money, permissions, or historical data.

## Work in this repository

1. Read the relevant source, configuration, and existing instructions before editing. Follow the repository's current structure and conventions; do not create the suggested layout below if the project already uses another one.
2. Trace every caller and affected configuration or data path for the change. Make the smallest complete change and keep existing error handling.
3. Keep command parsing deterministic JavaScript. Add no AI service, database, queue, container, or other dependency unless the task requires it.
4. Do not invent production sales, phone numbers, group IDs, secrets, or credentials. Use clearly named placeholders where examples are needed.
5. Run checks only when requested or needed to substantiate a specific claim; report what was and was not checked.

## Product and architecture

The bot runs in one sales WhatsApp group. The intended flow is WhatsApp Web through Baileys, a Node.js bot, Google Apps Script for business logic, and Google Sheets as the primary database. Use the existing WhatsApp number. Do not switch the group implementation to WhatsApp Cloud API unless explicitly requested.

Node.js owns WhatsApp connection and reconnect, message and sender identification, group filtering, command parsing, authorization, scheduling, reminders, reports, logging, and user-facing error handling. Apps Script owns business logic and Sheets access. Development is on Windows (`PC_TEST`); production is a Linux server with Node.js LTS and PM2. Keep configuration portable between them.

## Identity and access

- Process a command only after confirming it came from a group, that the group ID matches `BOT_GROUP_ID`, and that the sender maps to an active `User` by WhatsApp number. Then authorize by role.
- Ignore private chats and non-whitelisted groups unless a requested feature explicitly requires otherwise. Ignore ordinary conversation and unknown commands.
- Never identify a user by a name typed in a message. Never auto-create an unknown user; reply that the number is unregistered and to contact the supervisor.
- Roles are `SALES` and `SUPERVISOR`. Resolve active sales dynamically from stored status; never assume a fixed team size. There is one supervisor by default.
- A sales user may enter and edit their own deposit for today, view their own daily deposit, period total, recap, target, and HELP. They cannot act for another salesperson, edit a past date, view detailed team data, or change settings, periods, targets, or users.
- A supervisor may manage deposits for any salesperson and any date, view individual and team reports, change targets/effective days/periods, and activate or deactivate sales. Log every supervisor deposit change in `Log_Edit` with time, deposit ID, salesperson, date, old and new amounts, actor, and reason.
- HELP must show commands appropriate to the sender's role; do not present supervisor commands as available to sales users.

## Deposits and targets

- One active deposit per salesperson per business date. A second `Setoran` is rejected and directed to `Edit setoran`.
- Sales users can edit only today's deposit. Supervisors may edit historical dates. Reject a sales user's past-date edit with a brief explanation and refer them to the supervisor.
- Resolve salesperson identity from the sender for sales commands. Supervisor commands may identify another salesperson by name, resolved against stored sales data.
- Parse common Indonesian rupiah inputs such as `500000`, `500.000`, `500rb`, `1jt`, `1 juta`, `1,5 juta`, and `Rp500.000` into integer rupiah. Validate malformed, negative, or ambiguous amounts before writing.
- Default daily target is Rp500,000, configurable from Sheets or an authorized supervisor command. Per-person period target is `target_harian × hari_efektif`; team target is `jumlah_sales_aktif × target_harian`.
- Evaluate each person's daily target independently: amount at least the daily target passes; a prior day's surplus never offsets another day's shortfall. Team achievement compares the team's total with its target.
- Validate user, salesperson, active period, business date, workday, and duplicate deposit before inserting. Only after a successful write, calculate status and evaluate reminders and the all-sales report.

## Periods and calendar

- Use the company-configured 4-4-5 calendar. Read start/end dates, effective days, daily target, and status from the `Periode` data; do not hardcode period dates.
- Use `Asia/Jakarta` for business dates and times, regardless of the server timezone.
- Sunday is a default holiday with no deposit target or reminder. Keep the calendar configurable so company holidays or policy changes can be represented without permanently hardcoding holidays.

## Commands

Sales commands include:

```text
Setoran 750rb
Edit setoran 800rb
Setoran hari ini
Total setoran
Rekap
Target
HELP
```

Supervisor commands include:

```text
Setoran Budi 750rb
Edit setoran Budi 800rb
Edit setoran Budi 15-11-2026 800rb
Total setoran Budi
Total setoran hari ini
Rekap tim
Setting target 500000
Setting hari efektif 24
Periode
HELP
```

Treat these as examples of the required capabilities. Preserve the repository's parser syntax and existing command conventions when they differ; do not expand scope with new commands unless requested.

## Reminders and daily report

- Start group reminders at 18:00 `Asia/Jakarta`, at 60-minute intervals through 22:00 by default. Mention only active sales who have not entered a deposit, stop listing a person once they have deposited, and send no private reminders.
- Record reminder date, time, salesperson ID/name, status, and WhatsApp message ID. Use the record to prevent duplicate reminders.
- When every active salesperson has a deposit for the day, send one team recap for that day. Include each salesperson's amount and individual target status, total, team target, and team achievement. Store a daily sent marker so retries or duplicate events cannot send the recap twice.
- Do not count holidays as required deposit days. Handle an empty active team without division-by-zero or false completion.

## Storage and sensitive data

Use the existing Sheets schema if present. The logical tables are `Sales` (ID, name, status, join/leave dates), `User` (WhatsApp number, name, role, sales ID, status), `Periode` (ID, name, start/end, effective days, daily target, status), `Setoran` (ID, date, period ID, sales ID/name, amount, sender, timestamp, status, updated time), `Log_Edit`, `Setting`, and `Reminder_Log`.

Keep secrets in environment configuration, never source code. `.env`, Baileys `auth/` state, tokens, and credentials must be excluded from Git. Do not log secrets or expose stack traces, internal service details, or credentials in WhatsApp replies. Log operational events without sensitive values.

Use WhatsApp message IDs for idempotency so redelivered events cannot create duplicate deposits or repeat side effects. Handle malformed messages and API failures without crashing the bot or losing an acknowledged write. Reconnect automatically after ordinary disconnects; a revoked/invalid authentication session may require manual re-pairing.

## Change boundaries

Preserve existing user data and audit history. Do not perform destructive migrations, alter agreed business rules, or move production authentication state without explicit user direction. If code, older documentation, and this skill disagree, follow the most recently confirmed requirement; surface unresolved conflicts that affect money, access, or historical records before changing behavior.
