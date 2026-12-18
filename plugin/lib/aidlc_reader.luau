--!nonstrict
-- Pure-Luau AI-DLC 1.0.55 on-disk workspace & run reader.
-- Reads ONLY real files under `<workspace>/<rootDir>/` (default `aidlcx/`):
--   active-space, intents.json, active-intent, aidlc-state.md, project-description.json,
--   runtime-graph.json, spec-summary.md, verification-command.txt, deploy-ledger.jsonl,
--   ideation/, inception/, construction/, operation/, audit/<machine>-<clone>.md,
--   .aidlc-engine/{active-directive.json, sensors/, hooks-health/, human-turn, engine-touch, stop-hook/block-count.json},
--   spaces/<space>/codekb/<repo>/, scopes/<plan>.md.
-- Zero invented state files, zero localhost servers, zero external runtimes.

local Config = require("./config")
local Patcher = require("./markdown_patcher")

local M = {}

local MAX_READ = 262144
local MAX_SMALL = 65536

local function trim(s: string?): string
	if type(s) ~= "string" then return "" end
	return (string.gsub(string.gsub(s, "^%s+", ""), "%s+$", ""))
end

local function joinPath(a: string, b: string): string
	return Config.joinPath(a, b)
end

local function readSafe(path: string, limit: number?): string?
	if not tern.fs.exists(path) then return nil end
	local ok, data = pcall(tern.fs.read, path, limit or MAX_READ)
	return ok and type(data) == "string" and data or nil
end

local function readJsonSafe(path: string): any
	local raw = readSafe(path, MAX_READ)
	if not raw then return nil end
	local ok, parsed = pcall(tern.json.decode, raw)
	return ok and parsed or nil
end

local function listDirSafe(path: string): { string }
	if not tern.fs.exists(path) then return {} end
	local ok, entries = pcall(tern.fs.list, path)
	return ok and type(entries) == "table" and entries or {}
end

local function isDirectory(path: string): boolean
	if not tern.fs.exists(path) then return false end
	local ok, entries = pcall(tern.fs.list, path)
	return ok and type(entries) == "table"
end

-- Canonical AI-DLC 1.0.55 scope definitions (exact scope colors, chains, and human stops).
M.SCOPES = {
	{
		id = "build",
		tone = "blue",
		useFor = "New feature",
		chain = "Discover -> Specify -> Build -> Verify",
		stageCount = "5 stages, 8 with setup",
		humanStops = 1,
		stopLabel = "accept the spec",
		endResult = "Code, passing tests, PR",
		gateChoices = {
			{ label = "Accept and build on its own", reply = "Accept and build on its own", primary = true },
			{ label = "Accept, review each Construction stage", reply = "Accept, but review each Construction stage", primary = false },
			{ label = "Change it, then build on its own", reply = "Change it, then build on its own", primary = false },
		},
	},
	{
		id = "fix",
		tone = "orange",
		useFor = "Bug, patch, small change",
		chain = "Repair Brief -> Build -> Verify",
		stageCount = "3 stages, 6 with setup",
		humanStops = 1,
		stopLabel = "approve the code plan",
		endResult = "Code, regression pinned before edit, PR",
		gateChoices = {
			{ label = "Approve Plan", reply = "Approve Plan", primary = true },
			{ label = "Request Changes", reply = "Request Changes", primary = false },
			{ label = "I'll edit the files", reply = "I'll edit the files", primary = false },
		},
	},
	{
		id = "discover",
		tone = "green",
		useFor = "What is being asked and what would it take?",
		chain = "Discover -> Specify",
		stageCount = "3 stages, 6 with setup",
		humanStops = 0,
		stopLabel = "none",
		endResult = "Cited specification and no code",
	},
	{
		id = "review",
		tone = "purple",
		useFor = "Review one PR",
		chain = "Intake -> Route -> Lens review -> Verify -> Report",
		stageCount = "5 stages, 8 with setup",
		humanStops = 0,
		stopLabel = "person posts comment",
		endResult = "Review report and comment text",
	},
	{
		id = "test",
		tone = "teal",
		useFor = "Check existing behaviour",
		chain = "Target -> Exercise -> Evidence",
		stageCount = "3 stages, 6 with setup",
		humanStops = 0,
		stopLabel = "asks before disruptive runs",
		endResult = "Classified TF-n findings for fix",
	},
	{
		id = "deploy",
		tone = "amber",
		useFor = "Release one version to production",
		chain = "Intake -> Build -> Rehearse -> Change -> Execute -> Verify",
		stageCount = "6 stages, 9 with setup",
		humanStops = 0,
		stopLabel = "confirms each production action",
		endResult = "Evidence ledger and six release documents",
	},
}

-- Canonical AI-DLC 1.0.55 5-phase, 32-stage catalog.
M.PHASES = {
	{ id = "initialization", label = "Phase 0 · Initialization", folder = nil },
	{ id = "ideation", label = "Phase 1 · Ideation", folder = "ideation" },
	{ id = "inception", label = "Phase 2 · Inception", folder = "inception" },
	{ id = "construction", label = "Phase 3 · Construction", folder = "construction" },
	{ id = "operation", label = "Phase 4 · Operation", folder = "operation" },
}

