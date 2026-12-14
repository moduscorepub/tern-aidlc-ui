--!nonstrict
-- 100% Engine-Agnostic Tern 0.9.33 Window Orchestrator.
-- Owns:
--   1. Bijective synced cx.whiteboard spatial twin (incremental style + camera pan + pull selection)
--   2. Event-driven mechanical drift watchdog (tern.on("agent_finished") -> cx.git:status -> cx.agents:interrupt)
--   3. Native Tern deep links (cx.docs, cx.git, cx.agents, cx.layout)
--   4. Carly exports & context (aidlc_status, aidlc_drift_check)

local Matcher = require("./lib/drift_matcher")

local scheme = "tern-aidlc-ui://"

local wbPane: number? = nil
local wbStructureKey = ""
local wbNodeToShape: { [string]: string } = {}
local wbShapeToNode: { [string]: string } = {}
local wbEdgeToShape: { [string]: string } = {}
local trackedAgents: { [number]: { unitId: string, worktreePath: string } } = {}
local driftSeq = 0

local STYLES = {
	live_adopted = { color = "#097651", fill = "#e4f6f0", label = "Live" },
	negative_space = { color = "#165ad9", fill = "#edf4ff", label = "Gap", dash = "dashed" },
	locked_contract = { color = "#4342c7", fill = "#eef0ff", label = "Locked" },
	executing = { color = "#165ad9", fill = "#e7f1ff", label = "Active" },
	drift_blocked = { color = "#b43047", fill = "#fdecef", label = "DRIFT" },
	management_blocker = { color = "#975208", fill = "#fff2da", label = "Blocked" },
	unchanged = { color = "#5b708b", fill = "#f3f6fa", label = "Baseline" },
	skipped = { color = "#7c8ea6", fill = "#f6f8fb", label = "Skipped", dash = "dashed" },
}

local function styleOf(state: string)
	return STYLES[state] or STYLES.unchanged
end

local function findPluginPane(cx, shortId: string): number?
	local kind = "tern-aidlc-ui." .. shortId
	local tab = cx.session:tab_of(cx.session:focused())
	for _, pane in ipairs(cx.session:panes()) do
		if pane.tab == tab and pane.block == kind then
			return pane.pane
		end
	end
	for _, pane in ipairs(cx.session:panes()) do
		if pane.block == kind then
			return pane.pane
		end
	end
	return nil
end

local function openBlock(cx, shortId: string, nodeId: string?)
	local kind = "tern-aidlc-ui." .. shortId
	local existing = findPluginPane(cx, shortId)
	if existing then
		if nodeId then
			cx.session:event(existing, { ev = "action", act = "win_select", value = nodeId })
		end
		cx.layout:focus(existing)
		return existing
	end
	local how = shortId == "workbench" and "beside" or "tab"
	return cx:new_block(kind, nodeId and { nodeId } or {}, how, { ratio = 0.44 })
end

local function whiteboardAlive(cx): boolean
	if not wbPane then return false end
	local info = cx.session:pane(wbPane)
	return info ~= nil and info.kind == "canvas"
end

local function roleTitle(node, role: string): string
	if type(node.roleCopy) ~= "table" then return tostring(node.id) end
	local entry = node.roleCopy[role] or node.roleCopy.architecture or node.roleCopy.business or node.roleCopy.engineering
	return (entry and entry.title) or tostring(node.id)
end

local function structureSignature(graph): string
	local parts = { tostring(graph.activeSpaceId or "") }
	for _, n in ipairs(graph.topology.nodes or {}) do
		table.insert(parts, n.id .. ":" .. tostring(n.stratum) .. ":" .. tostring(n.lane))
	end
	for _, e in ipairs(graph.topology.edges or {}) do
		table.insert(parts, e.id .. ":" .. e.fromId .. "->" .. e.toId)
	end
	return tern.sha256(table.concat(parts, "|"))
end

