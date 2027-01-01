# Token Galaxy

Token Galaxy as an Orca sidebar panel: read daily token usage from the default
Claude Code, Codex and DeepSeek Harness record folders on the computer running
Orca (or import user-selected, sanitized usage summary JSON), view it as a
Canvas 2D streamgraph (Galaxy or Classic) on the shared pure geometry, and
switch to an **Insights** page with ten responsive summary blocks. The read
runs in a trusted-worker background program that is written to be read-only
and makes no network requests. No estimated cost model, no animation, no
WebGL.

## What you are approving

Token Galaxy runs a background program with the same access as your user
account. Orca does not sandbox it. Technically, a program with this access can
read and change your files, use your saved logins, use the network and run
other programs. Token Galaxy is written not to do those things, and our tests
check for it, but Orca does not enforce it. The source code is public. Install
it only if you trust this repository.

**What it reads:** session record files in the default Claude Code
(`~/.claude/projects`, `~/.config/claude/projects`), Codex
(`~/.codex/sessions`, `~/.codex/archived_sessions`) and DeepSeek Harness
(`~/.dsh/sessions`) folders, on the computer running Orca. These files also
contain your conversations. The program has to open them to find the usage
entries, and keeps the date, model name, token counts, call counts and which hours of each day had activity. It reads when
you open the panel or click Refresh. Records in custom folders are not found.
Cursor records are not read automatically; Cursor usage is still imported
manually as JSON converted from its CSV export.

**What it does not read or keep:** it does not open credential, settings or
prompt-history files. It does not save conversations, titles, file paths,
project names or session IDs.

**What it saves:** daily token totals by tool and model (input, cache, output
and the total), call counts, which hours of each day had activity, your time
zone, the last update time and counts of skipped entries. Those counts also
include how many files were found, read and cached, and how many duplicate
records were seen. Model names are saved as recorded, so a private deployment
name may appear in the panel and in images you export.

**Where:** in this plugin's storage in Orca's data folder on that computer
(`plugins-data/<plugin-key>/storage.json`), not encrypted. Orca also keeps its
own log of when plugins save data; it does not include the saved values.

**Network:** Token Galaxy makes no network requests and sends your usage
nowhere.

**Whose usage:** totals cover every record found for your user account on that
computer, including use outside Orca. They are not a bill.

**Updates:** Orca asks again only when an update needs new access. Other code
changes install under your existing approval.

**Stop or delete:** find the plugin key with `orca plugin list`.
`orca plugin disable <plugin-key>` stops it and keeps saved totals.
`orca plugin uninstall <plugin-key>` removes it and its saved data. **Clear
data** deletes saved totals, but opening the panel reads your records again.
None of these delete the original records.

### Messages

First open:

> Checking this computer for Claude Code, Codex and DeepSeek Harness usage records. Read only; checks only when the panel opens or you refresh.

Clear data confirmation:

> Delete the totals saved by Token Galaxy, including imported data? Your
> original records are not touched. Opening this panel again will read them
> again. Days whose records are already gone cannot be recovered.

## Install

Requires Orca 1.4.325 or newer. The plugin requests only the `storage:own`
permission and runs as `trusted-worker` with a background `main` entry. For
production use, install a reviewed tag instead of tracking the default branch.

From the public repository:

```sh
git clone https://github.com/HumanMaxAI/token-galaxy
cd token-galaxy
git checkout v0.6.2
orca plugin install "$PWD/orca-token-galaxy"
```

Orca lists the requested permissions and prints a complete command ending in
`--approve`; run that printed command once more to finish installing. Install
the `orca-token-galaxy` subfolder, not the repository root (the repository root
has no plugin manifest).

After installing, open **Token Galaxy** in Orca's right sidebar. It asks its
trusted-worker to read the default local record folders when the panel opens
or when you refresh; it does not run a periodic background scan. You can also
click **Import JSON** and choose a usage summary JSON file. From the repository
root, generate a Claude Code summary with:

```sh
python3 scripts/claude_usage.py --out claude_usage.json
```

