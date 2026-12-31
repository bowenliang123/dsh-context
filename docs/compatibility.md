# Compatibility

Source wins over this page. It records only cross-release rules, red lines, and declared limitations that code and tests do not explain; for
implementation facts, read the pointed source files directly (`git -C ~/dev/deepseek-harness show dsh-v<RC>:<path>`, or this repo's file).

Pinned staged baseline combination (one exact RC per line): **`0.2.0-rc.2`, `0.2.1-rc.2`, `0.2.2-rc.1`, `0.3.0-rc.5`, `0.4.0-rc.1`** (`dsh-v` + version).
`tests/baselines.ts` is the single manifest of this set and `tests/compat/bundle.spec.ts` locks CI tag-fetch lists and manifest ranges to it;
change a baseline only there and in matching CI tag refspecs.

Last verified: **2026-12-27** (dsh-context `0.103.0`; all five pinned RC release notes, upgrade guides, and dsh sources checked; `scripts/check.sh --full`
green with 100% per-file line/function coverage; `scripts/diff-reserve.ts` `MISMATCH=0` on all five pinned tags).

Notation: ranges are semver prerelease intervals — `A..B` = `A <= v < B`, `A+` = `v >= A`, `<A` = `v < A`, bare `X` = exact `X` (all RCs).
Evidence sub-bullets take one of two forms: `dsh <range>: path (symbol)` or `repo: path (symbol)` (the range token itself is backticked;
dsh paths and symbols exist at every supported RC in range). Seams asserted in `tests/compat/` are not restated.

## 1 · Baseline matrix and admission

| Baseline RC  | Cordis  | Fold slice (`driver`)           | History verb picked by `readPageOf`          |
| ------------ | ------- | ------------------------------- | -------------------------------------------- |
| `0.2.0-rc.2` | `4.0.4` | `viewCheckpoint` (`legacy`)     | `page` (`session/page` only)                 |
| `0.2.1-rc.2` | `4.0.5` | `viewCheckpoint` (`legacy`)     | `page` (`session/page` only)                 |
| `0.2.2-rc.1` | `4.1.0` | `viewCheckpoint` (`legacy`)     | `events` (`session/page` alias also present) |
| `0.3.0-rc.5` | `4.2.1` | `data` (`getProjections` slice) | `events` (`session/page` alias also present) |
| `0.4.0-rc.1` | `4.3.0` | `data` (`getProjections` slice) | `events` (`session/page` removed)            |

- **Pinned set ≠ admitted set; adapt by shape, never version.** With `includePrerelease: true` the `>=` unions admit every `0.2.0-rc.2+` release
  (unstaged RCs included — limitation: unstaged releases lack per-release CI staging); adding a `>=` term never raises or narrows that floor.
  Keep `engines.dsh` and dsh peer unions identical and refusing `< 0.2.0-rc.2`.
  - dsh `0.2.1-rc.1+`: `packages/boot/app-boot/src/plugin-compatibility.ts` (includePrerelease)
  - repo: `package.json` (engines)
  - repo: `tests/compat/bundle.spec.ts` (supported-set)
- **Gate asymmetry and non-dsh peers.** `0.2.0` RC gate checks `@deepseek-ai/dsh`/`dsh-*` peers only; `0.2.1-rc.1+` checks own `engines.dsh` alone
  when present. Gate never checks `cordis`/`schemastery`/React peers: keep those peers covering vendored cordis `4.0.4`–`4.3.0` and schemastery
  `3.18.4`–`3.21.0` (no prerelease terms) and rely on `hoisted` + `autoInstallPeers: false` + `routeScoped` against duplicate copies.
  - dsh `0.2.0-rc.2`: `packages/boot/app-boot/src/plugin-compatibility.ts` (startsWith)
  - dsh `0.2.0-rc.2+`: `packages/boot/app-boot/src/profile-resolution/resolver.ts` (routeScoped)
- **Runtime guard and `.volatile()`.** Below-floor force-loads register fallback units, never folds; undetectable harness version fails open.
  Feature-detect `.volatile()`.
  - repo: `src/host/version.ts` (detectHarnessVersion)
  - repo: `src/host/config.ts` (volatileField)
- **Packaging red lines.** `zod` stays `^4.6.6` (GHSA-mrhx-c7xc-m3w5); duplicate zod beside harness's is safe (harness only `.parse()`s plugin
  schemas). Never direct `tailwindcss`; keep primitives-dist transitive imports in `devDependencies`; keep dsh devDeps at floor `0.2.0-rc.2`.
  - dsh `0.2.0-rc.2..0.2.2-rc.2`: `packages/session/session-projection/package.json` (4.4.3)
  - dsh `0.2.2-rc.2+`: `packages/session/session-projection/package.json` (4.6.6)
  - repo: `package.json` (devDependencies)

## 2 · Fold, events, and state integrity

- **Total fold and `case` lockstep (red line).** Fold never branches on version: unknown types return same state reference, malformed events drop
  whole, no `undefined` own values. Literal `case '<a>/<b>':` labels are regex-scanned into `foldEventTypes` lockstep — route `plugin:timeline/*`
  and canonicalized `plugin:tool/code-dispatch*` via `default`, never `case`.
  - dsh `0.2.0-rc.2+`: `packages/core/session/src/known-event-types.ts` (KNOWN_SESSION_EVENT_TYPES)
  - repo: `src/host/fold.ts` (applyTimeline)
  - repo: `tests/compat/staging.ts` (foldEventTypesFromSource)
