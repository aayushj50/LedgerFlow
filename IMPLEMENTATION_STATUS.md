# Implementation status — 2026-11-21

This is an incremental source update, **not** a full implementation of all requested features. Feature 2 (Budgets) was deliberately left unchanged.

## Changes made
- Recurring transaction generated occurrence IDs are now deterministic (`lf-recurring:<parent-id>:<YYYY-MM-DD>`), with a duplicate ID guard. This improves repeatability but **does not by itself guarantee** safe cross-device synchronization.
- Savings goals support optional target dates and linked category/account labels, and expose an archive/restore control.
- Savings goal dashboard includes a remaining-per-month estimate when a target date exists.
- Changes applied consistently to the root, www, and Android public HTML copies.
- Embedded inline JavaScript blocks checked for parse errors with Node.

## Not complete / requires further implementation and validation
- Recurring: independent rule management, auto-post vs reminders, pause/edit/delete, missed-occurrence confirmation, occurrence-vs-series edits, and robust cross-device duplicate handling.
- Attachments: on-device image compression, in-app preview, Drive-file deletion lifecycle, replacement confirmations.
- Sync: live two-device integration testing, conflict-resolution reliability, offline recovery tests.
- Accessibility: full WCAG AA audit and assistive technology testing.
- Goals: richer account/category linkage semantics and archived goal filtering.
- Other previously marked implemented features have not been end-to-end regression-tested.
- Android APK files bundled in the original archive are prebuilt and have **not** been rebuilt; rebuild with the project Android toolchain before distributing an APK.
- Do not treat the ZIP as production-certified.
