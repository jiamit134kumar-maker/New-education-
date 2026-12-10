# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants

1. **PII Isolation**: `/students/{uid}` contains email and mobile number. Only the owner (`request.auth.uid == uid`) or a verified admin (`isAdmin()`) may `get` it; only `isAdmin()` may `list` `/students`.
2. **Strict Class Isolation**: A student may only `get` `/daily_content/{contentKey}` if their `/students/{uid}` document exists, has `status == 'active'`, and its `class_id` strictly matches `resource.data.class_id`.
3. **Immutable Identity & Anti-Escalation**: Students cannot set `uid != request.auth.uid`, cannot register with `status != 'active'` or non-zero initial scores, cannot inject shadow fields (e.g., `role: 'admin'`), and cannot modify `uid`, `email`, `user_code`, `joined_at`, `class_id`, or `status` (except auto-unfreezing after `frozen_until` has passed).
4. **Terminal State Locking**: Once a student document reaches `status == 'exited'`, non-admin users cannot update any field on it.
5. **Verified Admin Email Spoofing Prevention**: All admin checks require `request.auth.token.email_verified == true`.
6. **Bounded Strings, Arrays & Path IDs**: Every string has an explicit `.size()` bound, arrays have explicit `.size()` bounds and first-element checks, and single-doc path IDs match `^[a-zA-Z0-9_\-]+$` (<= 128 chars).
7. **Atomic Stats Increment**: Students can only increment `app_meta/dashboard_stats.total_students` by `+1` when their own `/students/{uid}` document exists after the write.

## 2. The "Dirty Dozen" Adversarial Payloads (All Must Return `PERMISSION_DENIED`)

1. **Identity Spoofing on Create**: User `stu_1` tries to create `/students/stu_1` with `{ uid: "stu_2", ... }`.
2. **Shadow Field Injection (Ghost Admin)**: User `stu_1` tries to create `/students/stu_1` with an extra field `{ isAdmin: true }`.
3. **PII Cross-Read**: Authenticated student `stu_1` tries to `get` `/students/stu_2`.
4. **Student List Scraping**: Authenticated student `stu_1` tries to `list` `/students`.
5. **Cross-Class Content Leak**: Active Class 8 student tries to `get` `/daily_content/class_10_maths_2026-12-03` (`class_id: "class_10"`).
6. **Score Jump / Value Poisoning**: Student tries to update `progress_score` from `0` to `100` in one write (or to a string `"100"`).
7. **Self-Unfreeze Before Expiry**: Frozen student with future `frozen_until` tries to update `status` to `'active'`.
8. **Terminal State Bypass**: Exited student tries to update `progress_score` or `status` back to `'active'`.
9. **Immutable Field Tampering**: Active student tries to change `user_code` or `email` on `/students/{uid}`.
10. **Email Spoofing Attack**: User with `email: "jiamit134kumar@gmail.com"` and `email_verified: false` tries to `list` `/students` or write `/classes/class_10`.
11. **Path ID Poisoning / Resource Exhaustion**: Attacker tries to create `/students/aaaa...(200 chars)` or injects a 5KB `full_name`.
12. **Stats Tampering**: Non-admin student tries to set `app_meta/dashboard_stats.total_students` to `99999` or modify `total_exit_students`.
