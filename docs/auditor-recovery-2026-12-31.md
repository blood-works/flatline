# Flatline auditor recovery drill

On 31 December 2026 the independent Blood auditor moved to Railway’s official PostgreSQL 18 image in Amsterdam. The server reported PostgreSQL 18.7. The deployed [auditor build](https://github.com/blood-works/flatline/commit/9acea269d17c8cadd585fa1110fcc89d9a88318b) connects over the private network with TLS 1.3. The eleven producers kept their SQLite databases. [Operating instructions](vessel.md#postgresql-18-and-the-initial-import) cover the connection, bootstrap, restore procedure and evidence retention limit.

## SQLite cutover

The original SQLite checkpoint and the import receipt in PostgreSQL matched at revision 27,658, last sequence 27,659. The transaction compared each field of the workflow row and all 138 retained diagnostic rows before committing. An independent read of the preserved SQLite file with its WAL confirmed the same revision, diagnostic count and SHA-256 of the serialized journal.

```text
05f5922921ef80e134532b518f161b2a2770c5787f821420dff002454a93a9a9
```

The import contained 8,865,067 completed orders, 11 service cursors and 32 pending batches. The original run and audit epochs remained 1798680936975 and 1798682419970 milliseconds since the Unix epoch. The import flag was removed and a fresh deployment resumed from PostgreSQL alone. The SQLite volume remains a frozen record at cutover. It cannot be used as a current replacement.

## Point-in-time recovery

Railway reported a completed base backup at 08:40:25 UTC. At 08:47:15 UTC, a 1.25-second share lock held the auditor tables steady while the order services continued running. A WAL switch moved that target into the archive. Once Railway reported coverage, a separate private PostgreSQL instance restored the archive to the target. PostgreSQL reported the last replayed transaction at 08:47:14.243737 UTC and stopped before a later transaction at 08:47:15.677610 UTC.

| Value | Source at target | Restore |
| --- | ---: | ---: |
| Journal revision | 27,704 | 27,704 |
| Service cursors | 11 | 11 |
| History rows including the baseline | 3 | 3 |
| Pending batches | 51 | 51 |
| Diagnostic records | 184 | 184 |
| Received | 8,880,626 | 8,880,626 |
| Completed | 8,878,462 | 8,878,462 |
| Recovered | 773,628 | 773,628 |
| Verified | 8,371,056 | 8,371,056 |
| Pre-audit completions | 507,406 | 507,406 |
| Mismatches | 0 | 0 |

Both servers returned the following identical SHA-256 for the workflow, frozen import receipt and ordered audit records. The workflow includes every release, cursor, retired interval and unfinished proof.

```text
e927c3c32e8d27d69ec1c62793bd39c73c0618086f4d04ae28fa9285dc5d6e47
```

Use the same PostgreSQL version and UTC session settings for a repeat comparison. A later checkpoint will have a different digest. The query prints no raw order evidence.

```sql
BEGIN READ ONLY;
SET LOCAL search_path = flatline_auditor;
SET LOCAL TIME ZONE 'UTC';
SELECT w.revision + 9223372036854775808 AS revision,
       encode(sha256(convert_to(jsonb_build_array(
           to_jsonb(w), to_jsonb(m),
           (SELECT jsonb_agg(a ORDER BY a.seq) FROM audit_log a)
       )::text, 'UTF8')), 'hex') AS checkpoint_digest
FROM workflows w JOIN rail_auditor_import m USING (workflow_id)
WHERE w.workflow_id = 'rail/auditor';
COMMIT;
```

The production auditor advanced to revision 27,874 during verification. The drill used read-only checks on the restored instance. Production traffic stayed on the original PostgreSQL server. The temporary database service and SSH key were removed. Railway marked the drill volume for final deletion on 2 January 2027 at 08:51 UTC.

PITR can restore the auditor’s history within the archive window. Resuming after a rewind also requires the intervening evidence from all eleven producers. Each retains 65,536 revisions. In a real recovery, check the oldest available revision on every producer before selecting a target and investigate any gap before claiming continuous verification.