Then import `claude_usage.json` in the panel. The other collectors in
`scripts/` produce compatible JSON the same way: Codex with `python3
scripts/codex_usage.py --out codex_usage_export` (import
`codex_usage_export/codex_usage.json`), DeepSeek Harness with `python3
scripts/deepseek_usage.py --out deepseek_usage.json` (requires `zstd`),
OpenCode with `python3 scripts/opencode_usage.py --out opencode_usage.json`,
Antigravity (`agy`) with `python3 scripts/agy_usage.py --out agy_usage.json`,
Gemini CLI with `python3 scripts/gemini_usage.py --out gemini_cli_usage.json`,
and Cursor with `python3 scripts/cursor_usage.py path/to/cursor-export.csv
--out cursor_usage.json`. Python 3.11 or newer is required for the collectors.

To update:

```sh
cd token-galaxy
git pull
orca plugin install "$PWD/orca-token-galaxy"
```

If Orca prints a new command with `--approve`, run that printed command again.

## What is kept

Only the fields needed for the chart are normalized and stored: `date`,
`agent`, `model`, `total_tokens`, `coverage`, `timezone`, plus a content
fingerprint (`sourceId`). `provider`, `session`, `summary`, `diagnostics` and
any other input fields are ignored and never persisted.

- Codex exports without a top-level `agent` field ask the user to choose an
  agent; the agent is never guessed from model names.
- The same file imported twice is a no-op.
- A newer export for the same agent that covers an existing source's range
  replaces that source instead of accumulating.
- Partial overlaps, a narrower export inside an existing range, and different
  timezones are conflicts: the import is refused with a reason and existing
  data is unchanged.
- Input limits: 2 MiB and 20,000 `daily_by_model` rows. Invalid dates, negative
  or non-integer tokens, summary-only input, and HTML markup in model names
  are rejected.
- All data lives in this plugin's own storage (`storage:own`); the dataset is
  stored under one key and an installed bundle's optional insights string
  under another. A failed write keeps/restores the previous snapshot and shows
  an error.

## Panel

The panel follows the layout in `docs/design-prototype.html`:

- Header with **Token Galaxy**, a **Galaxy | Insights** page switch (default
  Galaxy), **Save image** (visible once data is loaded), and **Import JSON**.
  The product title **Token Galaxy** is followed by the version (`v0.6.2`) in
  small gray text beside the title and then the subtitle **My State of AI**
  (exact, no trailing period) at every panel width. The version stays visible
  on both **Galaxy** and **Insights** and on the standalone page, with or
  without data; exported PNGs keep only the title and subtitle. The chart's
  segmented controls only appear on the Galaxy page. With no data both pages
  show the Local usage card, then the same import entry and one sentence; no
  demo data.
- **Local usage** card (plugin only, above both pages): reads the default
  Claude Code, Codex and DeepSeek Harness folders when the panel opens or when
  **Refresh** is clicked, with no periodic background scan and a 120000 ms
  request timeout. Repeated clicks while a read is running do not start a
  second read. In the normal state it is one line with a green dot, the last
  update time and a small **Refresh** button; clicking the line expands the
  sources, Auto/Manual tags, description and merge rule. First read, no
  records and partial failure show the full card; partial failure names the
  failed source and keeps its previously saved rows while the other sources
  update. When automatic and manual data cover the same source and day, the
  larger whole-day total is kept and totals are never added together. Cursor
  remains manual-import only. The Local usage card is not included in Saved
  PNG images, and existing charts stay visible when a read fails.
  If a time or size limit interrupts one source, sources that finished are
  still saved and shown, the unfinished source is marked unreadable, and
  already parsed files stay in worker memory only (never written to disk) so
  the next **Refresh** continues incrementally. Automatic rows also store
  input, cache and output token totals, call counts and active-hour masks, so
  cache share, Weekly rhythm and How each tool works render from automatic
  data alone; spend stays manual-only and overlapping manual days are never
  double-counted.