- **Schema failure blast radius and numeric clamping (red line).** Harness parses `stateSchema`/`viewSchema` outside fold `try/catch` with no
  per-unit `viewSchema` error boundary: on `0.3+` one unit failing `viewSchema` breaks `session/control` baseline for all live sessions. Zod
  `.int()` requires safe integers and `z.number()` rejects `Infinity`, while `session.append` accepts finite `1e16` and packed `dt` sums can
  overflow `Infinity` — clamp/guard all external numeric values and sums entering state to finite safe integers.
  - dsh `0.4.0-rc.1+`: `packages/api/session-controller/src/control.ts` (projectionBaseline)
  - dsh `0.3.0-rc.1+`: `packages/session/session-projection/src/index.ts` (getProjections)
  - repo: `src/shared/decode.ts` (addSafeCount)
- **`z.record` key hygiene vs prototype-chain ids (red line).** Zod `z.record` drops `'__proto__'` own keys on parse: never materialize `'__proto__'`
  keys in `stateSchema` record maps or warm-restored state diverges (repeat `todo/write` re-emits milestones). Read external-key maps via `ownGet`
  and write via computed spread/`Object.fromEntries` so `'constructor'` ids never read inherited functions or pollute prototypes. Exception:
  `activity` internal `skills`/`cmds` tallies accept any string name because `viewSchema` strips `'__proto__'` identically on both paths.
  - dsh `0.2.0-rc.2+`: `packages/session/session-projection/src/index.ts` (stateSchema)
  - repo: `src/shared/decode.ts` (ownGet)
  - repo: `src/host/foldWorkflow.ts` (applyTodoWrite)
- **`tool/result` replace ≠ append (rule).** Default pruner (`base` on all supported RCs) emits `compaction/prune` + `tool/result` `replace` changing
  only `message.content`, keeping `<skill_content>` head. Replacements update surface (preserving replaced `tool` label) and `sums` only; never
  repeat `injects` count, inject events, or skill-name ledger.
  - dsh `0.2.0-rc.2+`: `packages/compaction/compaction-tool-result-pruner/src/index.ts` (pruneSession)
  - dsh `0.2.0-rc.2..0.3.0-rc.1`: `packages/core/session/src/surface.ts` (assertToolResultRewrite)
  - dsh `0.3.0-rc.1+`: `packages/core/session-store/src/surface.ts` (assertToolResultRewrite)
  - repo: `src/host/fold.ts` (applySurface)
- **Storage refusal vs catalog schema timing (limit).** Read opens migrate pre-V4→V4 in memory. Storage refuses unknown non-`ignorable` types
  (`job/*` on `0.2.0`) and `reason: 'fallback'` headers, not `subagent/catalog` version. Catalog zod runs in `subagentCatalog` `apply` (max literal
  `1` on `0.2.0`, `2` from `0.2.1-rc.1`, `3` with `name` from `0.2.2-rc.2`): invalid rows fold by shape on `projectionMode: 'none'`/raw `open`, fail
  projection observe (`gateway/internal`), and hit backfill harness restore as retryable `failed` `ZodError`. V3 `ignorable` `tool/code-dispatch*`
  migrates to `plugin:tool/code-dispatch*` — keep canonicalizing them.
  - dsh `0.2.0-rc.2+`: `packages/session/session-persistence/src/storage-contract.ts` (validateStoredEvents)
  - dsh `0.2.0-rc.2+`: `packages/subagent/subagent/src/catalog.ts` (oneShotCatalogSchema)
  - dsh `0.2.0-rc.2+`: `packages/session/session-format-v3-to-v4/src/extension-identities.ts` (namespaceV3OpaqueEvent)
  - repo: `src/shared/ptcEvents.ts` (canonicalPtcEventType)
- `0.2.0-rc.2..0.2.1-rc.1` **jobs/shell:** no `job/*` durable events — derive exit/timing from markers, treat hand-off acks as running. Never require
  shell `description` (`bash` execution-optional from `0.3.0-rc.4`, `pwsh` from `0.3.0-rc.5`).
  - dsh `0.2.0-rc.2+`: `packages/shell/tool-bash/src/render.ts`
  - dsh `0.3.0-rc.4+`: `packages/shell/tool-bash/src/index.ts` (description)
- `0.2.1-rc.1+` **jobs and `0.4` detach:** `job/registered`/`job/settled` logged; on `0.4` `detach()` is hub-only (no durable `job/detached`).
  - dsh `0.2.1-rc.1+`: `packages/jobs/jobs/src/types.ts` (JobRegisteredData)
  - dsh `0.4.0-rc.1+`: `packages/jobs/jobs-local/src/index.ts` (detach)
- `0.2.0-rc.2..0.2.2-rc.2` vs `0.2.2-rc.2+` **subagent labels/catalog:** before `0.2.2-rc.2` context text embeds sender Session id (resolve catalog/team
  alias, omit unresolved names); from `0.2.2-rc.2` text embeds `senderName` and catalog v3 adds `name`. Parse catalog by shape, never version.
  - dsh `0.2.0-rc.2..0.2.2-rc.2`: `packages/subagent/subagent/src/continuation-messages.ts` (sender)
  - dsh `0.2.2-rc.2+`: `packages/subagent/subagent/src/continuation-messages.ts` (senderName)
  - repo: `src/host/foldInjections.ts` (agentOfInjection)