M.STAGES = {
	{ num = "0.1", slug = "workspace-scaffold", title = "Workspace Scaffold", phase = "initialization", agent = "Automatic" },
	{ num = "0.2", slug = "workspace-detection", title = "Workspace Detection", phase = "initialization", agent = "Automatic" },
	{ num = "0.3", slug = "state-init", title = "State Initialization", phase = "initialization", agent = "Automatic" },

	{ num = "1.0", slug = "discovery-interview", title = "Discovery Interview", phase = "ideation", agent = "Product agent" },
	{ num = "1.1", slug = "retrospective", title = "Retrospective", phase = "ideation", agent = "Product agent", standalone = true },
	{ num = "1.2", slug = "ticket-ops-extract", title = "Ticket Extraction", phase = "ideation", agent = "Product agent", standalone = true },
	{ num = "1.3", slug = "ticket-ops-enrich", title = "Ticket Context Enrichment", phase = "ideation", agent = "Product agent", standalone = true },
	{ num = "1.4", slug = "ticket-ops-synthesize", title = "Ticket Requirement Synthesis", phase = "ideation", agent = "Product agent", standalone = true },
	{ num = "1.5", slug = "ticket-ops-challenge", title = "Ticket Evidence Challenge", phase = "ideation", agent = "Developer agent", standalone = true },
	{ num = "1.6", slug = "ticket-ops-converge", title = "Ticket Specification Compilation", phase = "ideation", agent = "Product agent", standalone = true },

	{ num = "2.1", slug = "reverse-engineering", title = "Reverse Engineering", phase = "inception", agent = "Developer / Architect" },
	{ num = "2.2", slug = "requirements-analysis", title = "Specification and Plan", phase = "inception", agent = "Product agent" },
	{ num = "2.3", slug = "test-target", title = "Test Target", phase = "inception", agent = "Quality agent" },
	{ num = "2.4", slug = "repair-brief", title = "Repair Brief", phase = "inception", agent = "Developer agent" },
	{ num = "2.5", slug = "deploy-intake", title = "Release Intake", phase = "inception", agent = "Operations agent" },
	{ num = "2.6", slug = "pr-intake", title = "PR Intake", phase = "inception", agent = "Reviewer agent" },
	{ num = "2.7", slug = "pr-route", title = "PR Route", phase = "inception", agent = "Reviewer agent" },

	{ num = "3.1", slug = "code-generation", title = "Code Generation", phase = "construction", agent = "Developer agent" },
	{ num = "3.2", slug = "build-and-test", title = "Build and Test", phase = "construction", agent = "Quality agent" },
	{ num = "3.3", slug = "test-exercise", title = "Test Exercise", phase = "construction", agent = "Quality agent" },
	{ num = "3.4", slug = "test-evidence", title = "Test Evidence", phase = "construction", agent = "Quality agent" },
	{ num = "3.5", slug = "deploy-build", title = "Release Build", phase = "construction", agent = "Operations agent" },
	{ num = "3.6", slug = "deploy-rehearse", title = "Release Rehearsal", phase = "construction", agent = "Operations agent" },
	{ num = "3.7", slug = "deploy-change", title = "Change and Approvals", phase = "construction", agent = "Operations agent" },
	{ num = "3.8", slug = "pr-lens-review", title = "PR Lens Review", phase = "construction", agent = "Reviewer agent" },
	{ num = "3.9", slug = "pr-verify", title = "PR Verify", phase = "construction", agent = "Reviewer agent" },
	{ num = "3.10", slug = "pr-report", title = "PR Report", phase = "construction", agent = "Reviewer agent" },
	{ num = "3.11", slug = "test-pro-integration", title = "Cross-Unit Integration Test", phase = "construction", agent = "Quality agent", standalone = true },

	{ num = "4.1", slug = "observability-setup", title = "Observability Setup", phase = "operation", agent = "Operations agent", standalone = true },
	{ num = "4.2", slug = "performance-validation", title = "Performance Validation", phase = "operation", agent = "Quality agent", standalone = true },
	{ num = "4.3", slug = "deploy-execute", title = "Production Deploy", phase = "operation", agent = "Operations agent" },
	{ num = "4.4", slug = "deploy-verify", title = "Post-Deploy Verification", phase = "operation", agent = "Operations agent" },
}

local STAGE_BY_SLUG = {}
for _, s in ipairs(M.STAGES) do
	STAGE_BY_SLUG[s.slug] = s
end

M.SCOPE_BY_ID = {}
for _, sc in ipairs(M.SCOPES) do
	M.SCOPE_BY_ID[sc.id] = sc
end

-- Beyond-the-six command templates (formatted with configured `commandPrefix` at runtime).
M.STANDALONE_COMMANDS = {
	{ suffix = "-retrospective", label = "Retrospective", group = "Stand-alone stages", detail = "Product agent · question round, send & apply" },
	{ suffix = "-ticket-ops-extract", label = "Ticket Ops 1 · Extract", group = "Stand-alone stages", detail = "Extract explicit facts from ticket" },
	{ suffix = "-ticket-ops-enrich", label = "Ticket Ops 2 · Enrich", group = "Stand-alone stages", detail = "Enrich ticket with KB & repo context" },
	{ suffix = "-ticket-ops-synthesize", label = "Ticket Ops 3 · Synthesize", group = "Stand-alone stages", detail = "Synthesize FR/NFR/AC draft spec" },
	{ suffix = "-ticket-ops-challenge", label = "Ticket Ops 4 · Challenge", group = "Stand-alone stages", detail = "Developer agent · challenge claims against code" },
	{ suffix = "-ticket-ops-converge", label = "Ticket Ops 5 · Converge", group = "Stand-alone stages", detail = "Compile ticket spec for Specification and Plan" },
	{ suffix = "-test-pro-integration", label = "Cross-Unit Integration Test", group = "Stand-alone stages", detail = "Quality agent · cross-unit contract & integration" },
	{ suffix = "-observability-setup", label = "Observability Setup", group = "Stand-alone stages", detail = "Operations agent · golden signals, SLOs, alerts" },
	{ suffix = "-performance-validation", label = "Performance Validation", group = "Stand-alone stages", detail = "Quality agent · load test & NFR validation" },
}

M.UTILITY_COMMANDS = {
	{ suffix = "-bootstrap", label = "Bootstrap workspace", group = "Utility commands", detail = "Configure repos, KB, memory & seams" },
	{ suffix = "-knowledge", label = "Document Knowledge", group = "Utility commands", detail = "Onboard, sync or review documentkb" },
	{ suffix = "-feedback", label = "Feedback report", group = "Utility commands", detail = "Generate and send workflow feedback" },
	{ suffix = "-learnings-ledger", label = "Learnings Ledger", group = "Utility commands", detail = "Inspect recorded lessons & promotions" },
	{ suffix = "-session-cost", label = "Session Cost & Telemetry", group = "Utility commands", detail = "Runtime summary across phases & sensors" },
}

local MARKER_TO_STATE = {
	[" "] = "pending",
	["-"] = "active",
	["?"] = "awaiting_approval",
	["R"] = "revising",
	["r"] = "revising",
	["x"] = "completed",
	["X"] = "completed",
	["S"] = "skipped",
	["s"] = "skipped",
}

local function normalizePhaseId(heading: string): string?
	local lower = string.lower(heading)
	if string.find(lower, "init", 1, true) then return "initialization" end
	if string.find(lower, "ideation", 1, true) then return "ideation" end
	if string.find(lower, "inception", 1, true) then return "inception" end
	if string.find(lower, "construction", 1, true) then return "construction" end
	if string.find(lower, "operation", 1, true) then return "operation" end
	return nil
end