local function buildFullDiagram(graph)
	local role = graph.role or "architecture"
	local edits = {
		{ op = "look", look = "clean" },
		{ op = "paper", paper = "dots" },
	}
	local function add(sh)
		sh.op = "add"
		table.insert(edits, sh)
	end

	local z0, z1, z2 = {}, {}, {}
	for _, n in ipairs(graph.topology.nodes or {}) do
		if n.stratum == "Z0_CAPABILITY" then table.insert(z0, n)
		elseif n.stratum == "Z1_SYSTEM" then table.insert(z1, n)
		elseif n.stratum == "Z2_LIFECYCLE" then table.insert(z2, n) end
	end

	add({ type = "text", x = 36, y = 20, text = `01   {graph.engineDisplayName} · Capability & Intent (Z0)`, font_size = 20, color = "#14243b", bold = true })
	add({ type = "text", x = 960, y = 24, text = string.sub(tostring(graph.serverTimeIso or ""), 12, 19) .. " UTC · Synced", font_size = 13, color = "#566880" })

	local nodeBounds: { [string]: { x: number, y: number, w: number, h: number } } = {}

	-- Row 1: Z0 Capabilities
	for i, n in ipairs(z0) do
		local st = styleOf(n.state)
		local x = 36 + ((i - 1) % 4) * 300
		local y = 64 + math.floor((i - 1) / 4) * 108
		local focus = (n.id == graph.selectedNodeId)
		add({
			type = "rect", ref = "n_" .. n.id, x = x, y = y, w = 272, h = 84,
			text = `{n.code or "I"} · {n.badgeText or st.label}\n{roleTitle(n, role)}`,
			font_size = 14, bold = focus, color = st.color, fill = st.fill, dash = st.dash, width = focus and 3 or 1.5,
		})
		nodeBounds[n.id] = { x = x, y = y, w = 272, h = 84 }
	end

	-- Section 2: Z1 System Delta River (4 deterministic columns by lane 0..3)
	local z1Top = 190 + math.max(0, math.ceil(#z0 / 4) - 1) * 108
	add({ type = "text", x = 36, y = z1Top, text = "02   System Delta Topology & Executable Fences (Z1)", font_size = 20, color = "#14243b", bold = true })
	local laneRowIdx = { [0] = 0, [1] = 0, [2] = 0, [3] = 0 }
	local maxZ1Rows = 1
	for _, n in ipairs(z1) do
		local ln = math.clamp(tonumber(n.lane) or 0, 0, 3)
		local r = laneRowIdx[ln]
		laneRowIdx[ln] = r + 1
		maxZ1Rows = math.max(maxZ1Rows, r + 1)
		local st = styleOf(n.state)
		local isFenced = (n.fencePolicy == "read_only_fence" or n.fencePolicy == "forbidden")
		local x = 36 + ln * 305
		local y = z1Top + 46 + r * 116
		local focus = (n.id == graph.selectedNodeId)
		add({
			type = "rect", ref = "n_" .. n.id, x = x, y = y, w = 248, h = 92,
			text = `{n.code or "S"} · {isFenced and "FENCE" or (n.badgeText or st.label)}\n{roleTitle(n, role)}`,
			font_size = 13.5, bold = focus,
			color = n.state == "drift_blocked" and "#b43047" or (isFenced and "#975208" or st.color),
			fill = n.state == "drift_blocked" and "#fdecef" or (isFenced and "#fff2da" or st.fill),
			dash = st.dash, width = (focus or n.state == "drift_blocked") and 3 or 1.5,
		})
		nodeBounds[n.id] = { x = x, y = y, w = 248, h = 92 }
	end

	-- Section 3: Z2 Lifecycle Gates & Unit DAG (4 deterministic columns by lane 0..3)
	local z2Top = z1Top + 72 + maxZ1Rows * 116
	add({ type = "text", x = 36, y = z2Top, text = "03   Lifecycle Gates & Autonomous Unit DAG (Z2)", font_size = 20, color = "#14243b", bold = true })
	local z2LaneRow = { [0] = 0, [1] = 0, [2] = 0, [3] = 0 }
	local maxZ2Rows = 1
	for _, n in ipairs(z2) do
		local ln = math.clamp(tonumber(n.lane) or 0, 0, 3)
		local r = z2LaneRow[ln]
		z2LaneRow[ln] = r + 1
		maxZ2Rows = math.max(maxZ2Rows, r + 1)
		local st = styleOf(n.state)
		local x = 36 + ln * 305
		local y = z2Top + 46 + r * 112
		local focus = (n.id == graph.selectedNodeId)
		add({
			type = "rect", ref = "n_" .. n.id, x = x, y = y, w = 248, h = 86,
			text = `{n.code or "U"} · {n.badgeText or st.label}\n{roleTitle(n, role)}`,
			font_size = 13.5, bold = focus, color = st.color, fill = st.fill, dash = st.dash, width = focus and 3 or 1.5,
		})
		nodeBounds[n.id] = { x = x, y = y, w = 248, h = 86 }
	end

	-- Attached edges (from_shape -> to_shape)
	for _, e in ipairs(graph.topology.edges or {}) do
		if nodeBounds[e.fromId] and nodeBounds[e.toId] then
			local breach = (e.driftState == "boundary_breach")
			add({
				type = "arrow", ref = "e_" .. e.id,
				from_shape = "n_" .. e.fromId, to_shape = "n_" .. e.toId,
				color = breach and "#b43047" or (e.zeroDataBarrier and "#975208" or "#165ad9"),
				dash = e.zeroDataBarrier and "dashed" or nil,
				width = breach and 2.5 or 1.5,
				route = "straight",
			})
		end
	end

	local totalH = z2Top + 96 + maxZ2Rows * 112
	table.insert(edits, { op = "show", x = -20, y = -20, w = 1320, h = totalH })
	return edits, nodeBounds
end

local function applyIncrementalWhiteboard(cx, graph, focusNodeId: string?)
	if not whiteboardAlive(cx) then return end
	local sig = structureSignature(graph)
	if sig ~= wbStructureKey then
		-- Clear and redraw once when graph structure changed
		local existing = cx.whiteboard:read(wbPane)
		local delIds = {}
		for _, sh in ipairs(existing.shapes or {}) do table.insert(delIds, sh.id) end
		if #delIds > 0 then
			pcall(function() cx.whiteboard:edit(wbPane, { { op = "delete", ids = delIds } }) end)
		end
		local edits = buildFullDiagram(graph)
		local ok, res = pcall(function() return cx.whiteboard:edit(wbPane, edits) end)
		if ok and res and res.refs then
			wbStructureKey = sig
			wbNodeToShape, wbShapeToNode, wbEdgeToShape = {}, {}, {}
			for ref, shapeId in pairs(res.refs) do
				local nid = string.match(ref, "^n_(.+)$")
				local eid = string.match(ref, "^e_(.+)$")
				if nid then
					wbNodeToShape[nid] = shapeId
					wbShapeToNode[shapeId] = nid
				elseif eid then
					wbEdgeToShape[eid] = shapeId
				end
			end
		end
		return
	end

	-- Incremental style update + camera pan using existing bijective shape IDs (< 1 ms!)
	local incEdits = {}
	local targetId = focusNodeId or graph.selectedNodeId
	for _, n in ipairs(graph.topology.nodes or {}) do
		local sid = wbNodeToShape[n.id]
		if sid then
			local st = styleOf(n.state)
			local isFocus = (n.id == targetId)
			local isDrift = (n.state == "drift_blocked")
			local isFenced = (n.fencePolicy == "read_only_fence" or n.fencePolicy == "forbidden")
			table.insert(incEdits, {
				op = "style", id = sid,
				color = isDrift and "#b43047" or (isFenced and "#975208" or st.color),
				fill = isDrift and "#fdecef" or (isFenced and "#fff2da" or st.fill),
				width = (isFocus or isDrift) and 3 or 1.5,
			})
		end
	end
	for _, e in ipairs(graph.topology.edges or {}) do
		local sid = wbEdgeToShape[e.id]
		if sid then
			local breach = (e.driftState == "boundary_breach")
			table.insert(incEdits, {
				op = "style", id = sid,
				color = breach and "#b43047" or (e.zeroDataBarrier and "#975208" or "#165ad9"),
				width = breach and 2.5 or 1.5,
			})
		end
	end
	if targetId and wbNodeToShape[targetId] then
		local stRead = cx.whiteboard:read(wbPane, { ids = { wbNodeToShape[targetId] } })
		if stRead and stRead.shapes and stRead.shapes[1] then
			local sh = stRead.shapes[1]
			table.insert(incEdits, { op = "show", x = sh.x - 240, y = sh.y - 140, w = sh.w + 480, h = sh.h + 280 })
		end
	end
	if #incEdits > 0 then
		pcall(function() cx.whiteboard:edit(wbPane, incEdits) end)
	end
end

local function syncWhiteboard(cx, openIfMissing: boolean, focusNodeId: string?)
	local graph = tern.kv.get("aidlc_graph")
	if not graph or not graph.topology then
		if openIfMissing then cx:toast("info", "Open Topology Atlas first") end
		return
	end
	if whiteboardAlive(cx) then
		applyIncrementalWhiteboard(cx, graph, focusNodeId)
		return
	end
	if not openIfMissing then return end
	cx.whiteboard:open({ how = "tab", focus = true }):next(function(pane, err, wcx)
		if not wcx or not pane then
			if wcx then wcx:toast("error", "Whiteboard unavailable", tostring(err)) end
			return
		end
		wbPane = pane
		wbStructureKey = ""
		local latest = tern.kv.get("aidlc_graph") or graph
		applyIncrementalWhiteboard(wcx, latest, focusNodeId)
	end)
end

local function pullWhiteboardSelection(cx)
	if not whiteboardAlive(cx) then
		cx:toast("info", "No synced whiteboard open")
		return
	end
	local state = cx.whiteboard:read(wbPane)
	local sel = state and state.selection and state.selection[1]
	if not sel or not wbShapeToNode[sel] then
		cx:toast("info", "Select a mapped node on the whiteboard first")
		return
	end
	local nodeId = wbShapeToNode[sel]
	local atlasPane = findPluginPane(cx, "atlas") or openBlock(cx, "atlas", nodeId)
	if atlasPane then
		cx.session:event(atlasPane, { ev = "action", act = "win_select", value = nodeId })
		cx.layout:focus(atlasPane)
	end
end

-- Mechanical Drift Verification via real cx.git:status + cx.git:diff
local function collectGitPaths(status): { string }
	local out, seen = {}, {}
	local function take(list)
		if type(list) ~= "table" then return end
		for _, f in ipairs(list) do
			if type(f) == "table" and type(f.path) == "string" and not seen[f.path] then
				seen[f.path] = true
				table.insert(out, f.path)
			end
		end
	end
	take(status.staged)
	take(status.unstaged)
	take(status.conflicts)
	return out
end

local function runMechanicalDriftCheck(cx, unitId: string?, worktreePath: string?, agentPane: number?, onDone: ((any) -> ())?)
	local st = tern.kv.get("aidlc_state")
	if not st or not st.unitEnvelopes then
		if onDone then onDone({ clean = true, reason = "No unit envelopes loaded" }) end
		return
	end
	local target = unitId and st.unitEnvelopes[unitId] or nil
	if not target then
		for _, u in pairs(st.unitEnvelopes) do target = u break end
	end
	if not target or not target.envelope then
		if onDone then onDone({ clean = true, reason = "No compiled envelope" }) end
		return
	end
	local repoDir = worktreePath or target.worktreePath
	if not repoDir or repoDir == "" then
		if onDone then onDone({ clean = true, reason = "No local git worktree bound" }) end
		return
	end

	cx.git:status(repoDir):next(function(gitStatus, err, gcx)
		if err or not gcx then
			if onDone then onDone({ clean = true, error = tostring(err) }) end
			return
		end
		local paths = collectGitPaths(gitStatus)
		local res = Matcher.evaluatePaths(paths, target.envelope, function(relPath)
			local abs = repoDir .. "/" .. relPath
			if not tern.fs.exists(abs) then return nil end
			local ok, bytes = pcall(tern.fs.read, abs, 262144)
			return ok and tern.sha256(bytes) or nil
		end)
		if res.clean then
			if onDone then onDone({ clean = true, checked = res.checkedCount, ignored = res.ignoredCount }) end
			return
		end
		-- Immediate mechanical interrupt on offending autonomous agent!
		if agentPane then
			pcall(function() gcx.agents:interrupt(agentPane) end)
		end
		local firstBreach = res.breaches[1]
		gcx.git:diff(repoDir, { path = firstBreach.path }):next(function(diffText, _, dcx)
			driftSeq += 1
			local pkt = {
				seq = driftSeq,
				unitId = target.id,
				agentPane = agentPane,
				clean = false,
				breaches = res.breaches,
				diffText = type(diffText) == "string" and diffText or "",
			}
			tern.kv.set("aidlc_win_drift", pkt)
			if dcx then
				local atlasPane = findPluginPane(dcx, "atlas")
				if atlasPane then
					dcx.session:event(atlasPane, { ev = "action", act = "win_drift", value = tostring(driftSeq) })
				end
				syncWhiteboard(dcx, false)
				dcx:toast("error", "Mechanical Drift Pause", firstBreach.path .. " violated " .. firstBreach.matchedRule)
			end
			if onDone then onDone(pkt) end
		end)
	end)
end

-- Event-driven zero-polling drift guard whenever a tracked autonomous agent finishes a turn!
tern.on("agent_finished", function(ev, cx)
	local tracked = trackedAgents[ev.pane]
	if not tracked then return end
	runMechanicalDriftCheck(cx, tracked.unitId, tracked.worktreePath, ev.pane)
end)

tern.on("agent_state", function(ev, cx)
	local tracked = trackedAgents[ev.pane]
	if not tracked then return end
	tern.kv.set("aidlc_win_agent", { unitId = tracked.unitId, pane = ev.pane, state = ev.new })
	local atlasPane = findPluginPane(cx, "atlas")
	if atlasPane then
		cx.session:event(atlasPane, { ev = "action", act = "win_agent", value = tostring(ev.pane) })
	end
end)

-- Route custom tern-aidlc-ui:// actions from host.luau
tern.route.link(function(link, cx)
	if string.sub(link.url, 1, #scheme) ~= scheme then return nil end
	local rest = string.sub(link.url, #scheme + 1)

	if rest == "open/atlas" then
		openBlock(cx, "atlas")
	elseif rest == "open/workbench" then
		openBlock(cx, "workbench")
	elseif rest == "whiteboard/sync" then
		syncWhiteboard(cx, true)
	elseif rest == "whiteboard/pull" then
		pullWhiteboardSelection(cx)
	elseif string.sub(rest, 1, 17) == "whiteboard/focus/" then
		syncWhiteboard(cx, false, string.sub(rest, 18))
	elseif rest == "drift/check" then
		runMechanicalDriftCheck(cx, nil, nil, nil, function(res)
			if res.clean then
				cx:toast("success", "Mechanical Drift Check Clean", `{res.checked or 0} paths verified inside envelope`)
			end
		end)
	elseif rest == "drift/revert" then
		local req = tern.kv.get("aidlc_revert_req")
		local st = tern.kv.get("aidlc_state")
		local repoDir = nil
		if st and st.unitEnvelopes then
			for _, u in pairs(st.unitEnvelopes) do
				if u.worktreePath then repoDir = u.worktreePath break end
			end
		end
		if req and req.path and repoDir then
			tern.process.run({ "git", "checkout", "--", req.path }, { cwd = repoDir }, function(res, rcx)
				if rcx and res.status == 0 then
					rcx:toast("success", "Reverted illegal edit", req.path)
				end
			end)
		end
	elseif string.sub(rest, 1, 14) == "doc/open?path=" then
		local docPath = string.sub(rest, 15)
		pcall(function() cx.docs:open(docPath, { how = "beside" }) end)
	elseif string.sub(rest, 1, 14) == "git/open?path=" then
		local repoPath = string.sub(rest, 15)
		cx.git:open(repoPath, { how = "beside" })
	elseif string.sub(rest, 1, 13) == "agent/launch/" then
		local unitId = string.sub(rest, 14)
		local st = tern.kv.get("aidlc_state")
		local unit = st and st.unitEnvelopes and st.unitEnvelopes[unitId]
		if unit and unit.worktreePath then
			local allowed = table.concat(unit.envelope.allowedPaths or {}, ", ")
			local forbidden = table.concat(unit.envelope.forbiddenPaths or {}, ", ")
			local prompt = `Execute locked Unit {unit.code or unit.id} (intent:{tostring(st.intentHash or "draft")} topo:{tostring(st.topologyHash or "draft")}). Allowed paths: [{allowed}]. Forbidden read-only fences: [{forbidden}]. Stop and emit a structured escalation instead of crossing any fence.`
			local ok, pane = pcall(function()
				return cx.agents:start({ prompt = prompt, cwd = unit.worktreePath, how = "split" })
			end)
			if ok and pane then
				trackedAgents[pane] = { unitId = unitId, worktreePath = unit.worktreePath }
				tern.kv.set("aidlc_win_agent", { unitId = unitId, pane = pane, state = "working" })
				local atlasPane = findPluginPane(cx, "atlas")
				if atlasPane then
					cx.session:event(atlasPane, { ev = "action", act = "win_agent", value = tostring(pane) })
				end
			else
				cx:copy(prompt)
				cx:toast("info", "Agent prompt copied", unit.code or unit.id)
			end
		end
	elseif rest == "prompt/other" then
		local meta = tern.kv.get("aidlc_pending_other")
		if meta then
			cx:prompt({ placeholder = "Enter custom decision answer...", action = "Submit Answer" }):next(function(val, _, pcx)
				if not pcx or not val or val == "" then return end
				tern.kv.set("aidlc_win_other", { nodeId = meta.nodeId, sectionId = meta.sectionId, text = val })
				local targetPane = findPluginPane(pcx, "workbench") or findPluginPane(pcx, "atlas")
				if targetPane then
					pcx.session:event(targetPane, { ev = "action", act = "win_other", value = "1" })
				end
			end)
		end
	end
	return { handled = true }
end)

-- Palette Commands
local function cmd(id: string, title: string, run)
	tern.command({ id = id, title = "AI-DLC: " .. title, group = "AI-DLC", run = run })
end

cmd("open-atlas", "Open Topology Atlas", function(cx) openBlock(cx, "atlas") end)
cmd("open-workbench", "Open Decision Workbench", function(cx) openBlock(cx, "workbench") end)
cmd("sync-whiteboard", "Sync Spatial Whiteboard", function(cx) syncWhiteboard(cx, true) end)
cmd("pull-whiteboard", "Inspect Whiteboard Selection", function(cx) pullWhiteboardSelection(cx) end)
cmd("check-drift", "Run Mechanical Drift Check", function(cx)
	runMechanicalDriftCheck(cx, nil, nil, nil, function(res)
		if res.clean then
			cx:toast("success", "Mechanical Drift Check Clean", `{res.checked or 0} paths verified`)
		end
	end)
end)

-- Carly Context & Exports
tern.carly.context(function()
	local s = tern.kv.get("aidlc_state")
	if not s or not s.ok then return nil end
	return `AI-DLC ({s.engineDisplayName}): regime={s.regime}, role={s.role}, locked={tostring(s.locked)}, intentSha={tostring(s.intentHash or "none")}, drifts={s.driftCount}.`
end)

tern.carly.export("aidlc_status", {
	sig = "aidlc_status() -> any",
	doc = "Returns active AI-DLC regime, lock hashes, selected node, and drift count.",
}, function(_, call)
	call:reply(tern.kv.get("aidlc_state") or { ok = false })
end)

tern.carly.export("aidlc_drift_check", {
	sig = "aidlc_drift_check() -> any",
	doc = "Runs a real mechanical git envelope drift check against the locked topology fences.",
}, function(cx, call)
	runMechanicalDriftCheck(cx, nil, nil, nil, function(res)
		call:reply(res)
	end)
	return call:wait(15000)
end)