- **CUA and `tools.include` intervals.** CUA tools: none on `0.2.0` RCs, `cua` on `0.2.1`/`0.2.2` RCs, `cua` + `cua_run_code` from `0.3.0-rc.1` (Agents on
  configured preset get `cua`, others `cua_run_code`; package `experimental/cua` → `computer-use/cua` at `0.3.0-rc.2`). Inline cursor SVG (`IconCursorOutlineRegular`
  absent on `0.2` primitives). `tools.include` absent on `0.2` RCs, from `0.3.0-rc.1` — still shape-detect (admitted prereleases may carry it).
  - dsh `0.3.0-rc.1`: `packages/experimental/cua/src/tool-registration.ts` (cua_run_code)
  - dsh `0.3.0-rc.2+`: `packages/computer-use/cua/src/tool-registration.ts` (cua_run_code)
  - dsh `0.3.0-rc.1+`: `packages/core/tools/src/index.ts` (include)
- **Message `id` and `pre-step` guard.** `id` non-empty checked at session load/seed, not live `append`. Keep `agent/pre-step` with `{ prepend: true }`
  object (boolean shorthand removed in Cordis `4.3.0`), minting ids and failing open; never pass boolean listener options.
  - dsh `0.2.0-rc.2..0.3.0-rc.1`: `packages/core/session/src/index.ts` (assertMessageEventShape)
  - dsh `0.3.0-rc.1+`: `packages/core/session/src/validation.ts` (assertMessageEventShape)
  - repo: `src/host/stepIdentity.ts` (watchStepIdentity)
- **Timeline `plugin:timeline/*` rules and limits.** `ignorable: true` outside `SessionEventMap` (no `case`, `stepBeats` excluded). Ships from `0.3.0-rc.1`
  only. Match `import`/`import-ready` by raw `callId` (`request.id` `min(1).max(128)` allows spaces). Limits: leaf-only `(treeId, id)` diffs, over-cap
  trees untracked (`timeline-tree-create` once, no task diffs), `prepared` publishes on `import-ready`, counts from diff not `receipt.tasks`.
  - dsh `0.3.0-rc.1+`: `packages/experimental/timeline/src/protocol.ts` (max)
  - dsh `0.3.0-rc.1+`: `packages/experimental/timeline/src/receipts.ts` (tasks)
  - repo: `src/host/foldWorkflow.ts` (applyTimelineImport)
- **PTC outer-only limit.** Inner calls emit `tool/ptc-dispatch*`; outer envelopes are `ptcRuns` carriers unless no inner records seen. dsh skips inner
  settle appends when `exec.agent === undefined`, writes no outer per-program count, and drops inner records on crash repair — outer-only runs are
  indistinguishable from zero-dispatch programs and never flagged incomplete.
  - dsh `0.3.0-rc.1+`: `packages/core/tool-registry-ptc/src/ptc.ts` (drainDispatches)
  - dsh `0.2.0-rc.2+`: `packages/core/session/src/repair.ts`
- **PTC skill context rule and limit.** Inner `tools.skill` writes non-surface `tool/ptc-dispatch*`; only outer `run_code` `tool/result` enters model history and may
  carry a full `<skill_content>` envelope, bare or sliced instructions, or none. Full fold only (`headOnly` stores neither `ptcSkills` nor `pendingPtcSkills`;
  `stateVersion` unchanged) attaches `ptcSkills` when a `<skill_content` envelope or a contiguous instructions span is verbatim in outer result text, storing that
  matched span text and its own token estimate (`partial: true` when shorter than full instructions or capped in length). Carriers with `ptcSkills` pin in
  `surfaceWindowOf` overflow like `skill`/`inject` nodes. Surface `sums` and `SurfaceNode` tokens/cat partition are never split, so category header `≈tokens` and
  delta/DNA counts stay surface-only while non-delta, non-DNA skill-category rows and catalog loaded badges include PTC-loaded skills. Bare-instruction matching has
  a minimum span-length floor to avoid matching incidental words; prune `replace` does not inherit prior `ptcSkills` onto replacement text.
  - dsh `0.2.0-rc.2+`: `packages/skill/skill/src/index.ts` (renderSkillContent)
  - dsh `0.3.0-rc.1+`: `packages/core/tool-registry-ptc/src/ptc.ts` (PtcInspectableValue, renderRunOutput)
  - repo: `src/host/foldPtcSkills.ts` (notePtcSkillDispatch, attachPtcSkillsForResult)
  - repo: `src/host/foldState.ts` (surfaceWindowOf)