local function parseStateMd(raw: string?)
	local out = {
		projectInfo = {},
		scopeConfig = {},
		workspaceState = {},
		executionSummary = {},
		runtimeState = {},
		phaseStatus = {
			initialization = "Pending",
			ideation = "Pending",
			inception = "Pending",
			construction = "Pending",
			operation = "Pending",
		},
		stageRows = {},
		stageBySlug = {},
		currentStatus = {
			lifecyclePhase = "",
			currentStage = "",
			nextStage = "",
			status = "Running",
			lastUpdated = "",
		},
		resumePoint = {},
	}
	if not raw or raw == "" then return out end

	local section = ""
	local curPhase: string? = nil

	for line in string.gmatch(raw .. "\n", "(.-)\r?\n") do
		local h2 = string.match(line, "^##%s+(.+)$")
		if h2 then
			section = string.lower(trim(h2))
			curPhase = nil
			continue
		end
		local h3 = string.match(line, "^###%s+(.+)$")
		if h3 then
			curPhase = normalizePhaseId(h3)
			continue
		end

		if string.find(section, "stage progress", 1, true) then
			local marker, rest = string.match(line, "^%s*%-%s*%[(.)%]%s*(.+)$")
			if marker and rest then
				-- Match `slug — EXECUTE` / `slug – SKIP` / `slug - EXECUTE` / `slug`
				local slug, tail = string.match(rest, "^`?([a-z0-9%-]+)`?%s*(.*)$")
				if slug then
					local plan = "EXECUTE"
					if string.find(string.upper(tail or ""), "SKIP", 1, true) then
						plan = "SKIP"
					end
					local validity = nil
					local lowerTail = string.lower(tail or "")
					if string.find(lowerTail, "needs revalidation", 1, true) then
						validity = "needs revalidation"
					elseif string.find(lowerTail, "stale", 1, true) then
						validity = "stale"
					elseif string.find(lowerTail, "untracked", 1, true) then
						validity = "untracked"
					end
					local meta = STAGE_BY_SLUG[slug]
					local normMarker = marker == "X" and "x" or (marker == "r" and "R" or (marker == "s" and "S" or marker))
					local row = {
						slug = slug,
						phase = curPhase or (meta and meta.phase) or "inception",
						marker = normMarker,
						state = MARKER_TO_STATE[normMarker] or "pending",
						plan = plan,
						validity = validity,
					}
					table.insert(out.stageRows, row)
					out.stageBySlug[slug] = row
				end
			end
		else
			local k, v = string.match(line, "^%s*%-%s*%*%*([^%*]+)%*%*:%s*(.*)$")
			if not k then
				k, v = string.match(line, "^%s*%-%s*([^:]+):%s*(.*)$")
			end
			if k and v then
				local key = trim(k)
				local val = trim(v)
				if string.find(section, "project information", 1, true) then
					out.projectInfo[key] = val
				elseif string.find(section, "scope configuration", 1, true) then
					out.scopeConfig[key] = val
				elseif string.find(section, "workspace state", 1, true) then
					out.workspaceState[key] = val
				elseif string.find(section, "execution plan", 1, true) then
					out.executionSummary[key] = val
				elseif string.find(section, "runtime state", 1, true) then
					out.runtimeState[key] = val
				elseif string.find(section, "phase progress", 1, true) then
					local pid = normalizePhaseId(key)
					if pid then out.phaseStatus[pid] = val end
				elseif string.find(section, "current status", 1, true) then
					local lk = string.lower(key)
					if lk == "lifecycle phase" then out.currentStatus.lifecyclePhase = val
					elseif lk == "current stage" then out.currentStatus.currentStage = val
					elseif lk == "next stage" then out.currentStatus.nextStage = val
					elseif lk == "status" then out.currentStatus.status = val
					elseif lk == "last updated" then out.currentStatus.lastUpdated = val end
				elseif string.find(section, "resume", 1, true) then
					out.resumePoint[key] = val
				end
			end
		end
	end

	return out
end

local function artifactKind(name: string): string
	local lower = string.lower(name)
	if string.sub(lower, -3) == ".md" then return "md" end
	if string.sub(lower, -6) == ".jsonl" then return "jsonl" end
	if string.sub(lower, -5) == ".json" then return "json" end
	return "text"
end

local function collectFiles(dir: string, relPrefix: string, out: { any }, depth: number)
	if depth > 2 then return end
	for _, entry in ipairs(listDirSafe(dir)) do
		if string.sub(entry, 1, 1) == "." then continue end
		local full = joinPath(dir, entry)
		local rel = relPrefix == "" and entry or (relPrefix .. "/" .. entry)
		if isDirectory(full) then
			collectFiles(full, rel, out, depth + 1)
		else
			table.insert(out, {
				name = entry,
				relPath = rel,
				absPath = full,
				kind = artifactKind(entry),
			})
		end
	end
end

local function discoverStageArtifacts(runPath: string, phase: string, slug: string): ({ any }, { string })
	local files = {}
	local qFiles = {}
	if phase == "initialization" then
		for _, rootName in ipairs({ "project-description.json", "aidlc-state.md", "runtime-graph.json" }) do
			local p = joinPath(runPath, rootName)
			if tern.fs.exists(p) then
				table.insert(files, { name = rootName, relPath = rootName, absPath = p, kind = artifactKind(rootName) })
			end
		end
		return files, qFiles
	end

	local directDir = joinPath(joinPath(runPath, phase), slug)
	if isDirectory(directDir) then
		collectFiles(directDir, phase .. "/" .. slug, files, 0)
	end

	-- Code Generation may live under `construction/<unit>/code-generation/`
	if slug == "code-generation" and isDirectory(joinPath(runPath, "construction")) then
		for _, sub in ipairs(listDirSafe(joinPath(runPath, "construction"))) do
			local unitCg = joinPath(joinPath(joinPath(runPath, "construction"), sub), "code-generation")
			if isDirectory(unitCg) then
				collectFiles(unitCg, "construction/" .. sub .. "/code-generation", files, 0)
			end
		end
	end

	-- Include top-level build summary files on requirements-analysis / build-and-test / deploy
	if slug == "requirements-analysis" then
		for _, topFile in ipairs({ "spec-summary.md", "verification-command.txt" }) do
			local p = joinPath(runPath, topFile)
			if tern.fs.exists(p) then
				table.insert(files, { name = topFile, relPath = topFile, absPath = p, kind = artifactKind(topFile) })
			end
		end
	elseif string.sub(slug, 1, 7) == "deploy-" then
		local ledger = joinPath(runPath, "deploy-ledger.jsonl")
		if tern.fs.exists(ledger) then
			table.insert(files, { name = "deploy-ledger.jsonl", relPath = "deploy-ledger.jsonl", absPath = ledger, kind = "jsonl" })
		end
	end

	for _, f in ipairs(files) do
		if string.find(string.lower(f.name), "questions.md", 1, true) then
			table.insert(qFiles, f.absPath)
		end
	end

	return files, qFiles
end