- **Save image** opens a modal preview and export dialog that never changes the
  live page or its view state. It exports offline from the current data:
  - Galaxy keeps the active mode, grouping, period, style and legend isolation.
    **Wide** outputs 1920 × 1080 px and **Square** outputs 1080 × 1080 px;
    **Show total tokens** off removes every token total from the preview and
    the PNG (the statistic title becomes the model/agent count). Every Galaxy
    PNG carries the **Token Galaxy** title and **My State of AI** subtitle
    above the statistic and date range, in both sizes and both total states.
  - Insights exports **Full page** by default as one adaptive-height PNG at
    1200 CSS px @ 2× (2400 px wide), from the **Token Galaxy** / **My State of
    AI** heading through **How each tool works**, including every section,
    legend and caption below the fold. Controls, tooltips and scrollbars are
    omitted. The preview zooms
    (20%–200%, Fit width, 100%) and scrolls; viewport width and preview scroll
    position do not change the exported image.
  - **Cancel**, Escape and clicking the backdrop close without saving. Images
    over 16,384 px on an edge or 64 MP, PNG failures and save failures show an
    explicit error and a **Retry** button; nothing is cropped or silently saved.
  - **Save PNG** calls Orca's `orca.files.saveAs` with the PNG bytes, so Orca
    shows its save dialog and the plugin never learns the path. This host
    method needs a click and adds no capability to the manifest (still only
    `storage:own`); cancelled save dialogs write nothing and keep the dialog
    open with a notice. The suggested name uses the local date when Save PNG
    is clicked: `token-galaxy-by-model-YYYY-MM-DD.png` or
    `token-galaxy-by-tool-YYYY-MM-DD.png` (Square inserts `-square` before the
    date), and `token-insights-YYYY-MM-DD.png` for Insights. The save dialog
    can still change it; saving the same view again on the same day suggests
    the same name.
- **Insights** page follows `docs/insights-prototype.html` and has ten blocks:
  four totals (tokens recorded, models used, cache share, and open-weight cost
  from DeepSeek), **Top models**, **Share by lab**, **Weekly champions**,
  **Model half-lives**, **Open-weight share**, **Staying power**,
  **Open-weight cost**, **Weekly rhythm**, and **How each tool works**. At
  panel widths of 560 px or less the grid becomes a single column. Hovering or
  keyboard-focusing any bar, segment, row, or heat-map cell shows the exact
  numbers in a tooltip.
- The totals, Top models, Share by lab, Weekly champions, Model half-lives,
  Open-weight share and Staying power blocks are computed from the panel's
  imported dataset by pure functions in `src/data/insights.ts` (no Orca
  imports). Top models is a full-width bar list of the ten highest-token models
  (merged across tools, ties by model name), showing tokens, share of all
  tokens and the first-use date on hover or keyboard focus, with a subtitle
  such as `10 of 49 models, 88% of all tokens`. A company always keeps the
  same color; month labels include the year when the data crosses a year, so
  e.g. Jan 2026 and Jan 2027 never merge.
- **Weekly champions** has one bar per natural week (Monday to Sunday), with
  height equal to the winning model's share of that week's recorded tokens and
  color by model with a legend. Tied champions render as side-by-side bars with
  their shared percentage; models not in the legend still count in the
  denominator. Empty weeks stay blank, a recorded zero week gets a distinct
  zero marker, and single-source weeks in a multi-source dataset get the
  **One source** marker/legend key. Hover or click any bar or empty week to see
  the model, week date, share and any source note.
- **Model half-lives** selects up to 25 models by interval usage, orders them by
  first appearance and draws one area row per model colored by vendor. GLM
  models use the Z.ai purple (`#9887ef`) and legend label **Z.ai**; Kimi stays
  **Other**, and the other charts keep their existing lab grouping and colors.
  All rows share the true natural-week timeline and the same weekly share scale
  (never peak-aligned), with all unshown models in the denominator. Missing model-weeks
  stay blank, recorded zeros get a baseline marker, and single-source weeks get
  a shaded column and the **One source** legend key. Hovering, clicking or
  arrow keys on a row show the model, week date, share and source/zero notes.
- Open-weight cost (DeepSeek platform charges), Weekly rhythm and How each
  tool works come from the optional
  `insights` JSON string on `DEFAULT_BUNDLE` in `src/panel/default-data.ts`:
  `{"hours":number[7][24],"tools":[{"agent","input","cached","output","calls"}],"spend":[{"month":"YYYY-MM","usd","tokens"}]}`.
  A `null` `usd` means the export has no cost data for that month: it is shown
  as "—" with no bar, while `0` is a real zero.
  Monday is row 0 of `hours`, whose values are the number of days with
  activity in that weekday/hour. The field is validated section by section:
  malformed JSON or a wrong-shaped section hides only the affected blocks
  (never showing 0 or invented bars), and all names are rendered with
  `textContent`. Missing sections are never shown as zero.