- **`apply_patch` parser mirror.** `apply_patch` ships from `0.2.2-rc.1`; `dsh-fs-patch` is absent pre-`0.2.2` and excluded by `scripts/build.ts` allowlists, so
  `fileOps.ts` mirrors `parsePatch` locally. Grammar and `renderPatch`/`patchPresentationMeta` shapes are unchanged across the pinned `0.2.2-rc.1`–`0.4.0-rc.1` set;
  `meta.diffs` omits `before: null` creations and fresh move destinations and is not a complete file source.
  Syntax and preflight refusals throw before disk writes; first-operation zero-change refusals also throw (`isError: true`, no `meta`, `PATCH_SYNTAX`/
  `PATCH_SYMLINK_SOURCE` or `FS_*` code in `error.code`), whereas partial commits return `isError: false` with `meta.stopped: true`. Cancellation results
  (`ABORTED`) and post-execute hook blocks drop `meta` and replace content and can follow real disk writes; non-default tiny `headChars` pruning can hide
  the refusal header from `FS_*`-coded refusals.
  - dsh `0.2.2-rc.1+`: `packages/fs/fs-patch/src/parse.ts` (`parsePatch`)
  - dsh `0.2.2-rc.1+`: `packages/fs/tool-fs/src/apply-patch-output.ts` (`renderPatch`)
  - dsh `0.2.2-rc.1+`: `packages/fs/tool-fs/src/apply-patch-output.ts` (`patchPresentationMeta`)
  - dsh `0.2.2-rc.1+`: `packages/fs/tool-fs/src/apply-patch-output.ts` (`patchToolValue`)
  - dsh `0.2.2-rc.1+`: `packages/fs/tool-fs/src/apply-patch-output.ts` (`refusalError`)
  - dsh `0.2.2-rc.1+`: `packages/fs/tool-fs/src/patch/execute.ts` (`commitPatch`)
  - dsh `0.2.2-rc.1+`: `packages/core/session/src/types.ts` (`SessionEventMap`)
- **PTC inner `meta` availability.** Nested `tool/ptc-dispatch` events and client sub-call blocks omit `meta` on `0.2.0-rc.2`, so inner `grep`/`glob` per-file rows
  and exact `read` windows fall back to arguments there by shape.
  - dsh `0.2.0-rc.2`: `packages/core/tools/src/ptc.ts` (`createRunCodeTool`)
  - dsh `0.2.0-rc.2`: `packages/client/ui-chat/src/client/conversation-nodes/tool.ts` (`childResult`)
  - dsh `0.2.1-rc.2`: `packages/core/tools/src/ptc.ts` (`createRunCodeTool`)
  - dsh `0.2.1-rc.2`: `packages/client/ui-chat/src/client/conversation-nodes/tool.ts` (`childResult`)
  - dsh `0.2.2-rc.1`: `packages/core/tool-executor-ptc/src/ptc.ts` (`createRunCodeTool`)
- **PTC inner SDK declaration limits.** Inner cards parse `tools:sdk` prompt text rather than JSON Schemas (PTC `request/header` `tools` logs root
  `run_code` only). Parameter rows render only plain-object TS literals; open-object intersections (`{...} & Record<...>`), array/union parameter types,
  and Python fallback entries render full signature text instead. Only when `confine` is active (`sandboxMode !== undefined`) does `0.4.0-alpha.1+`
  `tools:sdk` omit `sandbox_permissions`/`justification`. Guidance links only to default `tool:<name>` sections because custom shared
  `ToolGuidance.section` names are not recorded per tool in `tools:sdk` text. Unrecognized `tools:sdk` text renders raw. Declaration text format and
  package paths change across intervals below (Python `renderToolsSdkPy` ships only before `0.2.3-alpha.1`, `ToolArgsMap` TS text before `0.4.0-alpha.1`,
  self-contained `Available` per-tool blocks from `0.4.0-alpha.1`).
  - dsh `0.4.0-alpha.1+`: `packages/core/tool-registry-ptc/src/ts-types.ts` (`renderToolsSdk`)
  - dsh `0.4.0-alpha.1+`: `packages/core/tool-registry-ptc/src/ts-types.ts` (`omitSandboxParameters`)
  - dsh `0.4.0-alpha.1+`: `packages/core/tool-registry-ptc/src/ts-types.ts` (`projectBindingSchema`)
  - dsh `0.2.3-alpha.3..0.4.0-alpha.1`: `packages/core/tool-registry-ptc/src/ts-types.ts` (`renderToolsSdk`)
  - dsh `0.2.3-alpha.3..0.4.0-alpha.1`: `packages/core/tool-registry-ptc/src/ts-types.ts` (`ToolArgsMap`)
  - dsh `0.2.2-alpha.2..0.2.3-alpha.3`: `packages/core/tool-executor-ptc/src/ts-types.ts` (`renderToolsSdk`)
  - dsh `0.2.2-alpha.2..0.2.3-alpha.3`: `packages/core/tool-executor-ptc/src/ts-types.ts` (`ToolArgsMap`)
  - dsh `0.2.0-rc.2..0.2.2-alpha.2`: `packages/core/tools/src/ts-types.ts` (`renderToolsSdk`)
  - dsh `0.2.0-rc.2..0.2.2-alpha.2`: `packages/core/tools/src/ts-types.ts` (`ToolArgsMap`)
  - dsh `0.2.2-alpha.2..0.2.3-alpha.1`: `packages/core/tool-executor-ptc/src/py-types.ts` (`renderToolsSdkPy`)
  - dsh `0.2.0-rc.2..0.2.2-alpha.2`: `packages/core/tools/src/py-types.ts` (`renderToolsSdkPy`)

## 3 · Metering and compaction parity

- **Mirror index (never import kernel internals).** Mirror these symbols; `fileHandleText` chip is a lower bound only.
  - dsh `0.2.0-rc.2+`: `packages/llm/token-meter/src/estimate.ts` (estimateSystemMessage)
  - dsh `0.2.0-rc.2+`: `packages/llm/llm/src/content.ts` (fileHandleText)
  - dsh `0.2.0-rc.2+`: `packages/llm/llm/src/assistant-stream.ts` (assistantStreamFirstTokenTime)
  - dsh `0.2.0-rc.2+`: `packages/client/ui-conversation/src/client/context-occupancy.ts` (contextOccupancy)
  - dsh `0.2.0-rc.2+`: `packages/client/ui-trajectory/src/client/TrajectoryTable.tsx` (throughput)
