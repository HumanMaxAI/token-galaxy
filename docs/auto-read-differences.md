# Automatic read: intentional differences from the Python collectors

The automatic trusted-worker reader and the Python collectors in `scripts/`
agree on the supported synthetic subset checked by
`orca-token-galaxy/tests/worker-reader.test.ts` ("same synthetic records match
Python daily-by-model totals for every source"). The following differences are
intentional and each has its own automated test.

| Difference | Why | Test |
|---|---|---|
| Only the fixed folders and fixed file-name patterns are read; third-party `*.jsonl`, credentials, settings, prompt history, sqlite and tool outputs are never opened. | Arbitrary files under the config folders are not usage records. | `worker-reader.test.ts` fixed directories and environment variables |
| A root folder may be a symlink; any symlink below a root is skipped. FIFO, sockets and directories named like a log are skipped without opening. | A folder the user linked can be read, but links inside it and special files are not followed or opened. | `worker-reader.test.ts` links, special files and replacement races |
| Tokens must be non-negative safe integers with a per-record cap of `10^10`; invalid values skip the record instead of treating them as 0. Dates must carry a timezone and fall between 2020-01-01 and local tomorrow. | Saved history is not reduced, so a bad number or date never enters storage. | `auto-usage.test.ts` date, timezone and token validation; `worker-reader.test.ts` per-record validation |
| Model names must match `^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$`; DeepSeek accepts only `name` or `org/name` and keeps `name`; other names become `unknown`. At most 200 distinct names per source (including `unknown`) are kept. | Paths, ARNs and markup are not stored, and the set of names stays bounded. | `auto-usage.test.ts` model names and colors; `worker-reader.test.ts` model names and 10,000-name storage |
| Oversized lines (>32 MiB), files, zstd windows, directory entries, file counts, decompressed totals and the 90-second refresh budget are enforced. A bad file is skipped. An explicit cancellation leaves storage unchanged; a source/time limit saves finished sources, marks the unfinished source unreadable, keeps already parsed files only in worker memory cache, and the next refresh resumes incrementally instead of restarting. | Records are streamed with hard limits. A finished source is kept when a later source hits a limit. Cancellation does not save a partial refresh. | `worker-reader.test.ts` streaming limits and robustness; `incremental.test.ts` short time limit keeps completed sources and resumes incrementally |
| Automatic rows also keep per-day/model input, cached-input, output, call-count and local-hour-mask summary numbers (no individual records or identifiers). They match the Python collectors' `summary` and `active_hours`/tools semantics and feed cache share, Weekly rhythm and How each tool works; manual/auto overlap keeps the larger source-day and never adds summary fields. | Insights needs those aggregates. Storage still has no conversation identifiers. | `auto-insights.test.ts` automatic summary fields and Insights extras match Python; automatic and manual Insights merge without double counting |
| Each Codex file's first `session_meta` line owns its session id, fork parent and model; later replayed parent `session_meta` lines never reassign the file. A malformed/orphan forked file only disqualifies itself, multi-file sessions still include every file, and forked sessions whose parent record is absent from the scan are skipped (Python `codex.py` applies the same first-line and orphan rules). | A subagent rollout replays the parent's `session_meta`. Using a later line would assign the file to the parent. A missing parent does not add the replayed usage. | `codex-sessions.test.ts` Codex multi-session_meta subagent files and split sessions; `worker-reader.test.ts` deleting the Codex parent session never raises saved totals; `tests/test_token_galaxy.py` `CodexSessionIdentityTests` |
| The time zone is fixed by the first successful read and stored with the automatic index; later refreshes reuse it even if the system time zone changes. | A later time zone would move usage between days and inflate stored history. | `worker-reader.test.ts` first refresh fixes the time zone for later refreshes |
| More than 20,000 aggregated daily-model rows for one source is rejected. | Automatic shards and keys stay bounded. | `auto-usage.test.ts` more than 20,000 aggregated rows for one source is rejected |
| Windows returns a fixed `unsupported` status before opening any file. | The read uses POSIX flags that reject following a link. Those flags are not available on Windows. | `worker-reader.test.ts` Windows is declared unsupported before opening any file |

## Release notes

- Reading a file may update its access time. The approval text does not claim
  that reading leaves no traces.
- Install a reviewed tag (`v0.6.1`) rather than tracking the default branch.
- Development dependencies stay in the repository root. `orca plugin inspect`
  lists no `node_modules`, and the plugin folder has no `node_modules`.
- `engines.orca` is `>=1.4.325`. That release is the one whose built-in Node,
  zstd support and request time limit this plugin uses.