local function readSensorsForStage(engineDir: string, slug: string): { any }
	local dir = joinPath(joinPath(engineDir, "sensors"), slug)
	local out = {}
	if not isDirectory(dir) then return out end
	for _, entry in ipairs(listDirSafe(dir)) do
		local full = joinPath(dir, entry)
		if isDirectory(full) then continue end
		local parsed = readJsonSafe(full)
		local name = string.gsub(entry, "%.json$", "")
		if type(parsed) == "table" then
			local st = string.lower(tostring(parsed.status or parsed.result or (parsed.passed == true and "passed") or (parsed.passed == false and "failed") or "unknown"))
			if st == "pass" or st == "ok" then st = "passed" end
			if st == "fail" or st == "error" or st == "blocked" then st = "failed" end
			table.insert(out, {
				name = tostring(parsed.sensor or parsed.name or name),
				status = st,
				blocking = parsed.blocking == true or name == "contract-change-gate" or name == "delivery-readiness" or name == "acceptance-evidence" or name == "contract-run-gate",
				summary = parsed.summary or parsed.message or parsed.reason or nil,
				path = full,
			})
		else
			table.insert(out, {
				name = name,
				status = "unknown",
				blocking = false,
				summary = nil,
				path = full,
			})
		end
	end
	return out
end

local function parseUnits(runPath: string): { any }
	local reqDir = joinPath(joinPath(runPath, "inception"), "requirements-analysis")
	local uowRaw = readSafe(joinPath(reqDir, "unit-of-work.md"), MAX_SMALL)
	local depRaw = readSafe(joinPath(reqDir, "unit-of-work-dependency.md"), MAX_SMALL)
	local mapRaw = readSafe(joinPath(reqDir, "unit-of-work-story-map.md"), MAX_SMALL)
	if not uowRaw and not depRaw then return {} end

	local units = {}
	local byId = {}
	local function ensureUnit(id: string, title: string?)
		local key = string.upper(id)
		if not byId[key] then
			local u = { id = key, title = title or key, kind = nil, status = nil, owner = nil, dependsOn = {}, stories = {} }
			byId[key] = u
			table.insert(units, u)
		elseif title and title ~= "" and byId[key].title == key then
			byId[key].title = title
		end
		return byId[key]
	end

	if uowRaw then
		local cur = nil
		for line in string.gmatch(uowRaw .. "\n", "(.-)\r?\n") do
			local uid, utitle = string.match(line, "^##+%s*(U%d+)%s*[:%-—–]?%s*(.*)$")
			if not uid then
				uid, utitle = string.match(line, "^%s*%-%s*%*?%*?(U%d+)%*?%*?%s*[:%-—–]%s*(.+)$")
			end
			if uid then
				cur = ensureUnit(uid, trim(utitle))
			elseif cur then
				local kind = string.match(line, "[Kk]ind%*?%*?:%s*(.+)$")
				if kind then cur.kind = trim(kind) end
				local owner = string.match(line, "[Oo]wner%*?%*?:%s*(.+)$") or string.match(line, "[Ll]ease%*?%*?:%s*(.+)$")
				if owner then cur.owner = trim(owner) end
				local st = string.match(line, "[Ss]tatus%*?%*?:%s*(.+)$")
				if st then cur.status = trim(st) end
			end
		end
	end

	if depRaw then
		for line in string.gmatch(depRaw .. "\n", "(.-)\r?\n") do
			local a, b = string.match(line, "(U%d+)%s*%-%-?>%s*(U%d+)")
			if a and b then
				ensureUnit(a, nil)
				local target = ensureUnit(b, nil)
				table.insert(target.dependsOn, string.upper(a))
			else
				local u, deps = string.match(line, "(U%d+)%s+depends%s+on%s+(.+)$")
				if u and deps then
					local target = ensureUnit(u, nil)
					for d in string.gmatch(deps, "(U%d+)") do
						table.insert(target.dependsOn, string.upper(d))
					end
				end
			end
		end
	end

	if mapRaw then
		for line in string.gmatch(mapRaw .. "\n", "(.-)\r?\n") do
			local u = string.match(line, "(U%d+)")
			if u and byId[string.upper(u)] then
				for story in string.gmatch(line, "(US%-%d+)") do
					table.insert(byId[string.upper(u)].stories, story)
				end
				for story in string.gmatch(line, "(FR%-%d+)") do
					table.insert(byId[string.upper(u)].stories, story)
				end
			end
		end
	end

	return units
end

local function readAuditTail(runPath: string): { any }
	local auditDir = joinPath(runPath, "audit")
	local events = {}
	if not isDirectory(auditDir) then return events end
	for _, entry in ipairs(listDirSafe(auditDir)) do
		if string.sub(entry, -3) ~= ".md" then continue end
		local raw = readSafe(joinPath(auditDir, entry), MAX_READ)
		if not raw then continue end
		for line in string.gmatch(raw .. "\n", "(.-)\r?\n") do
			-- Supports `- 2026-12-17T... | EVENT_NAME | detail` or `## 2026-... EVENT_NAME` or `[ts] EVENT_NAME ...`
			local ts, ev, rest = string.match(line, "^%s*%-?%s*`?(%d%d%d%d%-%d%d%-%d%d[T ]%d%d:%d%d:%d%d[^`|%s]*)`?%s*[|%-]%s*%*?%*?([A-Z][A-Z0-9_]+)%*?%*?%s*(.*)$")
			if not ts then
				ts, ev, rest = string.match(line, "^##+%s*(%d%d%d%d%-%d%d%-%d%d[^%s]*)%s+([A-Z][A-Z0-9_]+)%s*(.*)$")
			end
			if ts and ev then
				table.insert(events, {
					timestamp = ts,
					event = ev,
					detail = trim(string.gsub(rest or "", "^[|%-:]%s*", "")),
					file = entry,
				})
			end
		end
	end
	local total = #events
	if total > 40 then
		local tail = {}
		for i = total - 39, total do
			table.insert(tail, events[i])
		end
		return tail
	end
	return events
end

local function readIntents(intentsDir: string): { any }
	local out = {}
	local seen = {}
	local reg = readJsonSafe(joinPath(intentsDir, "intents.json"))
	local list = nil
	if type(reg) == "table" then
		list = type(reg.intents) == "table" and reg.intents or reg
	end
	if type(list) == "table" then
		for k, item in pairs(list) do
			if type(item) == "table" then
				local id = tostring(item.id or item.intentId or (type(k) == "string" and k or ""))
				if id ~= "" and not seen[id] then
					seen[id] = true
					table.insert(out, {
						id = id,
						title = item.title or item.description or item.summary or id,
						scope = item.scope or nil,
						status = item.status or nil,
						updatedAt = item.updatedAt or item.updated_at or nil,
					})
				end
			end
		end
	end
	-- Also include any intent subdirectory present on disk not listed in intents.json
	for _, entry in ipairs(listDirSafe(intentsDir)) do
		if string.sub(entry, 1, 1) ~= "." and not seen[entry] and isDirectory(joinPath(intentsDir, entry)) then
			if tern.fs.exists(joinPath(joinPath(intentsDir, entry), "aidlc-state.md")) then
				seen[entry] = true
				table.insert(out, { id = entry, title = entry })
			end
		end
	end
	table.sort(out, function(a, b) return tostring(a.id) > tostring(b.id) end)
	return out
