--!nonstrict
-- Pure-Luau Declarative AIDLC Engine Adapter (Zero external runtime, zero localhost ports).
-- Reads adapter-mapping.json, topology.overlay.json, markdown [Answer]: docs, and workspace files
-- directly inside Tern's embedded Luau VM using tern.fs, tern.json, and tern.sha256.

local Patcher = require("./markdown_patcher")

local M = {}

local MAX_READ = 262144

local function joinPath(a: string, b: string): string
	if string.sub(b, 1, 1) == "/" then return b end
	if string.sub(a, -1) == "/" then return a .. b end
	return a .. "/" .. b
end

local function readSafe(path: string): string?
	if not tern.fs.exists(path) then return nil end
	local ok, data = pcall(tern.fs.read, path, MAX_READ)
	return ok and data or nil
end

local function readJsonSafe(path: string): any
	local raw = readSafe(path)
	if not raw then return nil end
	local ok, parsed = pcall(tern.json.decode, raw)
	return ok and parsed or nil
end

local function writeJsonSafe(path: string, value: any)
	local dir = string.match(path, "^(.+)/[^/]+$")
	if dir and not tern.fs.exists(dir) then
		pcall(tern.fs.mkdir, dir)
	end
	tern.fs.write(path, tern.json.encode(value, true) .. "\n")
end

local function nowIso(): string
	local ok, iso = pcall(function() return os.date("!%Y-%m-%dT%H:%M:%SZ") end)
	if ok and type(iso) == "string" and #iso >= 19 then return iso end
	local sec = math.floor(tern.now() / 1000)
	local hh = math.floor(sec / 3600) % 24
	local mm = math.floor(sec / 60) % 60
	local ss = sec % 60
	return string.format("2026-12-14T%02d:%02d:%02dZ", hh, mm, ss)
end

local function shallowCopyList(list: { any }?): { any }
	local out = {}
	if type(list) == "table" then
		for _, v in ipairs(list) do table.insert(out, v) end
	end
	return out
end

local function contains(list: { string }?, val: string): boolean
	if type(list) ~= "table" then return false end
	for _, v in ipairs(list) do
		if v == val then return true end
	end
	return false
end

local function arrayTag(t)
	return tern.json.array(t or {})
end