- **System estimator divergence (limit).** Plugin sums all surviving systems with v7 estimator everywhere; harness `contextBreakdown` is v7 only
  from `0.3.0-rc.1` (v5 on `0.2.0-rc.2`, v6 on `0.2.1`–`0.2.2` RCs). `diff-fold.ts` matches only `0.3.0-rc.1+` worktrees.
  - dsh `0.2.0-rc.2+`: `packages/llm/token-meter/src/breakdown-projection.ts` (contextBreakdownProjectionDefinition)
  - repo: `scripts/diff-fold.ts`
- **`reservePolicy` by shape and `configOf` limits.** Serve-time only (never in `stateSchema`); derive pressure generation from boolean `cfg.retainTail`.
  Mirror `resolveCompactSpec` code rules (`0.4` `minSummaryTokens` room check skipped iff `summarizationProvider` non-empty; guide prose looser);
  no band where it throws or `auto:false`. Limits: `web-app` isolates `compaction` per preset (root `ctx.get` misses) so first matching `ACTIVE`
  `reflect.store` config is shared across divergent custom presets (legacy defaults if none); models pressure compaction only.
  - dsh `0.4.0-rc.1+`: `packages/compaction/compaction-basic/src/config.ts` (resolveCompactSpec)
  - dsh `0.4.0-rc.1+`: `packages/compaction/compaction-basic/src/output-cap.ts` (fittedOutputCap)
  - dsh `0.2.0-rc.2+`: `packages/bundle/web-app/cordis.patch.yml` (compaction-basic)
  - repo: `src/host/reservePolicy.ts` (createReserveSource)
- **Checkpoint pairing and `omittedSeqs` (rules).** `0.4` drops `compactionRetries` and adds `<recent-messages>` quoting and `omittedSeqs` (subset of
  `shadowedSeqs` filtering summary prompt only): fold removes `shadowedSeqs` only and prices all checkpoint text in full. Pair `compaction/summary`
  `data.summary` by `compact-checkpoint` (or legacy `'plugin'`) + string `compactionId`, never `'plugin'` alone; never render raw envelope as summary.
  - dsh `0.4.0-rc.1+`: `packages/compaction/compaction-basic/src/summarizer.ts` (frameSummary)
  - dsh `0.2.0-rc.2+`: `packages/compaction/compaction-basic/src/region.ts` (commitCompactionBody)
  - repo: `src/client/historyPage.ts` (pageNodesOf)
- **Declared usage/timing limits.** `assistant/attempt` stream `usage` is booked by kernel `tokenUsage` (and headless JSON) but not plugin
  `cost`/`tokenDays`/`contextActivity` ledgers (`compaction/summary.data.usage` omitted by both). Retry TTFT/decode anchors at first attempt `firstToken`
  through final message on both plugin and `sessionStats`. Inherited seed (`session/end-seed` `inherited: true`) resets plugin `cost`/daily ledgers
  at cut while `tokenUsage` sums whole log → fork cost ≠ `tokenUsage`. `summaryKeys()` omits `wire.summary: false` units on `0.2.2+` (ignored on
  `0.2.0`/`0.2.1` RCs) — fleet occupancy uses heads and batched `snapshot`.
  - dsh `0.2.0-rc.2+`: `packages/llm/token-meter/src/usage-projection.ts` (usageOf)
  - dsh `0.2.0-rc.2+`: `packages/session/session-stats/src/projection.ts` (openStep)
  - dsh `0.2.2-rc.1+`: `packages/api/session-controller/src/list.ts` (summaryKeys)
- **Declared image/rate limits.** Images: plugin prices durable dimensions vs dsh sent dimensions after `'low'` downscale (`512²` budget on `0.2`–`0.3`
  RCs vs `544²` on `0.4`) — provider usage wins; offloaded images keep pre-offload price until compaction. Rates >1,000 tok/s hidden on step chip/curve
  only; pi-ai omits zero `cacheReadTokens`.
  - dsh `0.2.0-rc.2+`: `packages/llm/llm-deepseek/src/request-pricing.ts` (DEFAULT_LOW_DETAIL_IMAGE_PIXEL_BUDGET)
  - dsh `0.2.0-rc.2+`: `packages/compaction/compaction-image-offload/src/project-message.ts`

## 4 · Client seams, history, and remotes

- **Associated-service child faces (red line).** Never `ctx.inject` `remote.session`/`remote:session` or read `c.remote.*` (colon literals `PENDING` on
  Cordis `4.0`–`4.2`). `0.4` Cordis normalizes `.`→`:` and provides colon keys; `ctx.get` checks `ACTIVE` only. Use `watchRemoteChild` (`inject ['remote']`,
  both spellings via `c.get` and `internal/service`).
  - dsh `0.4.0-rc.1+`: `vendor/cordis/src/utils.ts` (normalizeServiceName)
  - dsh `0.2.0-rc.2+`: `vendor/cordis/src/reflect.ts` (_getImpl)
  - repo: `src/client/dshFaces.ts` (watchRemoteChild)