end

local function normalizeDirective(raw: any): any
	if type(raw) ~= "table" then return nil end
	local kind = raw.kind or raw.directive or raw.type
	if type(kind) ~= "string" or kind == "" then return nil end
	local options = {}
	if type(raw.options) == "table" then
		for i, opt in ipairs(raw.options) do
			if type(opt) == "string" then
				table.insert(options, { id = tostring(i), label = opt, reply = opt })
			elseif type(opt) == "table" then
				local lbl = tostring(opt.label or opt.text or opt.title or opt.id or ("Option " .. i))
				table.insert(options, {
					id = tostring(opt.id or i),
					label = lbl,
					reply = tostring(opt.reply or opt.value or lbl),
					description = opt.description or opt.detail or nil,
				})
			end
		end
	end
	return {
		kind = kind,
		settled = raw.settled == true,
		stage = raw.stage or raw.stageSlug or nil,
		scope = raw.scope or nil,
		askType = raw.askType or raw.ask_type or raw.questionType or nil,
		title = raw.title or raw.heading or nil,
		message = raw.message or raw.text or raw.summary or nil,
		prompt = raw.prompt or raw.question or nil,
		gate = raw.gate or nil,
		options = options,
		warning = raw.warning or nil,
	}
end

local function readTeamWorkspace(rootPath: string, workspace: string)
	local candidateRoots = { rootPath }
	local altAidlc = joinPath(workspace, "aidlc")
	if altAidlc ~= rootPath and isDirectory(altAidlc) then
		table.insert(candidateRoots, altAidlc)
	end

	local staleDays = 14
	local syncConfigFound = false
	for _, base in ipairs(candidateRoots) do
		local cfg = readJsonSafe(joinPath(base, "sync.config.json"))
		if type(cfg) == "table" then
			syncConfigFound = true
			if tonumber(cfg.staleIntentDays) then
				staleDays = tonumber(cfg.staleIntentDays) or 14
			end
			break
		end
	end

	local buckets = {
		needs_decision = {},
		ready_for_handoff = {},
		in_flight = {},
		completed_archive = {},
	}
	local localDraftIds = {}
	local intents = {}
	local seen = {}
	local activeCount = 0

	local function scanPortableRoot(dirAbs: string, source: string)
		if not isDirectory(dirAbs) then return end
		for _, entry in ipairs(listDirSafe(dirAbs)) do
			local intentDir = joinPath(dirAbs, entry)
			if isDirectory(intentDir) then
				local meta = readJsonSafe(joinPath(intentDir, "intent.json"))
				if type(meta) == "table" and type(meta.id) == "string" and type(meta.uuid) == "string" and not seen[meta.id] then
					seen[meta.id] = true
					local evList = {}
					local evRoot = joinPath(intentDir, "events")
					if isDirectory(evRoot) then
						for _, fname in ipairs(listDirSafe(evRoot)) do
							if string.sub(fname, -6) == ".jsonl" then
								local raw = readSafe(joinPath(evRoot, fname), MAX_SMALL) or ""
								for line in string.gmatch(raw, "[^\r\n]+") do
									local okDec, ev = pcall(tern.json.decode, line)
									if okDec and type(ev) == "table" and type(ev.type) == "string" then
										table.insert(evList, ev)
									end
								end
							end
						end
					end
					table.sort(evList, function(a, b)
						local ta, tb = tostring(a.occurredAtIso or ""), tostring(b.occurredAtIso or "")
						if ta ~= tb then return ta < tb end
						local ea, eb = tonumber(a.epoch) or 0, tonumber(b.epoch) or 0
						if ea ~= eb then return ea < eb end
						return (tonumber(a.seq) or 0) < (tonumber(b.seq) or 0)
					end)

					local phase = "inception"
					local stage = "requirements"
					local lifecycleStatus = source == "archived" and "completed" or "active"
					local ownershipMode = "intent_driver"
					local owner: string? = type(meta.createdBy) == "string" and meta.createdBy or nil
					local handoffTarget: string? = nil
					local epoch = 0
					local lastEvIso = tostring(meta.createdAtIso or "")
					local openQMap = {}
					local gateMap = {}
					local unitMap = {}
					local conflictMap = {}

					for _, ev in ipairs(evList) do
						lastEvIso = tostring(ev.occurredAtIso or lastEvIso)
						local p = type(ev.payload) == "table" and ev.payload or {}
						local t = ev.type
						local evEp = tonumber(ev.epoch) or 0
						if t == "INTENT_CREATED" then
							phase = tostring(p.phase or "inception")
							stage = tostring(p.stage or "requirements")
							if ev.actor and type(ev.actor.email) == "string" then owner = ev.actor.email end
							epoch = math.max(epoch, evEp > 0 and evEp or 1)
						elseif t == "LEASE_CLAIMED" and evEp >= epoch then
							epoch = evEp
							owner = ev.actor and ev.actor.email or owner
							handoffTarget = nil
							if lifecycleStatus == "handed_off" then lifecycleStatus = "active" end
						elseif t == "LEASE_RELEASED" and evEp >= epoch then
							epoch = evEp
							owner = nil
						elseif t == "HANDOFF_CREATED" then
							local uid = type(ev.unitId) == "string" and ev.unitId or nil
							if uid and unitMap[uid] and evEp >= (unitMap[uid].epoch or 0) then
								unitMap[uid].epoch = evEp
								unitMap[uid].owner = nil
								unitMap[uid].status = "handed_off"
								unitMap[uid].handoffTarget = type(p.target) == "string" and p.target or nil
							elseif not uid and evEp >= epoch then
								epoch = evEp
								owner = nil
								handoffTarget = type(p.target) == "string" and p.target or nil
								lifecycleStatus = "handed_off"
							end
						elseif t == "STAGE_ADVANCED" and evEp >= epoch then
							stage = tostring(p.toStage or stage)
							if p.phase then phase = tostring(p.phase) end
						elseif t == "PHASE_CHANGED" and p.toPhase then
							phase = tostring(p.toPhase)
							if p.stage then stage = tostring(p.stage) end
							if phase == "construction" then
								ownershipMode = "per_unit"
								owner = nil
								handoffTarget = nil
								if lifecycleStatus == "handed_off" then lifecycleStatus = "active" end
							end
						elseif t == "QUESTION_OPENED" then
							local qid = tostring(p.questionId or "Q")
							openQMap[qid] = false
						elseif t == "QUESTION_ANSWERED" then
							local qid = tostring(p.questionId or "")
							if qid ~= "" then openQMap[qid] = true end
						elseif t == "GATE_OPENED" then
							local gid = tostring(p.gateId or stage)
							gateMap[gid] = {
								gateId = gid,
								kind = p.kind == "formal_second_reviewer" and "formal_second_reviewer" or "lightweight",
								status = "open",
								artifactDigestShort = string.sub(tostring(p.artifactTreeSha or ""), 1, 12),
								approvedBy = nil,
								prApprovalRef = nil,
							}
						elseif t == "GATE_APPROVED" then
							local gid = tostring(p.gateId or stage)
							local g = gateMap[gid] or { gateId = gid, kind = "lightweight" }
							g.status = "approved"
							g.artifactDigestShort = string.sub(tostring(p.artifactTreeSha or g.artifactDigestShort or ""), 1, 12)
							g.approvedBy = ev.actor and ev.actor.email or nil
							g.prApprovalRef = type(p.prApprovalRef) == "string" and p.prApprovalRef or nil
							gateMap[gid] = g
						elseif t == "GATE_REJECTED" then
							local gid = tostring(p.gateId or stage)
							local g = gateMap[gid] or { gateId = gid, kind = "lightweight" }
							g.status = "rejected"
							g.approvedBy = nil
							gateMap[gid] = g
						elseif t == "UNIT_DEFINED" then
							local uid = tostring(ev.unitId or p.unitId or "")
							if uid ~= "" then
								unitMap[uid] = {
									unitId = uid,
									title = tostring(p.title or uid),
									status = "unclaimed",
									owner = nil,
									handoffTarget = nil,
									epoch = 0,
									stage = tostring(p.stage or "design"),
									repos = type(p.repos) == "table" and p.repos or {},
									dirtyLocalChanges = false,
									dirtyFileCount = 0,
									branch = nil,
									wipRef = nil,
								}
							end
						elseif t == "UNIT_CLAIMED" then
							local uid = tostring(ev.unitId or p.unitId or "")
							if unitMap[uid] and evEp >= (unitMap[uid].epoch or 0) then
								unitMap[uid].epoch = evEp
								unitMap[uid].owner = ev.actor and ev.actor.email or nil
								unitMap[uid].handoffTarget = nil
								unitMap[uid].status = "claimed"
							end
						elseif t == "UNIT_RELEASED" then
							local uid = tostring(ev.unitId or p.unitId or "")
							if unitMap[uid] and evEp >= (unitMap[uid].epoch or 0) then
								unitMap[uid].epoch = evEp
								unitMap[uid].owner = nil
								unitMap[uid].status = "unclaimed"
							end
						elseif t == "UNIT_STAGE_ADVANCED" then
							local uid = tostring(ev.unitId or p.unitId or "")
							if unitMap[uid] and evEp >= (unitMap[uid].epoch or 0) then
								unitMap[uid].stage = tostring(p.toStage or unitMap[uid].stage)
							end
						elseif t == "UNIT_COMPLETED" then
							local uid = tostring(ev.unitId or p.unitId or "")
							if unitMap[uid] then
								unitMap[uid].status = "completed"
								unitMap[uid].stage = "verified"
							end
						elseif t == "CONFLICT_DETECTED" then
							local cb = tostring(p.conflictBranch or "")
							if cb ~= "" then conflictMap[cb] = true end
						elseif t == "CONFLICT_RESOLVED" then
							local cb = tostring(p.conflictBranch or "")
							if cb ~= "" then conflictMap[cb] = nil end
						elseif t == "INTENT_ARCHIVED" then
							lifecycleStatus = "archived"
						elseif t == "INTENT_COMPLETED" then
							lifecycleStatus = "completed"
							phase = "operation"
							stage = "completed"
						end
					end

					-- Read per-unit code-binding.json for real dirtyLocalChanges / wipRef / branch
					local dirtyWarning = false
					local unitsRoot = joinPath(joinPath(intentDir, "construction"), "units")
					if isDirectory(unitsRoot) then
						for _, uName in ipairs(listDirSafe(unitsRoot)) do
							local binding = readJsonSafe(joinPath(joinPath(unitsRoot, uName), "code-binding.json"))
							if type(binding) == "table" and type(binding.repos) == "table" then
								local uDirty = false
								local uCount = 0
								local firstBranch: string? = nil
								local firstWip: string? = nil
								for _, rb in ipairs(binding.repos) do
									if type(rb) == "table" then
										if rb.dirtyLocalChanges == true then
											uDirty = true
											dirtyWarning = true
										end
										uCount += tonumber(rb.dirtyFileCount) or 0
										if not firstBranch and type(rb.branch) == "string" then firstBranch = rb.branch end
										if not firstWip and type(rb.wipRef) == "string" then firstWip = rb.wipRef end
									end
								end
								local uEntry = unitMap[binding.unitId or uName]
								if uEntry then
									uEntry.dirtyLocalChanges = uDirty
									uEntry.dirtyFileCount = uCount
									uEntry.branch = firstBranch
									uEntry.wipRef = firstWip
								end
							end
						end
					end

					local openQCount = 0
					for _, resolved in pairs(openQMap) do
						if not resolved then openQCount += 1 end
					end
					local gatesList = {}
					local hasOpenGate = false
					for _, g in pairs(gateMap) do
						table.insert(gatesList, g)
						if g.status == "open" or g.status == "stale" then hasOpenGate = true end
					end
					table.sort(gatesList, function(a, b) return a.gateId < b.gateId end)

					local unitsList = {}
					local hasOpenUnit = false
					for _, u in pairs(unitMap) do
						table.insert(unitsList, u)
						if u.status == "unclaimed" or u.status == "handed_off" then hasOpenUnit = true end
					end
					table.sort(unitsList, function(a, b) return a.unitId < b.unitId end)

					local conflictBranches = {}
					for cb in pairs(conflictMap) do
						table.insert(conflictBranches, cb)
					end
					table.sort(conflictBranches)

					local bucket = "in_flight"
					if lifecycleStatus == "completed" or lifecycleStatus == "archived" or source == "archived" then
						bucket = "completed_archive"
					elseif #conflictBranches > 0 or hasOpenGate or openQCount > 0 then
						bucket = "needs_decision"
					elseif lifecycleStatus == "handed_off" or (ownershipMode == "intent_driver" and owner == nil) or hasOpenUnit then
						bucket = "ready_for_handoff"
					end

					local visibility = source == "local" and "local" or "team"
					if visibility == "local" then
						table.insert(localDraftIds, meta.id)
					else
						table.insert(buckets[bucket], meta.id)
						if bucket ~= "completed_archive" then activeCount += 1 end
					end

					local briefAbs = joinPath(intentDir, "HANDOFF.md")
					table.insert(intents, {
						uuid = meta.uuid,
						id = meta.id,
						title = tostring(meta.title or meta.id),
						scope = tostring(meta.scope or "feature"),
						visibility = visibility,
						phase = phase,
						stage = stage,
						lifecycleStatus = lifecycleStatus,
						queueBucket = bucket,
						ownershipMode = ownershipMode,
						owner = owner,
						handoffTarget = handoffTarget,
						epoch = epoch,
						repos = type(meta.repos) == "table" and meta.repos or {},
						openQuestionCount = openQCount,
						unresolvedConflictCount = #conflictBranches,
						conflictBranches = conflictBranches,
						dirtyCodeWarning = dirtyWarning,
						stale = false,
						lastEventAtIso = lastEvIso,
						branch = type(meta.branch) == "string" and meta.branch or nil,
						draftPr = type(meta.draftPr) == "table" and meta.draftPr or nil,
						handoffBriefPath = tern.fs.exists(briefAbs) and briefAbs or nil,
						forkedFromId = (type(meta.forkedFrom) == "table" and type(meta.forkedFrom.parentId) == "string") and meta.forkedFrom.parentId or nil,
						gates = gatesList,
						units = unitsList,
					})
				end
			end
		end
	end

	for _, base in ipairs(candidateRoots) do
		scanPortableRoot(joinPath(base, "active"), "active")
		scanPortableRoot(joinPath(joinPath(base, ".local"), "drafts"), "local")
		scanPortableRoot(joinPath(base, "intents"), "archived")
	end

	return {
		foundPortableIntents = #intents > 0,
		syncConfigFound = syncConfigFound,
		staleThresholdDays = staleDays,
		activeIntentCount = activeCount,
		buckets = buckets,
		localDraftIds = localDraftIds,
		intents = intents,
	}