-- Deterministic key-sorted canonical serializer so tern.sha256 is bit-exact across calls.
local function canonicalString(val: any): string
	local t = type(val)
	if t == "nil" then return "null" end
	if t == "boolean" or t == "number" then return tostring(val) end
	if t == "string" then return tern.json.encode(val) end
	if t ~= "table" then return tern.json.encode(tostring(val)) end
	local isArr = (#val > 0)
	if isArr then
		local count = 0
		for _ in pairs(val) do count += 1 end
		isArr = (count == #val)
	end
	if isArr then
		local parts = {}
		for i = 1, #val do
			parts[i] = canonicalString(val[i])
		end
		return "[" .. table.concat(parts, ",") .. "]"
	end
	local keys = {}
	for k in pairs(val) do
		table.insert(keys, tostring(k))
	end
	table.sort(keys)
	local parts = {}
	for _, k in ipairs(keys) do
		table.insert(parts, tern.json.encode(k) .. ":" .. canonicalString(val[k]))
	end
	return "{" .. table.concat(parts, ",") .. "}"
end

function M.create(opts: { workspace: string, mappingPath: string?, readOnlyOverride: boolean? })
	local workspace = opts.workspace
	local mappingPath = opts.mappingPath or joinPath(workspace, ".aidlc/adapter-mapping.json")
	local stateDir = joinPath(workspace, ".aidlc")
	local lockPath = joinPath(stateDir, "lock-manifest.json")
	local auditPath = joinPath(stateDir, "audit.md")
	local revisionsPath = joinPath(stateDir, "revisions.json")

	local revision = 1
	local activeSpaceId = "primary"
	local activeIntentId: string? = nil
	local haloExpanded = false
	local scrubbedRevisionId = "live"
	local activeDrifts = {}
	local liveAgents = {}
	local lensReports = {}
	local customTunerValues = {}
	local verifiedScenarios = {}
	local onSnapCb = nil
	local onErrCb = nil
	local pollTimer = nil
	local stopped = false
	local lastDiskSignature = ""

	-- In-memory overlay overrides persisted back to overlayFile when writable
	local mapping: any = nil
	local overlay: any = nil
	local lockManifest: any = nil
	local revisions: { any } = {}

	local function loadConfig()
		mapping = readJsonSafe(mappingPath) or {
			schema = 1,
			engineDisplayName = "Declarative Repo Engine",
			writeMode = "interactive_write",
			discovery = {
				questionsFile = "aidlc-docs/inception/requirements-questions.md",
				stateFile = "aidlc-docs/aidlc-state.json",
			},
			topology = {
				autoScanRepo = true,
				overlayFile = ".aidlc/topology.overlay.json",
				ignoredGeneratedPaths = { "bun.lock", "package-lock.json", "**/*.tsbuildinfo", ".aidlc/**", "aidlc-docs/**" },
			},
		}
		if opts.readOnlyOverride then
			mapping.writeMode = "read_only_observer"
		end
		local overlayRel = (mapping.topology and mapping.topology.overlayFile) or ".aidlc/topology.overlay.json"
		overlay = readJsonSafe(joinPath(workspace, overlayRel))
		if type(overlay) ~= "table" then
			-- Auto-discover minimal Z0/Z1/Z2 draft from repo directory if no overlay exists
			local entries = {}
			if tern.fs.exists(workspace) then
				local ok, list = pcall(tern.fs.list, workspace)
				if ok and type(list) == "table" then entries = list end
			end
			local z1Nodes = {}
			local idx = 0
			for _, name in ipairs(entries) do
				if string.sub(name, 1, 1) ~= "." and name ~= "node_modules" and idx < 8 then
					idx += 1
					table.insert(z1Nodes, {
						id = "sys_" .. name,
						code = string.char(64 + idx),
						lane = math.min(3, (idx - 1) % 4),
						pathGlob = name .. "/**",
						state = "unchanged",
						fencePolicy = "unscoped",
						deltaOp = "unchanged",
						touched = idx <= 3,
						roleCopy = {
							business = { title = "Workspace module · " .. name, subtitle = "Discovered subsystem" },
							architecture = { title = name, subtitle = "Auto-discovered boundary · lane " .. tostring((idx - 1) % 4) },
							engineering = { title = name .. "/", subtitle = "Auto-scanned repo directory" },
						},
					})
				end
			end
			overlay = {
				spaces = { { id = "primary", label = "Workspace", group = "Local Repo" } },
				intents = {
					{
						id = "intent_default",
						spaceId = "primary",
						state = "negative_space",
						roleCopy = {
							business = { title = "Active Workspace Intent", subtitle = "Auto-discovered workspace intent" },
							architecture = { title = "Active Intent", subtitle = "Auto-seeded topology draft" },
							engineering = { title = "intent_default", subtitle = workspace },
						},
						questionsFile = mapping.discovery and mapping.discovery.questionsFile,
						units = {
							{
								id = "u1",
								code = "U1",
								wave = 1,
								state = "negative_space",
								allowedPaths = { "src/**" },
								roleCopy = {
									business = { title = "Primary Implementation Unit", subtitle = "Ready for planning" },
									architecture = { title = "Unit U1 · Core Change", subtitle = "Wave 1" },
									engineering = { title = "U1 · src/**", subtitle = "Default worktree unit" },
								},
							},
						},
					},
				},
				systems = z1Nodes,
				edges = {},
				hiddenBaselineCount = 0,
			}
		end

		lockManifest = readJsonSafe(lockPath)
		local savedRevs = readJsonSafe(revisionsPath)
		if type(savedRevs) == "table" and #savedRevs > 0 then
			revisions = savedRevs
		elseif #revisions == 0 then
			revisions = {
				{
					id = "r1",
					ordinal = 1,
					label = "Draft",
					occurredAtIso = nowIso(),
					regime = "inception",
					intentHash = tern.json.null,
					topologyHash = tern.json.null,
					summary = "Initial brownfield topology discovered and intent opened.",
					nodeStates = {},
					driftCount = 0,
				},
			}
		end
	end

	local function isReadOnly(): boolean
		return (mapping and mapping.writeMode == "read_only_observer") or opts.readOnlyOverride == true
	end

	local function roReason(): string?
		return isReadOnly() and "Disabled in Read-Only Observer Mode" or nil
	end

	local function appendAudit(line: string)
		if isReadOnly() then return end
		local prev = readSafe(auditPath) or "# AI-DLC Audit Log\n\n"
		if not tern.fs.exists(stateDir) then pcall(tern.fs.mkdir, stateDir) end
		tern.fs.write(auditPath, prev .. `- [{nowIso()}] {line}\n`)
	end

	local function persistOverlay()
		if isReadOnly() then return end
		local overlayRel = (mapping.topology and mapping.topology.overlayFile) or ".aidlc/topology.overlay.json"
		writeJsonSafe(joinPath(workspace, overlayRel), overlay)
	end

	local function compileFences(): ({ string }, { string }, { [string]: string })
		local forbidden = {}
		local contracts = {}
		local contractHashes = {}
		local defaultFences = (mapping.topology and mapping.topology.defaultFences) or {}
		for _, f in ipairs(defaultFences) do
			if f.glob and (f.policy == "read_only_fence" or f.policy == "forbidden") then
				table.insert(forbidden, f.glob)
			end
		end
		for _, sys in ipairs(overlay.systems or {}) do
			if (sys.fencePolicy == "read_only_fence" or sys.fencePolicy == "forbidden") and sys.pathGlob then
				if not contains(forbidden, sys.pathGlob) then
					table.insert(forbidden, sys.pathGlob)
				end
			end
		end
		for _, edge in ipairs(overlay.edges or {}) do
			if type(edge.contractPath) == "string" and edge.contractPath ~= "" then
				if not contains(contracts, edge.contractPath) then
					table.insert(contracts, edge.contractPath)
				end
				local raw = readSafe(joinPath(workspace, edge.contractPath))
				if raw then
					contractHashes[edge.contractPath] = tern.sha256(raw)
				end
			end
		end
		return forbidden, contracts, contractHashes
	end

	local function buildSnapshot(): any
		loadConfig()
		local spaces = overlay.spaces or { { id = "primary", label = "Workspace" } }
		local foundSpace = false
		for _, sp in ipairs(spaces) do
			if sp.id == activeSpaceId then foundSpace = true break end
		end
		if not foundSpace and spaces[1] then activeSpaceId = spaces[1].id end

		local spaceIntents = {}
		for _, it in ipairs(overlay.intents or {}) do
			if (it.spaceId or "primary") == activeSpaceId then
				table.insert(spaceIntents, it)
			end
		end
		local activeIntent = nil
		for _, it in ipairs(spaceIntents) do
			if it.id == activeIntentId then activeIntent = it break end
		end
		if not activeIntent then
			for _, it in ipairs(spaceIntents) do
				if it.state == "negative_space" or it.state == "executing" or it.state == "drift_blocked" then
					activeIntent = it
					break
				end
			end
			activeIntent = activeIntent or spaceIntents[1]
			activeIntentId = activeIntent and activeIntent.id or nil
		end

		local questionsRel = (activeIntent and activeIntent.questionsFile)
			or (mapping.discovery and mapping.discovery.questionsFile)
		local questionsAbs = questionsRel and joinPath(workspace, questionsRel) or nil
		local questionsRaw = questionsAbs and readSafe(questionsAbs) or nil
		local parsedQuestions = questionsRaw and Patcher.parseQuestions(questionsRaw, mapping.parsers and mapping.parsers.questionPattern) or {}

		local resolvedQ = 0
		for _, q in ipairs(parsedQuestions) do
			if q.resolved then resolvedQ += 1 end
		end

		-- Read engine state file (including any unknown future stages for graceful fallback!)
		local engineStateRel = mapping.discovery and mapping.discovery.stateFile
		local engineState = engineStateRel and readJsonSafe(joinPath(workspace, engineStateRel)) or nil

		local forbiddenPaths, watchedContracts, contractHashes = compileFences()
		local ignoredPaths = (mapping.topology and mapping.topology.ignoredGeneratedPaths)
			or { "bun.lock", "**/*.tsbuildinfo", ".aidlc/**", "aidlc-docs/**" }

		local isLocked = lockManifest ~= nil and lockManifest.intentId == activeIntentId
		local regime = "inception"
		if isLocked then
			regime = (lockManifest.released and "operations") or "construction"
		end

		-- Deterministic preview hashes for Plan-Once Lock Gate
		local intentSeed = canonicalString({
			intentId = activeIntentId,
			questions = questionsRaw or "",
			tuners = customTunerValues,
			scenarios = verifiedScenarios,
		})
		local topoSeed = canonicalString({
			systems = overlay.systems or {},
			edges = overlay.edges or {},
			forbidden = forbiddenPaths,
			contracts = contractHashes,
			units = activeIntent and activeIntent.units or {},
		})
		local previewIntentHash = string.sub(tern.sha256(intentSeed), 1, 16)
		local previewTopologyHash = string.sub(tern.sha256(topoSeed), 1, 16)

		local nodes = {}
		local edges = {}
		local queue = {}

		-- Build Z0 Capability / Intent nodes
		for idx, it in ipairs(spaceIntents) do
			local itLocked = lockManifest and lockManifest.intentId == it.id
			local itState = it.state or "negative_space"
			if itLocked then
				if lockManifest.released then
					itState = "live_adopted"
				elseif #activeDrifts > 0 and it.id == activeIntentId then
					itState = "drift_blocked"
				else
					itState = "executing"
				end
			end
			local lane = (itState == "live_adopted") and 0 or (itState == "management_blocker") and 2 or 1
			local sections = {}
			if it.id == activeIntentId then
				for _, q in ipairs(parsedQuestions) do
					local optsList = {}
					for _, opt in ipairs(q.options) do
						table.insert(optsList, { id = opt.id, label = opt.label })
					end
					table.insert(sections, {
						kind = "choice_card",
						id = q.id,
						stageTag = "Inception · Clarification",
						title = q.title,
						prompt = q.prompt,
						multiSelect = false,
						allowOther = true,
						options = arrayTag(optsList),
						selectedIds = arrayTag(q.selectedIds),
						customText = q.answerValue,
						resolved = q.resolved,
						disabledReason = roReason() or (isLocked and "Intent locked at Lock Gate" or nil),
					})
				end
				-- Optional tuners from intent definition
				if type(it.tuners) == "table" and #it.tuners > 0 then
					local ctrls = {}
					for _, t in ipairs(it.tuners) do
						local val = customTunerValues[t.id]
						if val == nil then val = t.value end
						table.insert(ctrls, {
							id = t.id,
							type = t.type or "stepper",
							label = t.label,
							value = val,
							checked = val == true,
							min = t.min,
							max = t.max,
							step = t.step,
							unit = t.unit or "",
						})
					end
					table.insert(sections, {
						kind = "tuner_set",
						id = "intent_tuners",
						title = "Guardrail Thresholds",
						controls = arrayTag(ctrls),
						disabledReason = roReason() or (isLocked and "Locked at Lock Gate" or nil),
					})
				end
				-- Optional acceptance scenarios
				if type(it.scenarios) == "table" and #it.scenarios > 0 then
					local scList = {}
					for _, sc in ipairs(it.scenarios) do
						table.insert(scList, {
							id = sc.id,
							label = sc.label,
							severity = sc.severity or "calm",
							primaryReadout = sc.primaryReadout or "OK",
							secondaryReadout = sc.secondaryReadout or "Verified",
							callout = sc.callout or "",
							verified = verifiedScenarios[sc.id] == true or sc.verified == true,
						})
					end
					table.insert(sections, {
						kind = "scenario_matrix",
						id = "intent_scenarios",
						title = "Acceptance Scenarios",
						scenarios = arrayTag(scList),
						disabledReason = roReason() or (isLocked and "Locked at Lock Gate" or nil),
					})
				end
				if questionsRaw then
					table.insert(sections, {
						kind = "artifact_slot",
						id = "questions_doc",
						title = "Requirements Clarification File",
						format = "markdown",
						path = questionsAbs,
						content = questionsRaw,
						visibleInRoles = { "architecture", "engineering" },
					})
				end
				-- Cryptographic lineage chain (explicit NULL for unlinked items!)
				table.insert(sections, {
					kind = "artifact_slot",
					id = "lineage_proof",
					title = "Intent-to-Evidence Lineage",
					format = "lineage_chain",
					content = arrayTag({
						{ stage = "Intent", status = "linked", value = it.roleCopy.business.title },
						{ stage = "Decisions", status = (resolvedQ == #parsedQuestions and #parsedQuestions > 0) and "linked" or "pending", value = `{resolvedQ}/{#parsedQuestions} answered` },
						{ stage = "Intent SHA-256", status = isLocked and "linked" or "null", value = isLocked and lockManifest.intentHash or "NULL" },
						{ stage = "Topology SHA-256", status = isLocked and "linked" or "null", value = isLocked and lockManifest.topologyHash or "NULL" },
						{ stage = "Drift Checks", status = (#activeDrifts == 0 and isLocked) and "linked" or (#activeDrifts > 0 and "breach" or "null"), value = #activeDrifts > 0 and `{#activeDrifts} active breach` or (isLocked and "Clean inside envelope" or "NULL") },
						{ stage = "Release Ticket", status = (isLocked and lockManifest.released) and "linked" or "null", value = (isLocked and lockManifest.releaseRef) or "NULL" },
					}),
				})
			end
			if itState == "management_blocker" then
				table.insert(sections, {
					kind = "custom_actions",
					id = "blocker_actions",
					title = "Sponsor Unblock",
					actions = arrayTag({
						{
							actionId = "approve_blocker",
							label = "Approve Prerequisite & Open Intent",
							variant = "primary",
							disabledReason = roReason(),
						},
					}),
				})
			end

			table.insert(nodes, {
				id = it.id,
				stratum = "Z0_CAPABILITY",
				parentId = tern.json.null,
				engineKind = "intent",
				code = it.code or ("I" .. tostring(idx)),
				lane = lane,
				order = idx,
				state = itState,
				deltaOp = (itState == "live_adopted") and "unchanged" or (itState == "management_blocker") and "blocked" or "added",
				badgeText = it.badgeText or (itState == "live_adopted" and "Live" or itState == "drift_blocked" and "DRIFT" or itState == "executing" and "Building" or itState == "management_blocker" and "Blocked" or "Gap"),
				roleCopy = it.roleCopy,
				inspectorSections = arrayTag(sections),
				bindings = {
					artifactPath = questionsAbs,
					specHash = itLocked and lockManifest.intentHash or nil,
				},
			})

			table.insert(queue, {
				id = "q_" .. it.id,
				nodeId = it.id,
				stratum = "Z0_CAPABILITY",
				statusTone = itState == "live_adopted" and "green" or itState == "drift_blocked" and "red" or itState == "management_blocker" and "amber" or "blue",
				statusLabel = itState == "live_adopted" and "Live" or itState == "drift_blocked" and "Drift" or itState == "executing" and "Active" or itState == "management_blocker" and "Blocked" or "Open",
				progressText = it.id == activeIntentId and `{resolvedQ}/{#parsedQuestions} decisions` or (it.badgeText or "Baseline"),
				roleCopy = it.roleCopy,
			})
		end

		-- Build Z1 System Architecture & Delta River (with 1-Hop Blast-Radius Halo Pruning <= 16 nodes!)
		local allSystems = overlay.systems or {}
		local touchedIds = {}
		for _, sys in ipairs(allSystems) do
			if sys.touched then touchedIds[sys.id] = true end
		end
		-- Add 1-hop neighbors via overlay.edges
		local visibleZ1Ids = {}
		for id in pairs(touchedIds) do visibleZ1Ids[id] = true end
		for _, e in ipairs(overlay.edges or {}) do
			if touchedIds[e.fromId] then visibleZ1Ids[e.toId] = true end
			if touchedIds[e.toId] then visibleZ1Ids[e.fromId] = true end
		end

		local z1Count = 0
		local hiddenHalo = tonumber(overlay.hiddenBaselineCount) or 0
		local includedZ1 = {}

		for idx, sys in ipairs(allSystems) do
			local inHalo = haloExpanded or visibleZ1Ids[sys.id] == true or (#allSystems <= 12)
			if inHalo and z1Count < 16 then
				z1Count += 1
				includedZ1[sys.id] = true
				local sysState = sys.state or "unchanged"
				if sys.fencePolicy == "read_only_fence" or sys.fencePolicy == "forbidden" then
					-- Check if breached by an active drift
					for _, d in ipairs(activeDrifts) do
						if d.breachedNodeId == sys.id then
							sysState = "drift_blocked"
						end
					end
				end
				local fenceLabel = sys.fencePolicy == "read_only_fence" and "Read-Only Fence"
					or sys.fencePolicy == "forbidden" and "Forbidden Fence"
					or sys.fencePolicy == "allowed_edit" and "Allowed Scope"
					or "Unscoped"

				local z1Sections = {
					{
						kind = "artifact_slot",
						id = "sys_kv_" .. sys.id,
						title = "Boundary & Fence Specification",
						format = "kv_pairs",
						content = arrayTag({
							{ key = "Lane", value = tostring(sys.lane or 0) },
							{ key = "Delta", value = tostring(sys.deltaOp or "unchanged") },
							{ key = "Fence Policy", value = fenceLabel },
							{ key = "Path Scope", value = tostring(sys.pathGlob or "Not bound") },
						}),
					},
					{
						kind = "choice_card",
						id = "fence_choice_" .. sys.id,
						stageTag = "Executable Fence Compiler",
						title = "Runtime Boundary Policy",
						prompt = "Changes here compile directly into the Unit drift envelope enforced on git changes during Construction.",
						multiSelect = false,
						options = arrayTag({
							{ id = "allowed_edit", label = "Allowed Edit Scope", consequence = "Agents assigned to this subsystem may modify files here" },
							{ id = "read_only_fence", label = "Read-Only Fence (Hard Block)", consequence = "Any write triggers immediate agent interrupt + crimson drift pause" },
							{ id = "forbidden", label = "Forbidden Boundary", consequence = "Zero access permitted across this entity fence" },
							{ id = "unscoped", label = "Unscoped Baseline (1-Hop Halo)", consequence = "Tracked as read context only" },
						}),
						selectedIds = arrayTag({ sys.fencePolicy or "unscoped" }),
						resolved = true,
						disabledReason = roReason(),
					},
				}

				table.insert(nodes, {
					id = sys.id,
					stratum = "Z1_SYSTEM",
					parentId = activeIntentId,
					engineKind = "system_node",
					code = sys.code or string.char(64 + z1Count),
					lane = math.clamp(tonumber(sys.lane) or 0, 0, 3),
					order = idx,
					state = sysState,
					fencePolicy = sys.fencePolicy or "unscoped",
					deltaOp = sys.deltaOp or "unchanged",
					badgeText = sys.fencePolicy == "read_only_fence" and "Read-Only"
						or sys.fencePolicy == "forbidden" and "Forbidden"
						or sys.deltaOp == "added" and "New"
						or sys.deltaOp == "modified" and "Modified"
						or "Baseline",
					roleCopy = sys.roleCopy,
					inspectorSections = arrayTag(z1Sections),
					bindings = {
						artifactPath = sys.entryFile and joinPath(workspace, sys.entryFile) or nil,
					},
				})
			else
				hiddenHalo += 1
			end
		end

		for _, e in ipairs(overlay.edges or {}) do
			if includedZ1[e.fromId] and includedZ1[e.toId] then
				local dState = "clean"
				for _, d in ipairs(activeDrifts) do
					if d.breachedEdgeId == e.id or d.breachedNodeId == e.fromId or d.breachedNodeId == e.toId then
						dState = "boundary_breach"
					end
				end
				table.insert(edges, {
					id = e.id,
					fromId = e.fromId,
					toId = e.toId,
					relation = e.relation or "flows_to",
					label = e.label,
					contractPath = e.contractPath,
					zeroDataBarrier = e.zeroDataBarrier == true,
					driftState = dState,
				})
			end
		end

		-- Build Z2 Lifecycle Gates & Unit DAG (including Unknown Future Stage Fallback!)
		local scenariosTotal = (activeIntent and type(activeIntent.scenarios) == "table") and #activeIntent.scenarios or 0
		local scenariosDone = 0
		if activeIntent and type(activeIntent.scenarios) == "table" then
			for _, sc in ipairs(activeIntent.scenarios) do
				if verifiedScenarios[sc.id] == true or sc.verified == true then
					scenariosDone += 1
				end
			end
		end
		local lockReady = (#parsedQuestions == 0 or resolvedQ == #parsedQuestions) and (scenariosTotal == 0 or scenariosDone == scenariosTotal)

		-- Lane 0: Engine-declared Inception stages + any unknown stages (Graceful Fallback!)
		local rawStages = (engineState and type(engineState.stages) == "table" and engineState.stages) or {
			{ id = "stage_detect", code = "S0", title = "Workspace Detection", state = "live_adopted", summary = "Brownfield scan completed." },
			{ id = "stage_clarify", code = "S1", title = "Requirements & Decisions", state = (resolvedQ == #parsedQuestions) and "live_adopted" or "negative_space", summary = `{resolvedQ}/{#parsedQuestions} questions answered.` },
		}
		local knownRegimes = {}
		if mapping.parsers and type(mapping.parsers.regimeMap) == "table" then
			for reg, names in pairs(mapping.parsers.regimeMap) do
				for _, nm in ipairs(names) do knownRegimes[string.lower(nm)] = reg end
			end
		end

		for sIdx, st in ipairs(rawStages) do
			local stId = tostring(st.id or ("stage_" .. tostring(sIdx)))
			local stTitle = tostring(st.title or stId)
			local stState = st.state or "negative_space"
			if stState ~= "live_adopted" and stState ~= "negative_space" and stState ~= "locked_contract"
				and stState ~= "executing" and stState ~= "drift_blocked" and stState ~= "management_blocker"
				and stState ~= "unchanged" and stState ~= "skipped" then
				stState = "negative_space"
			end
			local stageSections = {
				{
					kind = "artifact_slot",
					id = "stage_art_" .. stId,
					title = stTitle .. " · Engine Stage Payload",
					format = "markdown",
					path = st.artifactPath and joinPath(workspace, st.artifactPath) or nil,
					content = tostring(st.summary or "Stage emitted by underlying engine adapter (generic fallback rendering)."),
				},
			}
			table.insert(nodes, {
				id = stId,
				stratum = "Z2_LIFECYCLE",
				parentId = activeIntentId,
				engineKind = tostring(st.kind or "stage"),
				code = tostring(st.code or ("S" .. tostring(sIdx - 1))),
				lane = 0,
				order = sIdx,
				state = stState,
				badgeText = stState == "skipped" and "Skipped" or stState == "live_adopted" and "Done" or "Stage",
				roleCopy = st.roleCopy or {
					business = { title = stTitle, subtitle = tostring(st.summary or "Lifecycle stage") },
					architecture = { title = stTitle, subtitle = "Engine stage · " .. stId },
					engineering = { title = stTitle, subtitle = tostring(st.artifactPath or stId) },
				},
				inspectorSections = arrayTag(stageSections),
				bindings = {
					artifactPath = st.artifactPath and joinPath(workspace, st.artifactPath) or nil,
				},
			})
			table.insert(edges, {
				id = "e_" .. stId .. "_lock",
				fromId = stId,
				toId = "gate_lock",
				relation = "governs",
				driftState = "clean",
			})
		end

		-- Lane 1: The Plan-Once Lock Gate
		table.insert(nodes, {
			id = "gate_lock",
			stratum = "Z2_LIFECYCLE",
			parentId = activeIntentId,
			engineKind = "lock_gate",
			code = "LOCK",
			lane = 1,
			order = 1,
			state = isLocked and "locked_contract" or lockReady and "negative_space" or "management_blocker",
			badgeText = isLocked and ("SHA " .. string.sub(lockManifest.intentHash or previewIntentHash, 1, 6)) or (lockReady and "Ready" or "Pending"),
			roleCopy = {
				business = {
					title = "Plan-Once Sign-Off Gate",
					subtitle = isLocked and "Intent & guardrails sealed" or "Confirm decisions to authorize build",
				},
				architecture = {
					title = "Intent + Topology Lock Gate",
					subtitle = isLocked and `Sealed · {#forbiddenPaths} fences active` or `Preview · {#forbiddenPaths} fences compiled`,
				},
				engineering = {
					title = "Dual SHA-256 Lock Gate",
					subtitle = `intent:{previewIntentHash} · topo:{previewTopologyHash}`,
				},
			},
			inspectorSections = arrayTag({
				{
					kind = "gate_lock",
					id = "plan_once_lock",
					title = "Plan-Once Intent & Topology Lock",
					gateState = isLocked and "locked" or (lockReady and "ready" or "pending"),
					checklist = arrayTag({
						{ label = "Clarification decisions", met = (#parsedQuestions == 0 or resolvedQ == #parsedQuestions), detail = `{resolvedQ} of {#parsedQuestions} answered` },
						{ label = "Acceptance scenarios", met = (scenariosTotal == 0 or scenariosDone == scenariosTotal), detail = `{scenariosDone} of {scenariosTotal} verified` },
						{ label = "Executable topology fences", met = true, detail = `{#forbiddenPaths} forbidden / read-only fences compiled` },
					}),
					previewIntentHash = isLocked and (lockManifest.intentHash or previewIntentHash) or previewIntentHash,
					previewTopologyHash = isLocked and (lockManifest.topologyHash or previewTopologyHash) or previewTopologyHash,
					confirmWarning = "Seals dual SHA-256 lock-manifest.json and enables autonomous Construction with mechanical drift tripwires.",
					primaryLabel = isLocked and "Locked & Active" or "Lock Intent & Topology",
					disabledReason = roReason(),
				},
			}),
			bindings = {
				artifactPath = lockPath,
				specHash = isLocked and lockManifest.intentHash or previewIntentHash,
			},
		})

		-- Lane 2: Units of Work + Lane 3: Operations Passport Gate + Z3 Live Execution Nodes
		local units = (activeIntent and activeIntent.units) or {}
		local allUnitsDone = #units > 0
		for uIdx, unit in ipairs(units) do
			local uState = unit.state or "negative_space"
			local unitDrift = nil
			for _, d in ipairs(activeDrifts) do
				if d.unitNodeId == unit.id then unitDrift = d break end
			end
			if unitDrift then
				uState = "drift_blocked"
			elseif isLocked and uState == "negative_space" then
				uState = "executing"
			end
			if uState ~= "live_adopted" then allUnitsDone = false end

			local envelope = {
				allowedPaths = arrayTag(shallowCopyList(unit.allowedPaths)),
				forbiddenPaths = arrayTag(shallowCopyList(forbiddenPaths)),
				watchedContracts = arrayTag(shallowCopyList(watchedContracts)),
				ignoredGeneratedPaths = arrayTag(shallowCopyList(ignoredPaths)),
				entityFence = unit.entityFence,
				contractHashes = contractHashes,
			}

			local unitSections = {}
			if unitDrift then
				local resOpts = {}
				for _, r in ipairs(unitDrift.resolutions) do
					table.insert(resOpts, { id = r.id, label = r.label, consequence = r.detail })
				end
				table.insert(unitSections, {
					kind = "choice_card",
					id = "drift_res_" .. unitDrift.id,
					stageTag = "MECHANICAL DRIFT PAUSE",
					title = "Resolve Boundary Drift",
					prompt = unitDrift.roleMessage.architecture,
					rolePrompt = unitDrift.roleMessage,
					multiSelect = false,
					options = arrayTag(resOpts),
					selectedIds = arrayTag({}),
					resolved = false,
					disabledReason = roReason(),
				})
				if unitDrift.diffText and unitDrift.diffText ~= "" then
					table.insert(unitSections, {
						kind = "artifact_slot",
						id = "drift_diff_" .. unitDrift.id,
						title = "Offending Diff · " .. tostring(unitDrift.offendingPath or ""),
						format = "diff",
						path = unitDrift.offendingPath and joinPath(workspace, unitDrift.offendingPath) or nil,
						content = unitDrift.diffText,
						visibleInRoles = { "architecture", "engineering" },
					})
				end
			end

			table.insert(unitSections, {
				kind = "artifact_slot",
				id = "env_" .. unit.id,
				title = "Compiled Execution Envelope",
				format = "kv_pairs",
				content = arrayTag({
					{ key = "Wave", value = "Wave " .. tostring(unit.wave or 1) },
					{ key = "Allowed Scope", value = #envelope.allowedPaths > 0 and table.concat(envelope.allowedPaths, ", ") or "Unrestricted" },
					{ key = "Hard Fences", value = #envelope.forbiddenPaths > 0 and table.concat(envelope.forbiddenPaths, ", ") or "None" },
					{ key = "Ignored Metadata", value = table.concat(envelope.ignoredGeneratedPaths, ", ") },
				}),
				visibleInRoles = { "architecture", "engineering" },
			})

			local lensRep = lensReports[unit.id]
			if lensRep then
				table.insert(unitSections, {
					kind = "artifact_slot",
					id = "lens_test_" .. unit.id,
					title = "Latest CLI Verification (Command Lens)",
					format = "test_summary",
					content = lensRep,
				})
			end

			table.insert(unitSections, {
				kind = "custom_actions",
				id = "unit_acts_" .. unit.id,
				title = "Autonomous Unit Controls",
				actions = arrayTag({
					{
						actionId = "check_unit_drift",
						label = "Run Mechanical Drift Check",
						variant = "soft",
						readOnly = true,
					},
					{
						actionId = "mark_unit_done",
						label = uState == "live_adopted" and "Unit Verified" or "Mark Unit Verified",
						variant = "primary",
						disabledReason = roReason() or (not isLocked and "Lock Intent & Topology first" or nil) or (unitDrift and "Resolve active drift first" or nil) or (uState == "live_adopted" and "Already verified" or nil),
					},
				}),
			})

			table.insert(nodes, {
				id = unit.id,
				stratum = "Z2_LIFECYCLE",
				parentId = activeIntentId,
				engineKind = "unit",
				code = unit.code or ("U" .. tostring(uIdx)),
				lane = 2,
				order = (tonumber(unit.wave) or 1) * 10 + uIdx,
				state = uState,
				badgeText = unitDrift and "DRIFT PAUSED" or (uState == "live_adopted" and "Verified" or uState == "executing" and ("Wave " .. tostring(unit.wave or 1) .. " · Active") or ("Wave " .. tostring(unit.wave or 1))),
				roleCopy = unit.roleCopy,
				envelope = envelope,
				inspectorSections = arrayTag(unitSections),
				bindings = {
					gitBranch = unit.gitBranch or ("feat/" .. tostring(unit.id)),
					worktreePath = workspace,
					ternAgentPane = liveAgents[unit.id] and liveAgents[unit.id].pane or nil,
				},
			})

			table.insert(edges, {
				id = "e_lock_" .. unit.id,
				fromId = "gate_lock",
				toId = unit.id,
				relation = "depends_on",
				driftState = unitDrift and "boundary_breach" or "clean",
			})
			table.insert(edges, {
				id = "e_" .. unit.id .. "_ops",
				fromId = unit.id,
				toId = "gate_ops",
				relation = "verified_by",
				driftState = "clean",
			})

			-- Z3 Live Execution node bound to this Unit
			local agentInfo = liveAgents[unit.id]
			table.insert(nodes, {
				id = "exec_" .. unit.id,
				stratum = "Z3_EXECUTION",
				parentId = unit.id,
				engineKind = "agent_execution",
				code = (unit.code or ("U" .. tostring(uIdx))) .. "·EX",
				lane = unitDrift and 1 or (agentInfo and 0 or 2),
				order = uIdx,
				state = uState,
				badgeText = unitDrift and "Interrupted" or (agentInfo and tostring(agentInfo.state) or (isLocked and "Ready" or "Awaiting Lock")),
				roleCopy = {
					business = {
						title = unit.roleCopy.business.title,
						subtitle = unitDrift and "Paused automatically to protect a read-only boundary" or (isLocked and "Automated build running inside guardrails" or "Waiting for Plan-Once sign-off"),
					},
					architecture = {
						title = (unit.code or unit.id) .. " · Envelope Guard",
						subtitle = unitDrift and ("Breached: " .. tostring(unitDrift.offendingPath)) or `{#envelope.forbiddenPaths} fences enforced`,
					},
					engineering = {
						title = (unit.code or unit.id) .. " · " .. (unit.gitBranch or workspace),
						subtitle = agentInfo and `Pane #{agentInfo.pane} · {agentInfo.state}` or "Git worktree + drift monitor",
					},
				},
				envelope = envelope,
				inspectorSections = arrayTag(unitSections),
				bindings = {
					gitBranch = unit.gitBranch or ("feat/" .. tostring(unit.id)),
					worktreePath = workspace,
					ternAgentPane = agentInfo and agentInfo.pane or nil,
				},
			})
		end

		-- Lane 3: Operations / Audit Passport Gate
		local opsReleased = isLocked and lockManifest.released == true
		table.insert(nodes, {
			id = "gate_ops",
			stratum = "Z2_LIFECYCLE",
			parentId = activeIntentId,
			engineKind = "ops_gate",
			code = "OPS",
			lane = 3,
			order = 1,
			state = opsReleased and "live_adopted" or (allUnitsDone and isLocked and #activeDrifts == 0) and "negative_space" or "unchanged",
			badgeText = opsReleased and "Released" or (allUnitsDone and isLocked and "Ready" or "Waiting"),
			roleCopy = {
				business = {
					title = "Operations & Audit Passport",
					subtitle = opsReleased and "Live & folded into baseline topology" or "Awaiting unit verification",
				},
				architecture = {
					title = "Audit Passport & Baseline Fold",
					subtitle = opsReleased and `Released · {lockManifest.releaseRef or "Verified"}` or "Cryptographic lineage check",
				},
				engineering = {
					title = "Release Gate · audit.md",
					subtitle = opsReleased and `intent:{lockManifest.intentHash} · topo:{lockManifest.topologyHash}` or "Pending unit completion",
				},
			},
			inspectorSections = arrayTag({
				{
					kind = "gate_lock",
					id = "ops_release_gate",
					title = "Seal Audit Passport & Fold Live",
					gateState = opsReleased and "locked" or ((allUnitsDone and isLocked and #activeDrifts == 0) and "ready" or "pending"),
					checklist = arrayTag({
						{ label = "Plan-Once lock sealed", met = isLocked, detail = isLocked and (lockManifest.intentHash or "") or "Not locked" },
						{ label = "All units verified", met = allUnitsDone, detail = `{#units} unit(s) tracked` },
						{ label = "Zero unresolved drift", met = (#activeDrifts == 0), detail = `{#activeDrifts} open drift alert(s)` },
					}),
					previewIntentHash = isLocked and (lockManifest.intentHash or previewIntentHash) or previewIntentHash,
					previewTopologyHash = isLocked and (lockManifest.topologyHash or previewTopologyHash) or previewTopologyHash,
					confirmWarning = "Appends final Audit Passport to audit.md and flips planned nodes to Live Adopted.",
					primaryLabel = opsReleased and "Passport Sealed" or "Seal Passport & Fold Live",
					disabledReason = roReason(),
				},
			}),
			bindings = {
				artifactPath = auditPath,
				specHash = isLocked and lockManifest.intentHash or nil,
			},
		})

		-- Apply historical Time-Scrubber projection if viewing a past revision
		if scrubbedRevisionId ~= "live" then
			local targetRev = nil
			for _, r in ipairs(revisions) do
				if r.id == scrubbedRevisionId then targetRev = r break end
			end
			if targetRev and type(targetRev.nodeStates) == "table" then
				for _, n in ipairs(nodes) do
					if targetRev.nodeStates[n.id] then
						n.state = targetRev.nodeStates[n.id]
					end
				end
				regime = targetRev.regime or regime
			end
		end

		local snapCore = {
			revision = revision,
			activeSpaceId = activeSpaceId,
			activeIntentId = activeIntentId,
			regime = regime,
			nodes = nodes,
			edges = edges,
			activeDrifts = activeDrifts,
		}
		local stateHash = string.sub(tern.sha256(canonicalString(snapCore)), 1, 16)

		return {
			protocolVersion = "1.0",
			revision = revision,
			stateHash = stateHash,
			serverTimeIso = nowIso(),
			capabilities = {
				protocolVersion = "1.0",
				adapterId = "declarative-luau",
				engineDisplayName = tostring(mapping.engineDisplayName or "Declarative Engine"),
				writeMode = isReadOnly() and "read_only_observer" or tostring(mapping.writeMode or "interactive_write"),
				supportedZooms = { "Z0_CAPABILITY", "Z1_SYSTEM", "Z2_LIFECYCLE", "Z3_EXECUTION" },
				supportedAddendums = { "unified", "lifecycle", "blast_radius", "lineage", "live_workspace" },
				supportedRoles = { "business", "architecture", "engineering" },
				features = {
					driftBoundaryCheck = true,
					driftContractCheck = true,
					driftEscalationCheck = true,
					driftVerificationCheck = true,
					whiteboardSync = true,
					timeScrubber = true,
					commandLensSync = true,
				},
				connectors = arrayTag({
					{ id = "fs", label = "Pure-Luau Repo Engine", status = "connected" },
					{ id = "git", label = "Mechanical Git Guard", status = "connected" },
					{
						id = "writes",
						label = isReadOnly() and "Read-Only Observer" or "Atomic Artifact Writes",
						status = isReadOnly() and "disabled" or "connected",
						reason = roReason(),
					},
				}),
			},
			spaces = arrayTag(spaces),
			activeSpaceId = activeSpaceId,
			activeIntentId = activeIntentId,
			regime = regime,
			lockStatus = {
				locked = isLocked,
				intentHash = isLocked and lockManifest.intentHash or tern.json.null,
				topologyHash = isLocked and lockManifest.topologyHash or tern.json.null,
				lockedAtIso = isLocked and lockManifest.lockedAtIso or tern.json.null,
				signOffs = arrayTag(isLocked and (lockManifest.signOffs or {}) or {}),
			},
			activeDrifts = arrayTag(activeDrifts),
			topology = {
				lanes = {
					Z0_CAPABILITY = { "Live Baseline", "Active & Gaps", "Blocked", "Archived" },
					Z1_SYSTEM = { "Sources", "Core Pipes", "Surfaces", "Ops & Fences" },
					Z2_LIFECYCLE = { "Inception Stages", "Plan-Once Lock", "Autonomous Units", "Operations" },
					Z3_EXECUTION = { "Active Agents", "Drift Pauses", "Ready / Queued", "Verified" },
				},
				nodes = arrayTag(nodes),
				edges = arrayTag(edges),
				hiddenHaloCount = hiddenHalo,
			},
			queue = arrayTag(queue),
			revisions = arrayTag(revisions),
			footerMetrics = arrayTag({
				{ label = "Transport", value = "Pure Luau · 0 ports" },
				{ label = "Fences", value = `{#forbiddenPaths} active` },
				{ label = "Mode", value = isReadOnly() and "Read-Only Observer" or "Interactive" },
			}),
		}
	end

	local function recordRevision(label: string, summary: string, snap: any)
		local states = {}
		for _, n in ipairs(snap.topology.nodes) do
			states[n.id] = n.state
		end
		local nextOrd = #revisions + 1
		table.insert(revisions, {
			id = "r" .. tostring(nextOrd),
			ordinal = nextOrd,
			label = label,
			occurredAtIso = nowIso(),
			regime = snap.regime,
			intentHash = snap.lockStatus.intentHash,
			topologyHash = snap.lockStatus.topologyHash,
			summary = summary,
			nodeStates = states,
			driftCount = #activeDrifts,
		})
		if not isReadOnly() then
			writeJsonSafe(revisionsPath, revisions)
		end
	end

	local function emit()
		if stopped or not onSnapCb then return end
		local ok, snapOrErr = pcall(buildSnapshot)
		if ok then
			onSnapCb(snapOrErr)
		elseif onErrCb then
			onErrCb("Declarative adapter error: " .. tostring(snapOrErr))
		end
	end

	local driver = {
		id = "declarative",
	}

	function driver:start(onSnapshot, onError)
		stopped = false
		onSnapCb = onSnapshot
		onErrCb = onError
		emit()

		local function watchTick()
			if stopped then return end
			local qRel = mapping and mapping.discovery and mapping.discovery.questionsFile
			local qRaw = qRel and readSafe(joinPath(workspace, qRel)) or ""
			local lRaw = readSafe(lockPath) or ""
			local sig = tern.sha256(qRaw .. "|" .. lRaw)
			if lastDiskSignature ~= "" and sig ~= lastDiskSignature then
				revision += 1
				emit()
			end
			lastDiskSignature = sig
			pollTimer = tern.timer(2000, watchTick)
		end
		pollTimer = tern.timer(2000, watchTick)
	end

	function driver:send(cmd, cb)
		local function fail(msg)
			if cb then cb(false, nil, msg) end
		end
		local function succeed(res)
			if cb then cb(true, res or {}, nil) end
			emit()
		end

		if cmd.cmd == "select_space" then
			activeSpaceId = tostring(cmd.spaceId or activeSpaceId)
			if cmd.intentId then activeIntentId = tostring(cmd.intentId) end
			scrubbedRevisionId = "live"
			revision += 1
			succeed({ spaceId = activeSpaceId })
			return
		end

		if cmd.cmd == "scrub_revision" then
			scrubbedRevisionId = tostring(cmd.revisionId or "live")
			succeed({ revisionId = scrubbedRevisionId })
			return
		end

		if cmd.cmd == "edit_topology" and cmd.op == "expand_halo" then
			haloExpanded = not haloExpanded
			succeed({ haloExpanded = haloExpanded })
			return
		end

		if cmd.cmd == "invoke_custom" and cmd.actionId == "check_unit_drift" then
			succeed({ triggerWindowDriftCheck = true, nodeId = cmd.nodeId })
			return
		end

		if cmd.cmd == "ingest_telemetry" then
			local payload = cmd.payload or {}
			if cmd.source == "git" and payload.clean == false and type(payload.breaches) == "table" and #payload.breaches > 0 then
				local b = payload.breaches[1]
				local unitId = tostring(payload.unitId or "u1")
				local breachedNodeId = nil
				for _, sys in ipairs(overlay.systems or {}) do
					if sys.pathGlob and b.matchedRule == sys.pathGlob then
						breachedNodeId = sys.id
						break
					end
				end
				-- Deduplicate active drift for same unit+path
				local exists = false
				for _, d in ipairs(activeDrifts) do
					if d.unitNodeId == unitId and d.offendingPath == b.path then exists = true break end
				end
				if not exists then
					local driftId = "drift_" .. tostring(revision + 1)
					table.insert(activeDrifts, {
						id = driftId,
						unitNodeId = unitId,
						breachedNodeId = breachedNodeId,
						kind = b.kind or "boundary_breach",
						severity = "crimson",
						occurredAtIso = nowIso(),
						agentPane = payload.agentPane,
						offendingPath = b.path,
						diffText = payload.diffText or "",
						roleMessage = {
							business = `Build paused automatically because an edit attempted to modify a protected read-only boundary ({b.path}).`,
							architecture = `Mechanical boundary breach on {unitId}: modified {b.path} violating fence ({b.matchedRule}).`,
							engineering = `cx.git:status detected {b.kind} on {b.path} (rule: {b.matchedRule}). Agent interrupted.`,
						},
						resolutions = arrayTag({
							{ id = "revert_and_resume", label = "Revert file & resume autonomous build", detail = "Discards illegal edit and keeps locked fence intact" },
							{ id = "ratify_and_relock", label = "Expand fence & re-lock topology SHA", detail = "Records architect override in audit.md and updates lock manifest" },
							{ id = "abort_unit", label = "Pause unit for manual handoff", detail = "Keeps worktree untouched for manual review" },
						}),
					})
					revision += 1
					local snap = buildSnapshot()
					recordRevision("Drift", `Mechanical drift pause on {unitId} ({b.path})`, snap)
					appendAudit(`DRIFT_PAUSE unit={unitId} path={b.path} rule={b.matchedRule}`)
				end
			elseif cmd.source == "agent" and payload.unitId then
				liveAgents[tostring(payload.unitId)] = { pane = payload.pane, state = payload.state or "working" }
				revision += 1
			elseif cmd.source == "lens" and payload.unitId then
				lensReports[tostring(payload.unitId)] = payload.summary
				revision += 1
			end
			succeed({ ingested = true })
			return
		end

		-- All remaining commands mutate state: check read_only_observer and optimistic revision!
		if isReadOnly() then
			fail("Write blocked: adapter is running in read_only_observer mode")
			return
		end
		if type(cmd.expectedRevision) == "number" and cmd.expectedRevision ~= revision then
			fail(`Stale revision ({cmd.expectedRevision} vs current {revision})`)
			return
		end

		if cmd.cmd == "answer_choice" then
			-- Check if answering a boundary fence choice on Z1
			local sysId = string.match(tostring(cmd.sectionId or ""), "^fence_choice_(.+)$")
			if sysId then
				local policy = cmd.selectedIds and cmd.selectedIds[1] or "unscoped"
				for _, sys in ipairs(overlay.systems or {}) do
					if sys.id == sysId then
						sys.fencePolicy = policy
						persistOverlay()
						revision += 1
						appendAudit(`FENCE_UPDATE node={sysId} policy={policy}`)
						succeed({ nodeId = sysId, policy = policy })
						return
					end
				end
			end
			-- Check if answering a drift resolution card
			local driftId = string.match(tostring(cmd.sectionId or ""), "^drift_res_(.+)$")
			if driftId and cmd.selectedIds and cmd.selectedIds[1] then
				self:send({
					cmd = "resolve_drift",
					expectedRevision = revision,
					driftId = driftId,
					resolution = cmd.selectedIds[1],
				}, cb)
				return
			end
			-- Otherwise patch real markdown [Answer]: question file losslessly!
			local activeIntent = nil
			for _, it in ipairs(overlay.intents or {}) do
				if it.id == activeIntentId then activeIntent = it break end
			end
			local qRel = (activeIntent and activeIntent.questionsFile) or (mapping.discovery and mapping.discovery.questionsFile)
			if not qRel then fail("No questionsFile configured in mapping") return end
			local qAbs = joinPath(workspace, qRel)
			local raw = readSafe(qAbs)
			if not raw then fail("Questions file missing: " .. qAbs) return end
			local patched, err = Patcher.patchAnswer(raw, tostring(cmd.sectionId), cmd.selectedIds or {}, cmd.customText, mapping.parsers and mapping.parsers.questionPattern)
			if not patched then fail(err or "Failed to patch question") return end
			tern.fs.write(qAbs, patched)
			revision += 1
			appendAudit(`DECISION question={cmd.sectionId} actor={cmd.actorRole or "pod"}`)
			succeed({ patched = true })
			return
		end

		if cmd.cmd == "update_tuners" then
			for k, v in pairs(cmd.values or {}) do
				customTunerValues[k] = v
			end
			-- Reset verified scenarios on threshold mutation
			verifiedScenarios = {}
			revision += 1
			succeed({ updated = true })
			return
		end

		if cmd.cmd == "verify_scenario" then
			verifiedScenarios[tostring(cmd.scenarioId)] = true
			revision += 1
			appendAudit(`SCENARIO_VERIFIED id={cmd.scenarioId}`)
			succeed({ verified = cmd.scenarioId })
			return
		end

		if cmd.cmd == "edit_topology" then
			if cmd.op == "set_fence" then
				for _, sys in ipairs(overlay.systems or {}) do
					if sys.id == cmd.targetId then
						local cycle = {
							unscoped = "allowed_edit",
							allowed_edit = "read_only_fence",
							read_only_fence = "forbidden",
							forbidden = "unscoped",
						}
						sys.fencePolicy = (cmd.payload and cmd.payload.policy) or cycle[sys.fencePolicy or "unscoped"] or "read_only_fence"
						persistOverlay()
						revision += 1
						appendAudit(`FENCE_TOGGLE node={sys.id} policy={sys.fencePolicy}`)
						succeed({ nodeId = sys.id, policy = sys.fencePolicy })
						return
					end
				end
			elseif cmd.op == "move_unit_wave" then
				for _, it in ipairs(overlay.intents or {}) do
					if it.id == activeIntentId then
						for _, u in ipairs(it.units or {}) do
							if u.id == cmd.targetId then
								u.wave = tonumber(cmd.payload and cmd.payload.wave) or ((tonumber(u.wave) or 1) == 1 and 2 or 1)
								persistOverlay()
								revision += 1
								succeed({ unitId = u.id, wave = u.wave })
								return
							end
						end
					end
				end
			end
			fail("Topology edit target not found")
			return
		end

		if cmd.cmd == "ratify_gate" then
			local snap = buildSnapshot()
			if cmd.gateId == "plan_once_lock" then
				local forbiddenPaths, watchedContracts, contractHashes = compileFences()
				lockManifest = {
					schema = 1,
					intentId = activeIntentId,
					intentHash = cmd.expectedIntentHash,
					topologyHash = cmd.expectedTopologyHash,
					lockedAtIso = nowIso(),
					forbiddenPaths = arrayTag(forbiddenPaths),
					watchedContracts = arrayTag(watchedContracts),
					contractHashes = contractHashes,
					released = false,
					signOffs = arrayTag({
						{ role = tostring(cmd.actorRole or "pod"), actor = "Pod Lock", signedAtIso = nowIso() },
					}),
				}
				writeJsonSafe(lockPath, lockManifest)
				revision += 1
				local postSnap = buildSnapshot()
				recordRevision("Locked", `Dual SHA-256 lock sealed ({lockManifest.intentHash} / {lockManifest.topologyHash})`, postSnap)
				appendAudit(`PLAN_ONCE_LOCK intent={lockManifest.intentHash} topo={lockManifest.topologyHash}`)
				succeed({ locked = true, intentHash = lockManifest.intentHash, topologyHash = lockManifest.topologyHash })
				return
			elseif cmd.gateId == "ops_release_gate" then
				if not lockManifest then fail("Cannot release before Plan-Once lock") return end
				lockManifest.released = true
				lockManifest.releaseRef = "REL-" .. string.upper(string.sub(lockManifest.intentHash or "0000", 1, 6))
				writeJsonSafe(lockPath, lockManifest)
				for _, it in ipairs(overlay.intents or {}) do
					if it.id == activeIntentId then it.state = "live_adopted" end
				end
				for _, sys in ipairs(overlay.systems or {}) do
					if sys.deltaOp == "added" or sys.deltaOp == "modified" then
						sys.state = "live_adopted"
						sys.deltaOp = "unchanged"
					end
				end
				persistOverlay()
				revision += 1
				local postSnap = buildSnapshot()
				recordRevision("Live", `Audit Passport sealed ({lockManifest.releaseRef}) and folded into live baseline`, postSnap)
				appendAudit(`PASSPORT_SEALED ref={lockManifest.releaseRef}`)
				succeed({ released = true, releaseRef = lockManifest.releaseRef })
				return
			end
			fail("Unknown gate: " .. tostring(cmd.gateId))
			return
		end

		if cmd.cmd == "resolve_drift" then
			local idxFound, target = nil, nil
			for i, d in ipairs(activeDrifts) do
				if d.id == cmd.driftId then idxFound, target = i, d break end
			end
			if not target then fail("Drift alert not found") return end
			table.remove(activeDrifts, idxFound)
			if cmd.resolution == "ratify_and_relock" and target.breachedNodeId then
				for _, sys in ipairs(overlay.systems or {}) do
					if sys.id == target.breachedNodeId then
						sys.fencePolicy = "allowed_edit"
					end
				end
				persistOverlay()
			end
			revision += 1
			local postSnap = buildSnapshot()
			recordRevision("Resolved", `Drift resolved via {cmd.resolution} on {target.offendingPath}`, postSnap)
			appendAudit(`DRIFT_RESOLVED id={target.id} resolution={cmd.resolution} path={target.offendingPath}`)
			succeed({ resolved = true, resolution = cmd.resolution, offendingPath = target.offendingPath, agentPane = target.agentPane })
			return
		end

		if cmd.cmd == "invoke_custom" then
			if cmd.actionId == "approve_blocker" then
				for _, it in ipairs(overlay.intents or {}) do
					if it.id == cmd.nodeId then
						it.state = "negative_space"
						persistOverlay()
						revision += 1
						appendAudit(`BLOCKER_APPROVED node={cmd.nodeId}`)
						succeed({ unblocked = true })
						return
					end
				end
			elseif cmd.actionId == "mark_unit_done" then
				for _, it in ipairs(overlay.intents or {}) do
					if it.id == activeIntentId then
						for _, u in ipairs(it.units or {}) do
							if u.id == cmd.nodeId then
								u.state = "live_adopted"
								persistOverlay()
								revision += 1
								local postSnap = buildSnapshot()
								recordRevision(u.code or "Unit", `{u.code or u.id} verified and completed`, postSnap)
								appendAudit(`UNIT_VERIFIED unit={u.id}`)
								succeed({ verified = true })
								return
							end
						end
					end
				end
			elseif cmd.actionId == "check_unit_drift" then
				succeed({ triggerWindowDriftCheck = true, nodeId = cmd.nodeId })
				return
			end
			fail("Unknown custom action: " .. tostring(cmd.actionId))
			return
		end

		fail("Unsupported command: " .. tostring(cmd.cmd))
	end

	function driver:stop()
		stopped = true
		if pollTimer then
			pollTimer:cancel()
			pollTimer = nil
		end
	end

	return driver
end

return M