- **History verbs, `paginate` cut, and LiveShare.** `readPageOf` probes `events` then `page` (verbs per baseline table). Never tighten
  `{throughSeq: seq, beforeSeq: seq + 1}` (omit `maxMessages`): `paginate` cuts a backward `maxMessages` (default 50) window ending at `seq+1` that always includes adjacent
  `compaction/summary` (`seq-1`), which `pageNodesOf` pairs by `compactionId`. Read `record.event` from `value.records`. LiveShare (`0.2.2-rc.1+`) never
  decorates `session/events` and removed `withLineageAnswer` on `0.4` — never read lineage from history answers.
  - dsh `0.2.0-rc.2+`: `packages/api/session-controller/src/history.ts` (paginate)
  - dsh `0.2.2-rc.1+`: `packages/experimental/liveshare/src/endpoint-classification.ts` (reader-session-read)
  - dsh `0.2.2-rc.1..0.4.0-rc.1`: `packages/experimental/liveshare/src/host/viewer-dispatch.ts` (withLineageAnswer)
  - repo: `src/client/historyPage.ts` (pageNodesOf)
- **Subagent address and family edges.** Draw edges only for `origin === 'subagent'` (`'side'`/`'rewind'` in `SessionOrigin` from `0.3.0-rc.1` stay
  roots). Subagent history uses `{kind: 'subagent', parentSessionId, childSessionId, mode}` resolved per read via `subagentAddress` else `parentId`
  (`summary?.origin` fallback absent on `0.2.0-rc.2`, from `0.2.1-rc.1`).
  - dsh `0.2.2-rc.1+`: `packages/api/session-controller/src/types.ts` (SessionAddress)
  - dsh `0.3.0-rc.1+`: `packages/core/session/src/types.ts` (SessionOrigin)
  - repo: `src/client/dshFaces.ts` (sessionAddressOf)
- **Chat snapshot join and compaction summary.** `legacy` exists on `0.2`/`0.3` `ChatSnapshot`, removed at `0.4.0-rc.1`: `useChat` returns `legacy.nodes`
  or `s.nodes.values()` array (memoized by array identity), never `s.nodes` handle (`Object.is` bail-out). Chat `compactSummary` carries `summary` on
  `0.2` RCs, omits only `summary` from `0.3.0-rc.1` — fetch durable history on missing/detail-less nodes, render present summaries without refetch.
  - dsh `0.2.0-rc.2+`: `packages/client/ui-chat/src/client/contract/snapshot.ts` (ChatSnapshot)
  - dsh `0.2.0-rc.2..0.3.0-rc.1`: `packages/client/ui-chat/src/client/conversation-nodes/command.ts` (summary)
  - dsh `0.2.0-rc.2+`: `packages/client/ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts` (values)
  - repo: `src/client/seats.ts` (conversationNodesOf)