- Four segmented controls: **Tokens / Balanced / Share**, **By model / By agent**,
  **Week / Month**, **Galaxy / Classic**. Default: Balanced, By model, **Month**,
  Galaxy. Every toggle keeps the total unchanged.
- **Tokens** keeps band heights strictly proportional to raw totals with one
  global scale; **Balanced** (default) compresses each period's total height to
  `sqrt(period total / highest period total) × the Tokens maximum height` while
  splitting it by true shares; **Share** normalizes each recorded period to the
  full band room (empty periods stay empty). Tooltips, totals, shares and
  keyboard values always use the real numbers, and Balanced prepends
  `Balanced: heights are compressed, hover for real numbers · ` to the summary.
- When the chart data crosses calendar years, the Galaxy and Classic timeline
  labels the first displayed tick and each new year (for example `Jan 2027`),
  skips ordinary months first when space is tight, shows both years in the
  summary range, and includes years in weekly tooltips. Charts within a single
  calendar year are unchanged.
- Hover/click tooltip shows the true period, model/agent, token count and
  share; empty periods show `No records`. Arrow keys move across periods and
  series (Left/Right period, Up/Down series).
- Legend buttons isolate a series and show **Show all** to restore; clicking
  the isolated button again also restores. Untruncated legends show `+N more`.
- Missing periods break the bands and draw the dotted center marker; they are
  never filled or reported as 0%.
- **Import JSON** opens the existing import flow: file picker, paste-JSON
  fallback, size/limits hint, and the explicit agent chooser when a file omits
  `agent`. **Clear data** lives in the same panel and requires an inline
  confirmation before stopping an in-flight read and deleting this plugin's
  manual and automatic stored totals (original record files are untouched;
  opening the panel again reads them again).
- `src/panel/default-data.ts` is intentionally empty in this repository
  (`{ id: string; files: string[]; insights?: string }`). An installed copy may
  replace `DEFAULT_BUNDLE` with an `id`, JSON `files`, and an optional
  `insights` JSON string; on startup a new id imports each file through the
  existing import rules without a dialog, skips invalid/conflicting files with
  one notice, and saves the dataset, insights string and applied id together
  (rolling both back on a failed write). Clear data removes the manual
  dataset, insights and automatic totals but keeps the applied id. An
  upgraded package that keeps the same id and only adds or changes `insights`
  applies just the new insights string without re-importing files, and does
  nothing after Clear data because there is no dataset to show.
- Model names are always plain text (`textContent`). Models and agents listed
  in the design keep the exact design RGB values; any other name gets a
  deterministic color derived from its own name. The prototype's screenshot
  URL parameters are not implemented.
- `deepseek` is shown as **DeepSeek Harness** with a green agent color,
  `opencode` as **OpenCode** with a pink agent color, `agy` as **Antigravity** with a teal agent color, `gemini-cli` as
  **Gemini CLI** with an amber agent color (both with `gemini*` models
  grouped under **Google** in Insights), and
  `cursor` as **Cursor** with a gray-purple agent color; models starting with
  `deepseek` use names such as **DeepSeek Flash**, **DeepSeek V4 Pro** and
  **DeepSeek V4 Flash** with distinct green-family colors.
- Every displayed token quantity uses millions through `formatTokens` in
  `src/render/format.ts` (for example `3,367.2M`, `0.012M`, `<0.001M`, `0M`);
  internal totals and shares still use raw integer values.

## Modules

- `src/data/import.ts`: validation, normalization, fingerprinting,
  deduplication, replacement and conflicts.
- `src/data/auto-usage.ts`: fixed automatic storage keys and shards, daily
  total validation, model-name normalization and the manual/automatic
  same-source/same-day larger-total merge rule.