end

function M.signature(cwdHint: string?, selectedIntentOverride: string?): string
	local cfg = Config.resolve(cwdHint)
	if not tern.fs.exists(cfg.rootPath) then return "missing:" .. cfg.rootPath end
	local activeSpace = trim(readSafe(joinPath(cfg.rootPath, "active-space"), 256))
	if activeSpace == "" then activeSpace = "default" end
	local intentsDir = joinPath(joinPath(joinPath(cfg.rootPath, "spaces"), activeSpace), "intents")
	local activeIntent = selectedIntentOverride or trim(readSafe(joinPath(intentsDir, "active-intent"), 256))
	local runPath = activeIntent ~= "" and joinPath(intentsDir, activeIntent) or nil
	local parts = { cfg.rootPath, activeSpace, activeIntent }
	if runPath and isDirectory(runPath) then
		local eng = joinPath(runPath, ".aidlc-engine")
		table.insert(parts, readSafe(joinPath(runPath, "aidlc-state.md"), MAX_SMALL) or "")
		table.insert(parts, readSafe(joinPath(eng, "active-directive.json"), 16384) or "")
		table.insert(parts, readSafe(joinPath(eng, "human-turn"), 128) or "")
		table.insert(parts, readSafe(joinPath(eng, "engine-touch"), 128) or "")
		table.insert(parts, readSafe(joinPath(eng, "stop-hook/block-count.json"), 4096) or "")
	end
	-- Track portable team-sync event shards & code bindings under active/ and .local/drafts/
	local activeDir = joinPath(cfg.rootPath, "active")
	if isDirectory(activeDir) then
		for _, id in ipairs(listDirSafe(activeDir)) do
			local idir = joinPath(activeDir, id)
			if isDirectory(idir) then
				table.insert(parts, readSafe(joinPath(idir, "intent.json"), 4096) or "")
				local evDir = joinPath(idir, "events")
				if isDirectory(evDir) then
					for _, ef in ipairs(listDirSafe(evDir)) do
						if string.sub(ef, -6) == ".jsonl" then
							table.insert(parts, readSafe(joinPath(evDir, ef), MAX_SMALL) or "")
						end
					end
				end
			end
		end
	end
	return tern.sha256(table.concat(parts, "\n---\n"))