- `0.2.0-rc.2..0.2.2-rc.1` vs `0.2.2-rc.1+` **locale and `meta.detail`:** built-in 6-language loop and `meta.detail` start at `0.2.2-rc.1` (`0.2.0`/`0.2.1`
  only `{zh, en}` built-in → plugin's 6 extra locales render English there). `addLanguage` method exists on all lines; `LOCALE_IDS` stays `['zh','en']`
  on all lines — never use `LOCALE_IDS` as menu proof.
  - dsh `0.2.2-rc.1+`: `packages/client/locale/src/client/index.ts` (addLanguage)
  - dsh `0.2.2-rc.1+`: `packages/util/plugin-detail/src/document.ts`
  - dsh `0.2.0-rc.2+`: `packages/client/locale/src/locale-settings.ts` (LOCALE_IDS)
- `0.2.0-rc.2..0.2.2-rc.2` vs `0.2.2-rc.2+` **anchoring and portal:** never import `useAnchoredPosition` (removed at `0.2.2-rc.2`); `useDismissOnOutsidePointer`
  file moves `src/` → `src/client/` at `0.3.0-rc.1`. Portal `/context` to `document.body` (`will-change: transform` composer from `0.2.2-rc.1`).
  - dsh `0.2.0-rc.2..0.2.2-rc.2`: `packages/client/ui-primitives/src/useDismissOnOutsidePointer.ts`
  - dsh `0.3.0-rc.1+`: `packages/client/ui-primitives/src/client/useDismissOnOutsidePointer.ts`
  - dsh `0.2.2-rc.1+`: `packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css` (will-change)
- **Panel visibility and roster/navigation seams.** `conversation.session.panel.section`/`data-session-panel` only from `0.3.0-rc.1`; `hidden` folded
  bodies stay mounted (`IntersectionObserver` gating) and `useTabInfo` optional. `agentTeam` drops `members` at `0.2.2-rc.2` (synthesize from Lead's
  catalog; limit: ordinary continuable subagents also join). Use `uiWorkspace.openSession` and `pluginNavigation.openBundle` (dsh handles per-line tab
  behavior internally); mount-once checks raw `ctx.slots.entries` `context-jump` before early return. Cross-session Context-tab pre-seed needs `draft`
  string on `0.2` (`text.replace` crash otherwise), excludes `data-conversation-variant` embedded hosts (`0.3.0-rc.1+`), clicks header Context tab once.
  - dsh `0.3.0-rc.1+`: `packages/client/ui-session-panel/src/client/slots.ts`
  - dsh `0.2.2-rc.2+`: `packages/team/agent-team/src/types.ts` (enabled)
  - dsh `0.2.0-rc.2+`: `packages/client/ui-workspace/src/client/navigation.ts` (openSession)
  - dsh `0.2.0-rc.2+`: `packages/client/ui-renderer/src/client/registry.ts` (entries)
  - repo: `src/client/viewFocus.ts`
- **File open/preview limits.** `remote.desktopFiles` from `0.3.0-rc.1` (legacy RPC fallback on `0.2`/absent; loopback only). Absolute
  `dsh-resource://file/session/<id>/<abs>` via `fileAddressFor(sessionId, undefined, target)`. Limits: missing workspace leaves relative path
  (`gateway/bad-request` on `0.4`); omitted `hostId` fails non-local exec hosts after tab opens.
  - dsh `0.3.0-rc.1+`: `packages/api/workspace-files/src/desktop-files.ts`
  - dsh `0.4.0-rc.1+`: `packages/api/workspace-files/src/scope-auth.ts` (matchAuthorizedHost)
  - repo: `src/client/fileActivity.ts`
- **Styles, React, and remaining client limits.** Styles: `0.2` `claimStyles`/`removeOwnedStyles` vs `0.3.0-rc.1+` `DocumentStyles` (`meta.stylesheets`)
  — dual-publish and probe `modules.subscribeModules` (never inject `modules`); build rules live in `scripts/build.ts`; limit no `url()` in `text()`.
  React 18 on `0.2`, React 19 from `0.3.0-rc.1` (peers allow both, dev tree 18; React 19 pass manual). `/context` via `inputTriggers.registerSource`
  (`0.4` split keeps service key `inputTriggers`). Skill catalog from `message.source` (`incomplete` only from `0.2.2-rc.1`). `complete: true` prompt
  section collapses `sections` (drops plugin sections). Settlement drops `Structured result:` on `0.4` (`0.2.1`–`0.3` present, `0.2.0` neither).
  - dsh `0.3.0-rc.1+`: `packages/client/ui-renderer/src/client/styles/document-styles.ts`
  - dsh `0.3.0-rc.1+`: `packages/client/ui-react/package.json` ("react")
  - dsh `0.2.2-rc.1+`: `packages/skill/tool-skill/src/index.ts` (incomplete)
  - dsh `0.2.0-rc.2+`: `packages/core/system-prompt/src/index.ts` (complete)

## 5 · Host data plane and projection cache

- **Persistence and observation rules.** Resolve `sessionPersistence` per read via `ctx.get` on routes omitting `inject` (`ACTIVE` only); use only
  `open`/`stat`/`list`, never subclass or call `0.4`-only members (`capabilities()`/`reserveDeletion`/`drainFlushed()`/`persistenceId`). Cold observe
  with `projectionMode: 'none'`: `data.readEvents()` on `0.3+` vs `events` on `0.2` (`events` deprecated from `0.3` but full on `0.4`); read before
  `release()`.
  - dsh `0.4.0-rc.1+`: `packages/session/session-persistence/src/index.ts` (reserveDeletion)
  - dsh `0.2.0-rc.2+`: `packages/session-query/session-query/src/observation.ts` (SessionObservation)
- **Cold-read and backfill limits.** Without `compaction-image-offload` its projection hook is absent, so `observeSession` throws
  `SESSION_QUERY_CORRUPT_SESSION` on `image/offload` logs — only `fleet-series` rescues via raw `open` + `interruptedTurnClosers` (`/detail`/`/facts`/
  `/commands` do not rescue). From `0.3.0-rc.1` JSONL `open('read')` joins `closeCompletion` (no signal on join); pre-V4 `stat` computes corpus-wide
  `historicalCorpusRevision`. SQLite `SESSION_STORAGE_LOCKED` stays `failed` while other `SESSION_STORAGE_*` are `unreadable`; catalog `ZodError`
  counts `failed`. Warm-row reuse keys on file identity/`revision`; `persistenceId` scopes `revision` only on `0.4` (identity-preserving rewrites can
  serve stale rows; unidentifiable rows rebuild cold).
  - dsh `0.2.0-rc.2+`: `packages/compaction/compaction-image-offload/src/index.ts` (registerMessageProjection)
  - dsh `0.3.0-rc.1+`: `packages/session/session-persistence-jsonl/src/index.ts` (closeCompletion)
  - dsh `0.3.0-rc.1+`: `packages/session/session-persistence-sqlite/src/sqlite.ts` (SESSION_STORAGE_LOCKED)
  - repo: `src/host/overviewCache.ts` (identityKey)
- **Cache faces and `stateVersion` red lines.** Bump `stateVersion` iff later events cannot backfill; serve-time/additive fields need none. Dsh skips
  `row.ver !== def.stateVersion` rows before parse — never write cache rows with an older `stateVersion` expecting reuse (no row-rewrite migrations).
  `0.2` uses `restore`/`viewCheckpoint` + `cachedSnapshot`/`coldSnapshot` (write-back fire-and-forget — never trust cache presence); from `0.3.0-rc.1`
  `sessionProjections` uses `getProjections`/`getProjectionsFromCache` and `sessionProjectionCache` `checkpointRowsFor*` (still seeds cold `open` and
  cold history/list reads). Await handles on `0.2.2+` (keyed `stateOf` deprecated from `0.2.2`, fine on `0.2.0`/`0.2.1`).
  - dsh `0.2.0-rc.2..0.3.0-rc.1`: `packages/session/session-projection/src/index.ts` (viewCheckpoint)
  - dsh `0.3.0-rc.1+`: `packages/session/session-projection/src/index.ts` (getProjectionsFromCache)
  - dsh `0.3.0-rc.1+`: `packages/session/session-projection-cache/src/index.ts` (checkpointRowsForHeader)
  - repo: `src/host/faces.ts` (cachedFaceOf)

- **Tool source labels resolve registration provenance, never a static name-to-package table.** Tools from preset child plugins register in
  `ScopedLayers` scope layers rather than `global`, and static name maps mislabel config-renamed or third-party-overridden tools. Prefer call-site stack package names
  (skipping `self`, `selfPackage`, Cordis and `cordis-host-runner` framework/`sandboxRegisterTool` frames) over Loader `Symbol.for('cordis.entry')` on a traced
  receiver's `ctx` (rebound by `createTraceable`/`createShadow`): `createScope` contexts such as `agent.ctx` inherit an unrelated scope/loop entry through their
  prototype chain. Traced context entry, fiber name, and `lastReader` fallbacks apply only when the stack names no external package; untraced raw receivers never read
  the service's own `ctx`. Declared limits: MCP names use `mcp:<server>`; `run_code` is barred by `RUN_CODE_NAME` from `tools.register` on every line (installed via
  `setRoot` from `0.2.3-alpha.3+`, and via PTC transport before) and uses a version-sliced package (`dsh-tools` `<0.2.2-alpha.2`, `dsh-tool-executor-ptc`
  `0.2.2-alpha.2..0.2.3-alpha.3`, `dsh-tool-registry-ptc` `0.2.3-alpha.3+`) only when no live record owns it; `tools.include` is shape-detected (absent
  `<0.2.3-alpha.3`); `ownerOf(name)` resolves unscoped by name (concurrent same-name owners across scopes/presets and unscoped `source.get(name)` lookups collapse to
  one winner); tools registered on the tracked root `ToolsService` instance before attribution first wraps it in this process have no recorded owner, and all
  unknown/unattributed names uniformly return `UNKNOWN_TOOL_SOURCE` (never guessed packages or blank-vs-unknown splits). Labels resolve at view/serve time and never
  alter `contextHeaders` `stateSchema` or `stateVersion`.
  - dsh `0.2.0-rc.2+`: `packages/core/tools/src/index.ts` (register, RUN_CODE_NAME)
  - dsh `0.2.0-rc.2+`: `packages/core/scope/src/store.ts` (ScopedLayers)
  - dsh `0.2.0-rc.2+`: `packages/core/scope/src/index.ts` (createScope)
  - dsh `0.2.0-rc.2+`: `vendor/cordis/src/utils.ts` (createTraceable, createShadow, createShadowMethod)
  - dsh `0.2.0-rc.2+`: `vendor/loader/src/config/entry.ts` (key)
  - dsh `0.2.0-rc.2+`: `packages/extensions/cordis-host-runner/src/guard.ts` (sandboxRegisterTool)
  - dsh `0.2.3-alpha.3+`: `packages/core/tools/src/index.ts` (include, setRoot)
  - dsh `0.2.0-rc.2..0.2.2-alpha.2`: `packages/core/tools/src/ptc.ts` (createRunCodeTool)
  - dsh `0.2.2-alpha.2..0.2.3-alpha.1`: `packages/core/tool-executor-ptc/src/ptc.ts` (createRunCodeTool)
  - dsh `0.2.3-alpha.1..0.2.3-alpha.3`: `packages/core/tool-executor-ptc/src/run-code.ts` (createRunCodeTool)
  - dsh `0.2.3-alpha.3+`: `packages/core/tool-registry-ptc/src/ptc.ts` (createRunCodeTransport)
  - repo: `src/host/attribution.ts` (resolveOwner, ownerFromState)
  - repo: `src/host/toolSources.ts` (runCodeSourceOf)

