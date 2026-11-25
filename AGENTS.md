# Sales WhatsApp Bot — Codex Instructions

## Project

This repository contains the Sales WhatsApp Group Bot V2.

The project uses:

- Node.js
- Baileys
- Google Apps Script
- Google Sheets
- WhatsApp Group
- PC_TEST for development
- Linux server for production

## Required Skill

Before modifying or creating project code, read and follow:

`.agents/skills/sales-whatsapp-bot/SKILL.md`

The project skill contains the authoritative business rules.

## Priority

Follow this priority:

1. Security
2. Data correctness
3. Business rules
4. Reliability
5. Simplicity
6. Performance

## Rules

- Do not invent production credentials.
- Do not invent sales names or WhatsApp numbers.
- Do not hardcode the number of sales.
- Do not hardcode production group IDs.
- Do not commit `.env`.
- Do not commit WhatsApp authentication/session files.
- Do not expose secrets in logs or WhatsApp messages.
- Do not add AI/API services unless explicitly requested.
- Do not change business rules without approval.
- Do not upgrade major versions of critical dependencies without approval.
- Keep the implementation modular and easy to migrate from PC_TEST to production server.

## Development

Implement one feature at a time.

After every significant feature:

1. Run syntax checks.
2. Run tests.
3. Check logs.
4. Verify business rules.
5. Report what changed.

Do not claim a feature works unless it has actually been tested.