- `src/worker.ts` and `src/worker/`: the trusted-worker entry (registers the
  `usage.refresh` and `usage.clear` panel request handlers and never reads on
  activation), fixed-directory
  discovery, `O_NOFOLLOW` read-only file wrapper, streaming byte-line reader
  with hard limits and Node built-in zstd, per-line validation, incremental
  in-memory cache, source aggregation, and atomic generation-indexed storage.
- `token_galaxy/opencode.py` / `scripts/opencode_usage.py`: reading an
  OpenCode database temporarily copies `opencode.db` and any non-symlink
  `-wal`/`-shm` siblings into a marked private `0700` temporary directory,
  then deletes that copy when the read finishes or on SIGINT, SIGTERM or
  SIGHUP. If the process is killed by SIGKILL (which cannot run cleanup), the
  next run removes the marked stale copy after checking it belongs to the
  current user and has the marker; copies still used by another live process
  and unmarked directories are left untouched. Cleanup after an interruption
  is best effort: if a run was stopped partway, check your temporary folder
  for a leftover `opencode-db-*` folder. The original OpenCode folder is not
  modified.
- `src/data/aggregate.ts`: Monday-start weeks and calendar months, grouped by
  model or agent; empty periods stay empty (`recorded: false`, share `null`).
- `src/data/geometry.ts`: pure Tokens / Balanced / Share band geometry using monotone
  PCHIP interpolation, exact at bucket midpoints, with runs broken at empty
  periods. Optional `roomScale` (default 1) lets the panel match the design's
  86% band room while keeping the prototype centerline range.
- `src/data/insights.ts`: pure Insights calculations, independent of Orca:
  lab/open-weight classification, top-model ranking, monthly lab stacks,
  weekly champions (ties, empty vs recorded-zero weeks, single-source gaps),
  model half-lives (top 25 by usage, first-appearance order, shared natural
  week timeline/scale, unshown-model denominator, missing vs zero cells),
  open-weight share, >=1% weekly staying power, totals, and section-by-section
  validation of the optional `insights` JSON (hours, tools, spend), with
  year-aware month labels/tooltip formatting.
- `src/render/`: drawing and label/tooltip helpers, with no `orca` imports:
  `galaxy.ts` (Canvas 2D particle renderer), `classic.ts`, `empty.ts`,
  `labels.ts`, `tooltip.ts`, `colors.ts`, `format.ts`, `order.ts`.
- `src/panel/controller.ts`: DOM-free panel state and atomic storage writes.
- `src/panel/local-usage.ts` and `src/panel/local-usage-ui.ts`: Local usage
  refresh service, worker-response and stored-data validation, automatic/manual
  same-day merge, fixed card view states and DOM rendering.
- `src/panel/local-insights.ts`: automatic summary fields mapped to the
  Python-compatible active-hours grid and per-tool table, merged with manual
  Insights sections without double counting (spend remains manual-only).
- `src/panel/app.ts` + `styles.css`: shared Galaxy/Insights DOM, responsive
  redraw and event wiring; `src/panel/index.ts` is the Orca plugin entry, and
  `src/panel/plugin-ui.ts` holds the plugin-only Import JSON / Clear data UI.
  `src/standalone/index.ts` and `src/standalone/payload.ts` mount the same
  `app.ts` code for the offline single-page HTML; the build-time esbuild tool
  (`tools/build-standalone.mjs`) bundles that source into
  `token_galaxy/standalone_template.html`.
- `src/export/`: offline PNG encoders and save adapters. `galaxy-image.ts`
  draws Wide/Square Galaxy exports with the shared geometry and renderers;
  `insights-image.ts` lays out and draws the ten Insights blocks at 1200 CSS
  px @ 2×; `limits.ts` enforces the explicit 16,384 px / 64 MP export limits;
  `save.ts` wraps the standalone blob download and Orca's `files.saveAs`.
  `src/panel/export-ui.ts` owns the Save image dialog and preview state.

## Browser test page and visual comparison

`tests/browser/panel.html` is a test-only page (never referenced by the
manifest). It defines a fake `window.orca.storage` backed by `localStorage`
before loading the compiled panel module.