## Verification

Automated checks live in `tests/compat/` over `tests/baselines.ts` and run in CI (need `DSH_REPO` and built `lib/`; `CI` fails on skip or missing tags).
Performance measurements required by `docs/host-client-principles.md` belong in PR/commit records (`scripts/memory-bench/`), not here.

Manual differentials: `bun scripts/diff-fold.ts <plain.jsonl>...` against a v7 (`0.3.0-rc.1+`) `DSH_REPO` tree imported in place (never copy harness
files to `.tmp` — imports mis-resolve floor devDeps). `bun scripts/diff-reserve.ts [extra-rc-tag...]` checks shipped `reservePolicy` against tags'
`resolveCompactSpec` (`MISMATCH=0` required).

Per-line release pass (`release.yml` points here; CI `dsh-plugin-checker` covers npm `latest` only): fresh `DSH_HOME` on exact published dsh version
(mind pnpm `minimumReleaseAge`), `dsh plugin --profile web add <tarball>` then `remove` (`--profile` before `add`/`remove`) adds/removes exactly one
config row and bundle without exemptions or duplicate cordis/schemastery copies. Browser pass checks history/clean summaries (no `<recent-messages>`
envelope), `/context` tokens, Context-tab jump, absolute file preview, settings card/`openBundle`, Session panel section where present, 390 px
overflow, locales/themes, zero console errors, and `reservePolicy` parity — proving checked lines, not full real-profile acceptance.
