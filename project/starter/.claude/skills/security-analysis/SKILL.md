---
name: security-analysis
description: Review checklist for JS/TS code that handles user input, storage, login, billing or HTML output.
---
# Security Analysis
- Input validation: check type, length and format of every external input.
- Output encoding: escape user data before inserting it into HTML; prefer textContent.
- Database access: parameterized queries only.
- Credentials: none in source code; read them from environment variables.
- Authorization: check permissions on the server (e.g. premium features).
- Logging: never log passwords, tokens or card data.
- Severity: high = exploitable; medium = defense-in-depth gap; low = hardening.