For the headless screenshot run, the plugin was compiled to a temporary folder
outside the repo with `tsc -p tsconfig.json --noEmit false --outDir <tmp>`,
`styles.css` and the test page were copied next to the emitted files, and a
local static server resolved extensionless imports to `.js`. A headless
Chromium (no window, no desktop control) loaded synthetic data only and
captured 320 px and 900 px screenshots for Month, Week, Share, By agent,
Classic, tooltip, empty-period tooltip and the empty state, plus same-width
reference screenshots of `docs/design-prototype.html` with the same synthetic
rows.

Screenshots were generated outside the repository during verification and are
not kept in the repository.

Comparison notes (320 px and 900 px):

- By-agent pixels are identical; Classic differs by 1 pixel at 900 px and a few
  sub-pixel anti-aliasing pixels at 320 px; Month, Share and tooltip differ by
  at most ~0.06% of pixels (sub-pixel label/edge anti-aliasing).
- Week Galaxy has the same band geometry, colors, labels and summary, but its
  particle stipple pattern differs: the prototype stores geometry samples in
  `Float32Array` and the existing shared geometry uses `Float64Array`, so a few
  random particle-count thresholds land differently and the fixed-seed stream
  diverges afterwards. No values, shapes or layout differ.
- Intentional differences from the prototype: the prototype has no empty
  state; its Import JSON button is inert and it has no clear confirmation;
  unlisted models fall back to one gray in the prototype while this plugin
  gives each a stable distinct color; the tooltip may wrap at very narrow
  widths so it is never clipped.

Draw timing measured inside the headless browser for a full redraw
(aggregation, geometry, canvas, labels, legend; no console logging):

| Viewport | DPR | Galaxy        | Classic    |
| -------- | --- | ------------- | ---------- |
| 900 px   | 1x  | 25.5–28.4 ms  | 0.9–1.6 ms |
| 900 px   | 2x  | 92.0–111.2 ms | 1.0–3.0 ms |
| 320 px   | 1x  | 7.0–8.5 ms    | 0.5–1.2 ms |
| 320 px   | 2x  | 25.8–29.5 ms  | 0.8–1.1 ms |

These are headless Chromium measurements on macOS (Linux and Windows are not
tested yet), not a benchmark of the real Orca panel; they are reported as
measured.

## Usage scripts

The local usage collectors (`scripts/claude_usage.py`,
`scripts/codex_usage.py`, `scripts/deepseek_usage.py`,
`scripts/opencode_usage.py`, `scripts/agy_usage.py`, `scripts/gemini_usage.py`, `scripts/cursor_usage.py`) add a top-level `"active_hours"` array: sorted,
deduplicated local `"YYYY-MM-DDTHH"` hours (in `--timezone`) for records that
count toward usage. `scripts/deepseek_platform.py` adds a top-level `"spend"`
array with monthly `{"month":"YYYY-MM","usd","tokens"}`: USD `cost` values from
`cost*.csv` (other currencies ignored) and token amounts from `amount*.csv`
rows whose `type` ends in `tokens`; `usd` is `null` for a month with no valid
USD cost row. Passing both a zip export and its unpacked
folder counts each row once. All other existing output fields and values are
unchanged.

## Develop and test

```sh
orca plugin types .
tsc -p .
orca plugin test .
orca plugin check .
orca plugin validate .
```

`tsconfig.json` mirrors `.orca/types/tsconfig.json` without TypeScript 5-only
options so the system `tsc` (4.9) also passes. `fixtures/` contains synthetic
data only; tests use temporary `HOME` folders and synthetic input, and never
read real usage exports. Worker tests inject a temporary HOME (never the real
one), check the zero-dependency AST whitelist, and run the compiled worker
under Node's permission model. Automatic reads are supported on macOS/Linux;
Windows returns a fixed unsupported status instead of following links.

The Python package tests run from the repository root:

```sh
python3 -m unittest discover -s tests
```

The standalone template is rebuilt with
`npm ci && npm run build:standalone` (development-time Node.js and esbuild
only), and `docs/screenshot.png` and `docs/insights.png` are regenerated from
fictional demo data with `python3 tools/make-screenshot.py`.

## License

MIT License, Copyright (c) 2026 HumanMaxAI. See the repository root `LICENSE`.