end

function M.load(cwdHint: string?, selectedIntentOverride: string?)
	local cfg = Config.resolve(cwdHint)
	local foundRoot = tern.fs.exists(cfg.rootPath)
	local activeSpace = trim(readSafe(joinPath(cfg.rootPath, "active-space"), 256))
	if activeSpace == "" then activeSpace = "default" end
	local cloneId = trim(readSafe(joinPath(cfg.rootPath, ".aidlc-clone-id"), 256))
	if cloneId == "" then cloneId = nil end

	local spaceDir = joinPath(joinPath(cfg.rootPath, "spaces"), activeSpace)
	local intentsDir = joinPath(spaceDir, "intents")
	local intents = readIntents(intentsDir)

	local diskActiveIntent = trim(readSafe(joinPath(intentsDir, "active-intent"), 256))
	local activeIntentId = selectedIntentOverride
	if not activeIntentId or activeIntentId == "" then
		activeIntentId = diskActiveIntent ~= "" and diskActiveIntent or (intents[1] and intents[1].id or nil)
	end

	local runPath = (activeIntentId and isDirectory(joinPath(intentsDir, activeIntentId)))
		and joinPath(intentsDir, activeIntentId)
		or nil

	-- Saved compose plans in `<root>/scopes/*.md`
	local savedPlans = {}
	local scopesDir = joinPath(cfg.rootPath, "scopes")
	for _, f in ipairs(listDirSafe(scopesDir)) do
		if string.sub(f, -3) == ".md" then
			table.insert(savedPlans, { name = string.gsub(f, "%.md$", ""), absPath = joinPath(scopesDir, f) })
		end
	end

	-- CodeKB maps in `spaces/<space>/codekb/<repo>/`
	local codeKbRepos = {}
	local codekbDir = joinPath(spaceDir, "codekb")
	for _, repo in ipairs(listDirSafe(codekbDir)) do
		local rdir = joinPath(codekbDir, repo)
		if isDirectory(rdir) then
			local files = {}
			for _, f in ipairs(listDirSafe(rdir)) do
				if string.sub(f, 1, 1) ~= "." then
					table.insert(files, { name = f, absPath = joinPath(rdir, f) })
				end
			end
			table.insert(codeKbRepos, { repo = repo, files = files })
		end
	end

	local snap: any = {
		config = cfg,
		foundRoot = foundRoot,
		rootPath = cfg.rootPath,
		activeSpace = activeSpace,
		cloneId = cloneId,
		intents = intents,
		activeIntentId = activeIntentId,
		runPath = runPath,
		projectInfo = {},
		scopeConfig = {},
		workspaceState = {},
		currentStatus = {
			lifecyclePhase = "",
			currentStage = "",
			nextStage = "",
			status = "Idle",
			lastUpdated = "",
		},
		resumePoint = {},
		scope = "",
		requestText = nil,
		phases = {},
		stages = {},
		runtimeGraph = nil,
		activeDirective = nil,
		turnOwner = "unknown",
		humanTurnTs = nil,
		engineTouchTs = nil,
		hooksHealth = {},
		stopHookBlocks = 0,
		units = {},
		codeKbRepos = codeKbRepos,
		savedPlans = savedPlans,
		auditEvents = {},
		deployLedgerCount = 0,
		specSummaryText = nil,
		verificationCommand = nil,
	}

	if not runPath then
		for _, p in ipairs(M.PHASES) do
			table.insert(snap.phases, { id = p.id, label = p.label, status = "Pending" })
		end
		return snap
	end

	local parsedState = parseStateMd(readSafe(joinPath(runPath, "aidlc-state.md"), MAX_READ))
	snap.projectInfo = parsedState.projectInfo
	snap.scopeConfig = parsedState.scopeConfig
	snap.workspaceState = parsedState.workspaceState
	snap.currentStatus = parsedState.currentStatus
	snap.resumePoint = parsedState.resumePoint
	snap.scope = string.lower(trim(parsedState.projectInfo["Scope"] or ""))
	if snap.scope == "" then
		for _, it in ipairs(intents) do
			if it.id == activeIntentId and it.scope then
				snap.scope = string.lower(it.scope)
				break
			end
		end
	end

	local projDesc = readJsonSafe(joinPath(runPath, "project-description.json"))
	if type(projDesc) == "table" then
		snap.requestText = projDesc.description or projDesc.request or projDesc.prompt or projDesc.text or nil
	end
	snap.runtimeGraph = readJsonSafe(joinPath(runPath, "runtime-graph.json"))
	snap.specSummaryText = readSafe(joinPath(runPath, "spec-summary.md"), MAX_SMALL)
	snap.verificationCommand = trim(readSafe(joinPath(runPath, "verification-command.txt"), 4096))
	if snap.verificationCommand == "" then snap.verificationCommand = nil end

	local ledgerRaw = readSafe(joinPath(runPath, "deploy-ledger.jsonl"), MAX_SMALL)
	if ledgerRaw then
		local count = 0
		for line in string.gmatch(ledgerRaw, "[^\r\n]+") do
			if trim(line) ~= "" then count += 1 end
		end
		snap.deployLedgerCount = count
	end

	local engineDir = joinPath(runPath, ".aidlc-engine")
	snap.activeDirective = normalizeDirective(readJsonSafe(joinPath(engineDir, "active-directive.json")))

	local ht = trim(readSafe(joinPath(engineDir, "human-turn"), 128))
	local et = trim(readSafe(joinPath(engineDir, "engine-touch"), 128))
	snap.humanTurnTs = ht ~= "" and ht or nil
	snap.engineTouchTs = et ~= "" and et or nil
	if snap.activeDirective and not snap.activeDirective.settled then
		local k = snap.activeDirective.kind
		if k == "present-gate" or k == "ask" or k == "parked" then
			snap.turnOwner = "human"
		elseif k == "run-stage" or k == "dispatch-subagent" or k == "invoke-swarm" or k == "load-steering" then
			snap.turnOwner = "agent"
		end
	elseif ht ~= "" and et ~= "" then
		snap.turnOwner = ht >= et and "agent" or "human"
	end

	local hhDir = joinPath(engineDir, "hooks-health")
	for _, f in ipairs(listDirSafe(hhDir)) do
		if string.sub(f, -5) == ".last" then
			local stamp = trim(readSafe(joinPath(hhDir, f), 128))
			table.insert(snap.hooksHealth, { name = string.gsub(f, "%.last$", ""), stamp = stamp ~= "" and stamp or "ok" })
		end
	end

	local blockCount = readJsonSafe(joinPath(engineDir, "stop-hook/block-count.json"))
	if type(blockCount) == "table" then
		snap.stopHookBlocks = tonumber(blockCount.count or blockCount.blocks or 0) or 0
	elseif type(blockCount) == "number" then
		snap.stopHookBlocks = blockCount
	end

	for _, p in ipairs(M.PHASES) do
		table.insert(snap.phases, {
			id = p.id,
			label = p.label,
			status = parsedState.phaseStatus[p.id] or "Pending",
		})
	end

	-- Merge canonical 32 stages with parsed `aidlc-state.md` rows (plus any unknown future stages cleanly!)
	local addedSlugs = {}
	for _, meta in ipairs(M.STAGES) do
		local row = parsedState.stageBySlug[meta.slug]
		if row then
			addedSlugs[meta.slug] = true
			local artifacts, qFiles = discoverStageArtifacts(runPath, row.phase, meta.slug)
			table.insert(snap.stages, {
				number = meta.num,
				slug = meta.slug,
				title = meta.title,
				phase = row.phase,
				agent = meta.agent,
				standalone = meta.standalone == true,
				marker = row.marker,
				state = row.state,
				plan = row.plan,
				validity = row.validity,
				sensors = readSensorsForStage(engineDir, meta.slug),
				artifacts = artifacts,
				questionFiles = qFiles,
			})
		end
	end
	-- Preserve any custom/future stages emitted by aidlc-state.md that aren't in the 32-stage table
	for _, row in ipairs(parsedState.stageRows) do
		if not addedSlugs[row.slug] then
			addedSlugs[row.slug] = true
			local artifacts, qFiles = discoverStageArtifacts(runPath, row.phase, row.slug)
			table.insert(snap.stages, {
				number = "*",
				slug = row.slug,
				title = row.slug,
				phase = row.phase,
				agent = "Stage agent",
				standalone = false,
				marker = row.marker,
				state = row.state,
				plan = row.plan,
				validity = row.validity,
				sensors = readSensorsForStage(engineDir, row.slug),
				artifacts = artifacts,
				questionFiles = qFiles,
			})
		end
	end

	snap.units = parseUnits(runPath)
	snap.auditEvents = readAuditTail(runPath)
	snap.teamWorkspace = readTeamWorkspace(cfg.rootPath, cfg.workspace)
	return snap
end

function M.readArtifact(path: string): string?
	return readSafe(path, MAX_READ)
end

function M.readQuestions(path: string)
	local raw = readSafe(path, MAX_READ)
	if not raw then return {} end
	return Patcher.parseQuestions(raw)
end

function M.patchQuestionFile(path: string, questionId: string, optionKey: string?, customText: string?): (boolean, string?)
	local raw = readSafe(path, MAX_READ)
	if not raw then return false, "Question file not found" end
	local updated, err = Patcher.patchAnswer(raw, questionId, optionKey, customText)
	if not updated then return false, err or "Patch failed" end
	local wok, werr = pcall(tern.fs.write, path, updated)
	if not wok then return false, tostring(werr) end
	return true, nil
end

return M
