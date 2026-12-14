--!nonstrict
-- 100% Engine-Agnostic Tern 0.9.33 UI Shell for AI-DLC Control Room.
-- Charter v1.0 Invariant I1: ZERO fork-specific paths, ZERO engine conditionals,
-- ZERO hard-coded stage names. All data arrives via Canonical Protocol v1.

local u = tern.ui
local Driver = require("./lib/driver")

local scheme = "tern-aidlc-ui://"

local ZOOMS = {
	{ id = "Z0_CAPABILITY", short = "Z0 Cap", label = "Capability & Intent" },
	{ id = "Z1_SYSTEM", short = "Z1 System", label = "System Delta" },
	{ id = "Z2_LIFECYCLE", short = "Z2 Gates", label = "Lifecycle & Units" },
	{ id = "Z3_EXECUTION", short = "Z3 Live", label = "Live Execution" },
}

local ADDENDUMS = {
	{ id = "unified", label = "Unified" },
	{ id = "lifecycle", label = "Lifecycle" },
	{ id = "blast_radius", label = "Blast Radius" },
	{ id = "lineage", label = "Lineage" },
	{ id = "live_workspace", label = "Live Ops" },
}

local ROLES = {
	{ id = "business", label = "Business" },
	{ id = "architecture", label = "Arch" },
	{ id = "engineering", label = "Eng" },
}

local STATE_STYLE = {
	live_adopted = { "Live", "green", "live", false },
	negative_space = { "Gap", "blue", "dashed", true },
	locked_contract = { "Locked", "indigo", "locked", false },
	executing = { "Active", "blue", "locked", false },
	drift_blocked = { "Drift Pause", "red", "drift", false },
	management_blocker = { "Blocked", "amber", "blocked", false },
	unchanged = { "Baseline", "quiet", "", false },
	skipped = { "Skipped", "quiet", "", false },
}

local activeDriver = nil
local snap = nil
local problem: string? = nil
local pendingCmd: string? = nil
local mounted = {}

-- Shared synchronized UI selection across Atlas + Workbench panes
local shared = {
	role = "business",
	zoom = "Z0_CAPABILITY",
	addendum = "unified",
	selectedNodeId = nil :: string?,
	rippleOn = false,
	fenceMode = false,
	scrubRev = "live",
	confirmGateId = nil :: string?,
	confirmActionId = nil :: string?,
	activeScenarioBySec = {} :: { [string]: string },
}

local function toneOf(stateName)
	return STATE_STYLE[stateName] or { tostring(stateName or "Mapped"), "quiet", "", false }
end

local function push(list, item)
	if item ~= nil then table.insert(list, item) end
end

local function box(class, children, extra)
	local p = extra or {}
	p.class = class
	return u.el("div", p, children)
end

local function text(class, value)
	return u.el("div", { class = class, text = tostring(value or "") })
end

local function btn(label, act, class, children, disabled, key)
	return u.el("button", {
		class = class or "link",
		text = not children and label or nil,
		aria = label,
		key = key or act,
		actions = { click = act },
		disabled = disabled or false,
	}, children)
end

local function tag(label, tone, dashed)
	return text("tag " .. tone .. (dashed and " dashed" or ""), label)
end

local function findNode(id: string?)
	if not snap or not id then return nil end
	for _, n in ipairs(snap.topology.nodes) do
		if n.id == id then return n end
	end
	return nil
end

local function nodesInStratum(stratum: string)
	local out = {}
	if not snap then return out end
	for _, n in ipairs(snap.topology.nodes) do
		if n.stratum == stratum then
			table.insert(out, n)
		end
	end
	table.sort(out, function(a, b)
		if (a.lane or 0) ~= (b.lane or 0) then return (a.lane or 0) < (b.lane or 0) end
		return (a.order or 0) < (b.order or 0)
	end)
	return out
end

local function roleText(node, field)
	if not node or type(node.roleCopy) ~= "table" then return "" end
	local entry = node.roleCopy[shared.role] or node.roleCopy.business or node.roleCopy.architecture or node.roleCopy.engineering
	return entry and entry[field] or ""
end

local function computeRippleSets(rootId: string?)
	local up, down = {}, {}
	if not snap or not rootId then return up, down end
	local edges = snap.topology.edges or {}
	local qDown = { rootId }
	local seenDown = { [rootId] = true }
	while #qDown > 0 do
		local cur = table.remove(qDown, 1)
		for _, e in ipairs(edges) do
			if e.fromId == cur and not seenDown[e.toId] then
				seenDown[e.toId] = true
				down[e.toId] = true
				table.insert(qDown, e.toId)
			end
		end
	end
	local qUp = { rootId }
	local seenUp = { [rootId] = true }
	while #qUp > 0 do
		local cur = table.remove(qUp, 1)
		for _, e in ipairs(edges) do
			if e.toId == cur and not seenUp[e.fromId] then
				seenUp[e.fromId] = true
				up[e.fromId] = true
				table.insert(qUp, e.fromId)
			end
		end
	end
	return up, down
end

local function publishKv()
	local sel = findNode(shared.selectedNodeId)
	local driftCount = (snap and snap.activeDrifts) and #snap.activeDrifts or 0
	local unitEnvelopes = {}
	if snap and snap.topology and snap.topology.nodes then
		for _, n in ipairs(snap.topology.nodes) do
			if n.envelope then
				unitEnvelopes[n.id] = {
					id = n.id,
					code = n.code,
					envelope = n.envelope,
					worktreePath = n.bindings and n.bindings.worktreePath or nil,
				}
			end
		end
	end
	local summary = {
		ok = snap ~= nil,
		engineDisplayName = snap and snap.capabilities.engineDisplayName or "AI-DLC",
		writeMode = snap and snap.capabilities.writeMode or "read_only_observer",
		activeSpaceId = snap and snap.activeSpaceId or nil,
		activeIntentId = snap and snap.activeIntentId or nil,
		regime = snap and snap.regime or "inception",
		role = shared.role,
		zoom = shared.zoom,
		addendum = shared.addendum,
		selectedNodeId = shared.selectedNodeId,
		rippleOn = shared.rippleOn,
		driftCount = driftCount,
		locked = snap and snap.lockStatus and snap.lockStatus.locked == true or false,
		intentHash = snap and snap.lockStatus and snap.lockStatus.intentHash or nil,
		topologyHash = snap and snap.lockStatus and snap.lockStatus.topologyHash or nil,
		revision = snap and snap.revision or 0,
		selectedTitle = sel and roleText(sel, "title") or nil,
		unitEnvelopes = unitEnvelopes,
	}
	tern.kv.set("aidlc_state", summary)
	if snap then
		tern.kv.set("aidlc_graph", {
			revision = snap.revision,
			stateHash = snap.stateHash,
			engineDisplayName = snap.capabilities.engineDisplayName,
			activeSpaceId = snap.activeSpaceId,
			regime = snap.regime,
			role = shared.role,
			zoom = shared.zoom,
			selectedNodeId = shared.selectedNodeId,
			rippleOn = shared.rippleOn,
			serverTimeIso = snap.serverTimeIso,
			topology = snap.topology,
			activeDrifts = snap.activeDrifts,
		})
	end
end

local function syncBlockStatuses()
	if not snap then return end
	local driftCount = #snap.activeDrifts
	for _, entry in pairs(mounted) do
		if not entry.state.isWorkbench then
			pcall(function()
				if driftCount > 0 then
					local first = snap.activeDrifts[1]
					entry.cx:status("blocked", {
						kind = first.kind == "intent_escalation" and "question" or "permission",
						msg = first.roleMessage and first.roleMessage[shared.role] or "Mechanical drift pause",
					})
				elseif snap.regime == "construction" then
					entry.cx:status("working", { msg = "Autonomous Construction active" })
				elseif snap.regime == "operations" then
					entry.cx:status("done", { msg = "Audit Passport sealed" })
				else
					entry.cx:status(nil)
				end
			end)
		end
	end
end

local function renderAll()
	publishKv()
	syncBlockStatuses()
	pcall(tern.chrome.refresh)
	for pane, entry in pairs(mounted) do
		if not pcall(function() entry.cx:render() end) then
			mounted[pane] = nil
		end
	end
end

local function ensureSelection()
	if not snap then return end
	local current = findNode(shared.selectedNodeId)
	if current then return end
	local inZoom = nodesInStratum(shared.zoom)
	if #inZoom > 0 then
		shared.selectedNodeId = inZoom[1].id
	elseif #snap.topology.nodes > 0 then
		shared.selectedNodeId = snap.topology.nodes[1].id
		shared.zoom = snap.topology.nodes[1].stratum
	end
end

local function ensureDriver(cwd: string?)
	if activeDriver then return end
	activeDriver = Driver.resolve(cwd)
	activeDriver:start(function(nextSnap)
		snap, problem = nextSnap, nil
		ensureSelection()
		renderAll()
	end, function(errMsg)
		problem = errMsg
		renderAll()
	end)
end

local function dispatchCommand(cx, cmd, done)
	if not activeDriver then return end
	pendingCmd = cmd.cmd
	renderAll()
	activeDriver:send(cmd, function(ok, res, err)
		pendingCmd = nil
		if not ok then
			cx:toast("error", "Command rejected", tostring(err or "Unknown adapter error"))
		elseif done then
			done(res)
		end
		renderAll()
	end)
end

-- Host Widget Bar Indicator (`tern-aidlc/pulse`)
tern.chrome.widget("pulse", {
	name = "AI-DLC Pulse",
	description = "Active intent regime, unit lock state, and mechanical drift alerts",
	icon = "sparkle",
	styles = { "text", "bar", "ring" },
	render = function()
		local openCmd = "plugin.tern-aidlc-ui.open-atlas"
		if not snap then
			return { text = problem and "AI-DLC offline" or "AI-DLC connecting", tone = "muted", command = openCmd }
		end
		local drifts = #snap.activeDrifts
		local locked = snap.lockStatus and snap.lockStatus.locked
		local label = `{snap.capabilities.engineDisplayName} · `
			.. (drifts > 0 and `{drifts} drift` or (locked and snap.regime or "Inception"))
		return {
			command = openCmd,
			text = label,
			tone = drifts > 0 and "error" or (snap.regime == "construction" and "accent" or "muted"),
			value = snap.regime == "operations" and 1 or (snap.regime == "construction" and 0.65 or 0.3),
			card = {
				{ id = "engine", label = "Engine", text = snap.capabilities.engineDisplayName .. " (" .. snap.capabilities.writeMode .. ")" },
				{ id = "regime", label = "Regime", text = string.upper(string.sub(snap.regime, 1, 1)) .. string.sub(snap.regime, 2) },
				{
					id = "drift",
					label = "Drift Guard",
					text = drifts > 0 and `{drifts} paused — click to resolve` or "Clean inside envelope",
					tone = drifts > 0 and "error" or "ok",
					actions = {
						{ id = "open_atlas", label = "Atlas" },
						{ id = "sync_wb", label = "Whiteboard" },
					},
				},
			},
		}
	end,
})

tern.on("widget_action", function(ev, cx)
	if ev.widget ~= "pulse" then return end
	if ev.act == "open_atlas" then
		cx:open(scheme .. "open/atlas")
	elseif ev.act == "sync_wb" then
		cx:open(scheme .. "whiteboard/sync")
	end
end)

-- Bidirectional CLI <-> UI Command Lens (`tern.lens.define`)
tern.lens.define("aidlc-cli", {
	open = function(run, cx)
		return {
			cmd = run.line,
			passed = 0,
			failed = 0,
			skipped = 0,
			lines = {},
			status = nil :: number?,
			cx = cx,
		}
	end,
	line = function(st, l)
		table.insert(st.lines, l.text)
		if #st.lines > 40 then table.remove(st.lines, 1) end
		local p = string.match(l.text, "(%d+)%s+pass")
		local f = string.match(l.text, "(%d+)%s+fail")
		local sk = string.match(l.text, "(%d+)%s+skip")
		if p then st.passed = tonumber(p) or st.passed end
		if f then st.failed = tonumber(f) or st.failed end
		if sk then st.skipped = tonumber(sk) or st.skipped end
		if string.find(l.text, "[PASS]", 1, true) then st.passed += 1 end
		if string.find(l.text, "[FAIL]", 1, true) then st.failed += 1 end
	end,
	finish = function(st, status)
		st.status = status
		if activeDriver and snap then
			local targetUnit = nil
			for _, n in ipairs(snap.topology.nodes) do
				if n.stratum == "Z2_LIFECYCLE" and n.engineKind == "unit" then
					targetUnit = n.id
					break
				end
			end
			if targetUnit then
				activeDriver:send({
					cmd = "ingest_telemetry",
					source = "lens",
					payload = {
						unitId = targetUnit,
						summary = {
							passed = st.passed,
							failed = st.failed,
							skipped = st.skipped,
							took = "CLI Lens",
						},
					},
				})
			end
		end
	end,
	view = function(st)
		if st.passed == 0 and st.failed == 0 and st.status == nil then
			return nil
		end
		return u.card("AI-DLC CLI Sync", {
			u.test_summary(st.passed, st.failed, st.skipped, st.status == 0 and "synced" or "exit " .. tostring(st.status)),
			u.button("Open Topology Atlas", { variant = "default", actions = { click = "open_atlas" } }),
		}, { icon = "sparkle" })
	end,
	event = function(_, ev, cx)
		if ev.ev == "action" and ev.act == "open_atlas" then
			cx:open(scheme .. "open/atlas")
		end
	end,
})

tern.on("pane_exited", function(ev)
	mounted[ev.pane] = nil
	renderAll()
end)

tern.on("unload", function()
	if activeDriver then
		activeDriver:stop()
		activeDriver = nil
	end
end)

-- Shared Masthead
local function renderHeader(isWorkbench: boolean)
	local items = {
		box("identity", {
			box("mark", { box("blade", {}), box("blade", {}), box("blade", {}) }),
			text("wordmark", isWorkbench and "Workbench" or "AI-DLC"),
		}),
	}
	if snap then
		table.insert(items, text("engine-pill", snap.capabilities.engineDisplayName))
		if snap.capabilities.writeMode == "read_only_observer" then
			table.insert(items, tag("Read-Only Observer", "amber"))
		end
		if not isWorkbench and #snap.spaces > 1 then
			local spBtns = {}
			for _, sp in ipairs(snap.spaces) do
				table.insert(spBtns, btn(sp.label, "space=" .. sp.id, "seg-btn" .. (sp.id == snap.activeSpaceId and " chosen" or "")))
			end
			table.insert(items, box("seg-bar space-bar", spBtns))
		end
		local roleBtns = {}
		for _, r in ipairs(ROLES) do
			table.insert(roleBtns, btn(r.label, "role=" .. r.id, "seg-btn" .. (shared.role == r.id and " chosen" or "")))
		end
		table.insert(items, box("seg-bar role-bar", roleBtns))
	end
	local hasDrift = snap and #snap.activeDrifts > 0
	local pulseTone = not snap and "quiet" or (hasDrift and "red" or (snap.lockStatus.locked and "green" or "blue"))
	table.insert(items, box("clock", {
		box("pulse " .. pulseTone, {}),
		text("stamp", snap and (string.sub(snap.serverTimeIso or "", 12, 19) .. " UTC") or (problem and "Offline" or "Connecting")),
	}))
	return box("mast", items)
end

local function renderDriftBanners()
	if not snap or #snap.activeDrifts == 0 then return nil end
	local first = snap.activeDrifts[1]
	local msg = (first.roleMessage and first.roleMessage[shared.role]) or "Mechanical drift interrupt"
	local rowBtns = { btn("Inspect Breach", "focus_drift=" .. first.id, "danger") }
	if first.resolutions and first.resolutions[1] then
		push(rowBtns, btn(first.resolutions[1].label, `resolve={first.id}:{first.resolutions[1].id}`, "soft", nil, snap.capabilities.writeMode == "read_only_observer" and "Disabled in Read-Only Observer Mode" or (pendingCmd ~= nil)))
	end
	return box("banner crimson", {
		box("tight-stack grow", {
			text("eyebrow", "MECHANICAL DRIFT INTERRUPT · UNIT PAUSED"),
			text("card-title", msg),
		}),
		box("row wrap", rowBtns),
	})
end

local function renderScrubberBanner()
	if shared.scrubRev == "live" then return nil end
	return box("banner indigo", {
		text("card-title", `Time-Scrubber Preview · Viewing historical revision {shared.scrubRev}`),
		btn("Return to Live", "scrub=live", "cta"),
	})
end

-- Upstream/Downstream edge hint for a node
local function edgeHintFor(nodeId: string)
	if not snap then return "" end
	local ins = {}
	for _, e in ipairs(snap.topology.edges or {}) do
		if e.toId == nodeId then
			local src = findNode(e.fromId)
			table.insert(ins, (src and src.code) or e.fromId)
		end
	end
	if #ins == 0 then return "Source" end
	return "From " .. table.concat(ins, " + ")
end

local function hasZoomChild(stratum: string): string?
	if stratum == "Z0_CAPABILITY" then return "Z1_SYSTEM" end
	if stratum == "Z1_SYSTEM" then return "Z2_LIFECYCLE" end
	if stratum == "Z2_LIFECYCLE" then return "Z3_EXECUTION" end
	return nil
end

-- Render Clickable 4-Lane Delta Topology inside `aidlc.atlas`
local function renderTopologyGrid()
	local zoomNodes = nodesInStratum(shared.zoom)
	local laneTitles = (snap.topology.lanes and snap.topology.lanes[shared.zoom]) or { "Lane 0", "Lane 1", "Lane 2", "Lane 3" }
	local upSet, downSet = {}, {}
	if shared.rippleOn then
		upSet, downSet = computeRippleSets(shared.selectedNodeId)
	end

	-- Group nodes into deterministic lanes 0..3
	local byLane = { [0] = {}, [1] = {}, [2] = {}, [3] = {} }
	for _, n in ipairs(zoomNodes) do
		local ln = math.clamp(tonumber(n.lane) or 0, 0, 3)
		table.insert(byLane[ln], n)
	end

	local laneCols = {}
	for ln = 0, 3 do
		local list = byLane[ln]
		if #list > 0 or shared.zoom == "Z1_SYSTEM" or shared.zoom == "Z2_LIFECYCLE" then
			local cardNodes = {}
			for _, n in ipairs(list) do
				local st = toneOf(n.state)
				local isSel = (n.id == shared.selectedNodeId)
				local classes = "node-card " .. st[3]
				if n.fencePolicy == "read_only_fence" or n.fencePolicy == "forbidden" then
					classes ..= " fenced"
				end
				if isSel then
					classes ..= " selected"
				elseif shared.rippleOn then
					if upSet[n.id] then classes ..= " upstream"
					elseif downSet[n.id] then classes ..= " downstream"
					else classes ..= " dimmed" end
				end

				local badgeLabel = n.badgeText or st[1]
				local badgeTone = (n.fencePolicy == "read_only_fence" or n.fencePolicy == "forbidden") and "amber" or st[2]
				local clickAct = (shared.fenceMode and shared.zoom == "Z1_SYSTEM") and ("fence=" .. n.id) or ("node=" .. n.id)
				local nextZoom = hasZoomChild(n.stratum)

				local footerKids = { text("stamp", edgeHintFor(n.id)) }
				if shared.fenceMode and shared.zoom == "Z1_SYSTEM" then
					table.insert(footerKids, text("stamp", "Click to cycle fence"))
				elseif nextZoom then
					table.insert(footerKids, text("stamp", "Zoom " .. string.sub(nextZoom, 1, 2) .. " ->"))
				end

				local props: { [string]: any } = {
					class = classes,
					key = "card_" .. n.id,
					motionKey = "topo_" .. n.id,
					actions = { click = clickAct },
					aria = roleText(n, "title"),
				}
				table.insert(cardNodes, u.el("button", props, {
					box("between", {
						text("code-chip " .. st[2] .. (st[4] and " dashed" or ""), n.code or "·"),
						tag(badgeLabel, badgeTone, st[4]),
					}),
					text("card-title", roleText(n, "title")),
					text("sub", roleText(n, "subtitle")),
					box("between", footerKids),
				}))
			end
			if #cardNodes == 0 then
				table.insert(cardNodes, text("sub", "No active nodes"))
			end
			local laneProps: { [string]: any } = {
				class = "lane-col",
				key = "lane_" .. tostring(ln),
				transition = "layout",
				transitionMs = 180,
			}
			if shared.zoom == "Z2_LIFECYCLE" and ln == 2 and not snap.lockStatus.locked then
				laneProps.drag = "reorder_unit"
			end
			table.insert(laneCols, u.el("div", laneProps, {
				box("lane-head", {
					text("eyebrow", laneTitles[ln + 1] or ("Lane " .. tostring(ln))),
					text("stamp", tostring(#list)),
				}),
				box("tight-stack", cardNodes),
			}))
		end
	end

	local colCls = #laneCols <= 3 and ("lanes-grid cols-" .. tostring(math.max(1, #laneCols))) or "lanes-grid"
	return box(colCls, laneCols)
end

-- Trailing Addendum Overlays (Same Graph, Zero Context Split)
local function renderAddendumPanel()
	if shared.addendum == "unified" then return nil end

	if shared.addendum == "lineage" then
		local sel = findNode(shared.selectedNodeId)
		local rows = {}
		if sel then
			for _, sec in ipairs(sel.inspectorSections or {}) do
				if sec.kind == "artifact_slot" and sec.format == "lineage_chain" and type(sec.content) == "table" then
					for _, item in ipairs(sec.content) do
						local tone = item.status == "linked" and "green" or item.status == "breach" and "red" or item.status == "pending" and "amber" or "quiet"
						table.insert(rows, box("lineage-row", {
							text("card-title", item.stage),
							box("row", {
								text("stamp", item.value),
								tag(item.status == "null" and "NULL" or item.status, tone),
							}),
						}))
					end
				end
			end
		end
		if #rows == 0 then
			table.insert(rows, box("lineage-row", {
				text("card-title", "Intent SHA-256"),
				text("stamp", snap.lockStatus.locked and tostring(snap.lockStatus.intentHash) or "NULL"),
			}))
			table.insert(rows, box("lineage-row", {
				text("card-title", "Topology SHA-256"),
				text("stamp", snap.lockStatus.locked and tostring(snap.lockStatus.topologyHash) or "NULL"),
			}))
		end
		return box("sheet", {
			box("between", { text("section-head", "Intent-to-Evidence Cryptographic Lineage"), text("stamp", "Explicit NULL on unverified links") }),
			box("tight-stack", rows),
		})
	end

	if shared.addendum == "live_workspace" then
		local rows = {}
		for _, n in ipairs(snap.topology.nodes) do
			if n.stratum == "Z3_EXECUTION" or n.stratum == "Z2_LIFECYCLE" then
				if n.engineKind == "unit" or n.engineKind == "agent_execution" then
					local st = toneOf(n.state)
					table.insert(rows, {
						id = n.id,
						cells = {
							{ text = n.code or n.id, dot = st[2] },
							roleText(n, "title"),
							{ badge = { text = n.badgeText or st[1], tone = st[2] } },
							(n.bindings and n.bindings.gitBranch) or "—",
							{ button = { text = "Inspect", act = "node=" .. n.id } },
						},
					})
				end
			end
		end
		return box("sheet", {
			box("between", { text("section-head", "Live Workspace & Execution Units"), btn("Run Drift Check", "drift_check", "soft") }),
			u.table({
				{ id = "code", head = "Code", mono = true },
				{ id = "title", head = "Unit", grow = 2 },
				{ id = "state", head = "State" },
				{ id = "branch", head = "Branch", mono = true, priority = 1 },
				{ id = "act", head = "Action", align = "end" },
			}, rows, { empty = "No execution units mapped yet." }),
		})
	end

	if shared.addendum == "blast_radius" then
		local sel = findNode(shared.selectedNodeId)
		local upSet, downSet = computeRippleSets(shared.selectedNodeId)
		local upCount, downCount = 0, 0
		for _ in pairs(upSet) do upCount += 1 end
		for _ in pairs(downSet) do downCount += 1 end
		local fenceCount = 0
		for _, n in ipairs(snap.topology.nodes) do
			if n.fencePolicy == "read_only_fence" or n.fencePolicy == "forbidden" then fenceCount += 1 end
		end
		return box("sheet", {
			box("between", {
				text("section-head", "Blast-Radius & Fence Impact · " .. (sel and roleText(sel, "title") or "Select a node")),
				btn(shared.rippleOn and "Ripple Active" or "Enable Ripple", "ripple", "soft" .. (shared.rippleOn and " active-toggle" or "")),
			}),
			u.stats({
				{ label = "Upstream Dependencies", value = tostring(upCount), tone = "info" },
				{ label = "Downstream Ripple", value = tostring(downCount), tone = downCount > 0 and "warning" or "muted" },
				{ label = "Active Fences", value = tostring(fenceCount), tone = fenceCount > 0 and "warning" or "success" },
				{ label = "Hidden Halo Nodes", value = tostring(snap.topology.hiddenHaloCount or 0), tone = "muted" },
			}),
		})
	end

	if shared.addendum == "lifecycle" then
		local total, done, blocked = 0, 0, 0
		for _, n in ipairs(snap.topology.nodes) do
			if n.stratum == "Z2_LIFECYCLE" then
				total += 1
				if n.state == "live_adopted" or n.state == "locked_contract" then done += 1
				elseif n.state == "drift_blocked" or n.state == "management_blocker" then blocked += 1 end
			end
		end
		return box("sheet", {
			box("between", { text("section-head", "Lifecycle Gate Readiness"), tag(snap.regime, snap.lockStatus.locked and "indigo" or "blue") }),
			u.stats({
				{ label = "Lifecycle Nodes", value = tostring(total) },
				{ label = "Sealed / Complete", value = tostring(done), tone = "success" },
				{ label = "Blocked / Drift", value = tostring(blocked), tone = blocked > 0 and "error" or "muted" },
			}),
		})
	end
	return nil
end

-- Lifecycle Time-Scrubber (Append-Only Audit Revisions)
local function renderTimeScrubber()
	if not snap or not snap.revisions or #snap.revisions == 0 then return nil end
	local items = { text("eyebrow", "TIME-SCRUBBER") }
	for _, rev in ipairs(snap.revisions) do
		local isAct = (shared.scrubRev == rev.id)
		local cls = "rev-dot" .. (isAct and " active" or "") .. ((rev.driftCount or 0) > 0 and " drift-rev" or "")
		table.insert(items, btn(`{rev.id} · {rev.label}`, "scrub=" .. rev.id, cls))
	end
	table.insert(items, btn("Live", "scrub=live", "rev-dot" .. (shared.scrubRev == "live" and " active" or "")))
	return box("scrubber", items)
end

-- Render the 6 Universal Primitives inside `aidlc.workbench`
local function renderSection(node, sec)
	if sec.kind == "choice_card" then
		local promptText = (sec.rolePrompt and sec.rolePrompt[shared.role]) or sec.prompt
		local kids = {
			box("between", {
				text("eyebrow", sec.stageTag or "DECISION"),
				sec.resolved and tag("Confirmed", "green") or tag("Open", "amber"),
			}),
			text("card-title", sec.title),
			text("body", promptText),
		}
		local selSet = {}
		for _, sid in ipairs(sec.selectedIds or {}) do selSet[sid] = true end
		for _, opt in ipairs(sec.options or {}) do
			local picked = selSet[opt.id] == true
			local optKids = { text("card-title", (picked and "✓  " or "") .. opt.label) }
			if opt.consequence and shared.role ~= "business" then
				table.insert(optKids, text("sub", opt.consequence))
			end
			table.insert(kids, btn(opt.label, `answer={node.id}|{sec.id}|{opt.id}`, "opt-btn" .. (picked and " picked" or ""), optKids, sec.disabledReason or (pendingCmd ~= nil)))
		end
		if sec.allowOther then
			table.insert(kids, btn("Custom answer...", `other={node.id}|{sec.id}`, "link", nil, sec.disabledReason or (pendingCmd ~= nil)))
		end
		return box("prim-card", kids)
	end

	if sec.kind == "tuner_set" then
		local ctrls = {}
		for _, ctrl in ipairs(sec.controls or {}) do
			if ctrl.type == "stepper" then
				table.insert(ctrls, box("tuner", {
					text("sub", ctrl.label),
					btn("−", `tune={node.id}|{sec.id}|{ctrl.id}|-`, "step-btn", nil, sec.disabledReason or (pendingCmd ~= nil)),
					text("tuner-val", `{ctrl.value}{ctrl.unit}`),
					btn("+", `tune={node.id}|{sec.id}|{ctrl.id}|+`, "step-btn", nil, sec.disabledReason or (pendingCmd ~= nil)),
				}))
			elseif ctrl.type == "toggle" then
				table.insert(ctrls, btn(`{ctrl.label}: ` .. (ctrl.checked and "On" or "Off"), `toggle={node.id}|{sec.id}|{ctrl.id}`, "soft" .. (ctrl.checked and " active-toggle" or ""), nil, sec.disabledReason or (pendingCmd ~= nil)))
			end
		end
		return box("prim-card", {
			text("section-head", sec.title),
			box("tuners-box", ctrls),
		})
	end

	if sec.kind == "scenario_matrix" then
		local activeScId = shared.activeScenarioBySec[sec.id]
		local scList = sec.scenarios or {}
		local activeSc = scList[1]
		for _, sc in ipairs(scList) do
			if sc.id == activeScId then activeSc = sc break end
		end
		local tabs = {}
		local verifiedCount = 0
		for _, sc in ipairs(scList) do
			if sc.verified then verifiedCount += 1 end
			table.insert(tabs, btn(sc.label .. (sc.verified and " ✓" or ""), `scsel={sec.id}|{sc.id}`, "seg-btn" .. (activeSc == sc and " chosen" or "")))
		end
		local kids = {
			box("between", { text("section-head", sec.title), text("stamp", `{verifiedCount}/{#scList} verified`) }),
			box("seg-bar", tabs),
		}
		if activeSc then
			local sevTone = activeSc.severity == "dislocation" and "red" or activeSc.severity == "stale" and "amber" or activeSc.severity == "watch" and "amber" or "green"
			table.insert(kids, box("between", {
				text("card-title", `{activeSc.primaryReadout}  /  {activeSc.secondaryReadout}`),
				tag(activeSc.verified and "Verified" or activeSc.severity, sevTone),
			}))
			table.insert(kids, text("body", activeSc.callout))
			if not activeSc.verified then
				table.insert(kids, btn("Verify " .. activeSc.label, `scverify={node.id}|{sec.id}|{activeSc.id}`, "cta", nil, sec.disabledReason or (pendingCmd ~= nil)))
			end
		end
		return box("prim-card", kids)
	end

	if sec.kind == "artifact_slot" then
		if type(sec.visibleInRoles) == "table" and #sec.visibleInRoles > 0 then
			local allowed = false
			for _, r in ipairs(sec.visibleInRoles) do
				if r == shared.role then allowed = true break end
			end
			if not allowed then return nil end
		end
		local headRight = sec.path and btn("Open in Tern Docs", "opendoc=" .. sec.path, "link") or nil
		local bodyNode = nil
		if sec.format == "markdown" then
			bodyNode = u.md(tostring(sec.content or ""), { run = false })
		elseif sec.format == "diff" then
			bodyNode = u.diff(tostring(sec.content or ""), sec.path)
		elseif sec.format == "code" then
			bodyNode = u.code(tostring(sec.content or ""), sec.lang)
		elseif sec.format == "test_summary" and type(sec.content) == "table" then
			bodyNode = u.test_summary(sec.content.passed or 0, sec.content.failed or 0, sec.content.skipped or 0, sec.content.took)
		elseif sec.format == "diagnostic" and type(sec.content) == "table" then
			bodyNode = u.diagnostic(sec.content)
		elseif sec.format == "kv_pairs" and type(sec.content) == "table" then
			local pairNodes = {}
			for _, kv in ipairs(sec.content) do
				table.insert(pairNodes, box("pair", { text("sub", kv.key), text("pair-val", kv.value) }))
			end
			bodyNode = box("tight-stack", pairNodes)
		elseif sec.format == "lineage_chain" and type(sec.content) == "table" then
			local lNodes = {}
			for _, row in ipairs(sec.content) do
				local tone = row.status == "linked" and "green" or row.status == "breach" and "red" or row.status == "pending" and "amber" or "quiet"
				table.insert(lNodes, box("lineage-row", {
					text("sub", row.stage),
					box("row", { text("stamp", row.value), tag(row.status == "null" and "NULL" or row.status, tone) }),
				}))
			end
			bodyNode = box("tight-stack", lNodes)
		end
		local headKids = { text("section-head", sec.title) }
		if sec.path then push(headKids, btn("Open in Tern Docs", "opendoc=" .. sec.path, "link")) end
		return box("prim-card", {
			box("between", headKids),
			bodyNode or text("sub", "Empty artifact"),
		})
	end

	if sec.kind == "gate_lock" then
		local stateTone = sec.gateState == "locked" and "green" or sec.gateState == "ready" and "blue" or "amber"
		local kids = {
			box("between", { text("section-head", sec.title), tag(sec.gateState, stateTone) }),
		}
		for _, chk in ipairs(sec.checklist or {}) do
			table.insert(kids, box("pair", {
				text("sub", (chk.met and "✓ " or "○ ") .. chk.label),
				text("pair-val", chk.detail),
			}))
		end
		if shared.role ~= "business" then
			table.insert(kids, box("pair", { text("sub", "Intent SHA-256"), text("pair-val", sec.previewIntentHash) }))
			table.insert(kids, box("pair", { text("sub", "Topology SHA-256"), text("pair-val", sec.previewTopologyHash) }))
		end
		if sec.gateState == "ready" then
			if shared.confirmGateId == sec.id then
				table.insert(kids, text("body", sec.confirmWarning))
				table.insert(kids, box("row wrap", {
					btn("Confirm " .. sec.primaryLabel, `ratify={sec.id}|{sec.previewIntentHash}|{sec.previewTopologyHash}`, "cta", nil, sec.disabledReason or (pendingCmd ~= nil)),
					btn("Cancel", "cancel_confirm", "soft"),
				}))
			else
				table.insert(kids, btn(sec.primaryLabel, "arm_gate=" .. sec.id, "cta", nil, sec.disabledReason or (pendingCmd ~= nil)))
			end
		elseif sec.gateState == "locked" then
			table.insert(kids, tag("Sealed & Active", "green"))
		end
		return box("prim-card", kids)
	end

	if sec.kind == "custom_actions" then
		local actBtns = {}
		for _, a in ipairs(sec.actions or {}) do
			local cls = a.variant == "primary" and "cta" or a.variant == "danger" and "danger" or a.variant == "link" and "link" or "soft"
			table.insert(actBtns, btn(a.label, `custom={node.id}|{a.actionId}`, cls, nil, a.disabledReason or (pendingCmd ~= nil)))
		end
		local caKids = {}
		if sec.title then push(caKids, text("section-head", sec.title)) end
		push(caKids, box("row wrap", actBtns))
		return box("prim-card", caKids)
	end

	return nil
end

-- Atlas View (Left Primary Pane)
local function renderAtlas()
	local zoomBtns = {}
	for _, z in ipairs(ZOOMS) do
		table.insert(zoomBtns, btn(z.short, "zoom=" .. z.id, "tab" .. (shared.zoom == z.id and " active" or "")))
	end

	local addendumBtns = {}
	for _, a in ipairs(ADDENDUMS) do
		table.insert(addendumBtns, btn(a.label, "addendum=" .. a.id, "pill-btn" .. (shared.addendum == a.id and " active" or "")))
	end

	local sel = findNode(shared.selectedNodeId)
	local toolbarRight = {
		btn("⚡ Ripple", "ripple", "soft" .. (shared.rippleOn and " active-toggle" or "")),
	}
	if shared.zoom == "Z1_SYSTEM" then
		table.insert(toolbarRight, btn("🛡 Fence Mode", "fencemode", "soft" .. (shared.fenceMode and " amber-toggle" or ""), nil, snap.capabilities.writeMode == "read_only_observer" and "Disabled in Read-Only Observer Mode" or false))
	end
	table.insert(toolbarRight, btn("Whiteboard", "wb_sync", "soft"))
	table.insert(toolbarRight, btn("Workbench", "open_wb", "cta"))

	local nextZoom = sel and hasZoomChild(sel.stratum) or nil
	local haloCount = snap.topology.hiddenHaloCount or 0
	local haloBar = haloCount > 0 and box("between", {
		text("sub", `{haloCount} untouched baseline subsystems hidden outside 1-hop blast radius`),
		btn("Toggle Halo", "halo", "link"),
	}) or nil

	local sheetClass = "sheet" .. (#snap.activeDrifts > 0 and " drift-hero" or (snap.lockStatus.locked and " locked-hero" or ""))
	local addRow = { box("addendum-bar", addendumBtns) }
	if nextZoom then push(addRow, btn("Zoom In (" .. string.sub(nextZoom, 1, 2) .. ")", "zoom=" .. nextZoom, "link")) end
	local atlasBody = {
		box("between nav-strip", {
			box("zoom-bar", zoomBtns),
			box("row wrap", toolbarRight),
		}),
		box("between", addRow),
		renderTopologyGrid(),
	}
	push(atlasBody, haloBar)

	local children = {}
	push(children, renderDriftBanners())
	push(children, renderScrubberBanner())
	push(children, box(sheetClass, atlasBody))
	push(children, renderAddendumPanel())
	push(children, renderTimeScrubber())

	local footLeft = {}
	for _, fm in ipairs(snap.footerMetrics or {}) do
		table.insert(footLeft, text("stamp", `{fm.label}: {fm.value}`))
	end
	table.insert(children, box("between", {
		box("foot-metrics", footLeft),
		box("row", {
			btn("Drift Check", "drift_check", "link"),
			btn("Inspect WB Selection", "wb_pull", "link"),
		}),
	}))
	return children
end

local function atlasOpen(): boolean
	for _, entry in pairs(mounted) do
		if not entry.state.isWorkbench then return true end
	end
	return false
end

-- Workbench View (Right Split Context Inspector)
local function renderWorkbench()
	local node = findNode(shared.selectedNodeId)
	local children = {}
	if not atlasOpen() then
		push(children, renderDriftBanners())
		push(children, renderScrubberBanner())
	end

	if not node then
		table.insert(children, box("sheet", {
			text("headline", "Select a node in the Topology Atlas"),
			text("body", "Click any capability, system pipe, lifecycle gate, or live execution unit to inspect and act."),
			btn("Open Topology Atlas", "open_atlas", "cta"),
		}))
		return children
	end

	local st = toneOf(node.state)
	local prims = {}
	for _, sec in ipairs(node.inspectorSections or {}) do
		local rendered = renderSection(node, sec)
		if rendered then table.insert(prims, rendered) end
	end
	if #prims == 0 then
		table.insert(prims, text("body", "No pending actions on this node in the active Role Lens."))
	end

	local deepLinks = {
		btn("Sync Whiteboard", "wb_sync", "soft"),
		btn("Copy Brief", "copy_brief", "soft"),
	}
	if node.bindings and node.bindings.artifactPath then
		table.insert(deepLinks, btn("Open Doc", "opendoc=" .. node.bindings.artifactPath, "soft"))
	end
	if node.bindings and node.bindings.worktreePath and shared.role ~= "business" then
		table.insert(deepLinks, btn("Open Git", "opengit=" .. node.bindings.worktreePath, "soft"))
		table.insert(deepLinks, btn("Launch Agent", "launch_agent=" .. node.id, "cta", nil, snap.capabilities.writeMode == "read_only_observer" and "Disabled in Read-Only Observer Mode" or false))
	end

	local heroCls = "sheet" .. (node.state == "drift_blocked" and " drift-hero" or (node.state == "locked_contract" and " locked-hero" or ""))
	table.insert(children, box(heroCls, {
		box("between", {
			text("eyebrow", `{string.sub(node.stratum, 1, 2)} · {node.code or node.engineKind}`),
			tag(node.badgeText or st[1], st[2], st[4]),
		}),
		text("headline", roleText(node, "title")),
		text("body", roleText(node, "subtitle")),
		box("stack", prims),
		box("row wrap controls-foot", deepLinks),
	}))

	-- Context Queue below the active sheet
	if snap.queue and #snap.queue > 0 then
		local qRows = { box("between", { text("section-head", "Active Queue"), text("stamp", `{#snap.queue} tracked`) }) }
		for _, qi in ipairs(snap.queue) do
			local qTitle = (qi.roleCopy and qi.roleCopy[shared.role] and qi.roleCopy[shared.role].title) or qi.id
			table.insert(qRows, btn(qTitle, "qsel=" .. qi.nodeId .. "|" .. qi.stratum, "queue-item" .. (qi.nodeId == shared.selectedNodeId and " selected" or ""), {
				box("between", { text("card-title", qTitle), tag(qi.statusLabel, qi.statusTone) }),
				text("stamp", qi.progressText),
			}))
		end
		table.insert(children, box("sheet", qRows))
	end

	return children
end

local function view(state, cx)
	mounted[cx.pane].cx = cx
	ensureDriver(cx.cwd)

	local children = { renderHeader(state.isWorkbench) }
	if not snap then
		table.insert(children, box("sheet", {
			text("headline", problem and "AI-DLC Adapter Offline" or "Connecting to AI-DLC Adapter"),
			text("body", problem and `{problem}. Retrying automatically.` or "Loading workspace topology and capabilities."),
		}))
	else
		local bodyItems = state.isWorkbench and renderWorkbench() or renderAtlas()
		for _, item in ipairs(bodyItems) do
			if item then table.insert(children, item) end
		end
	end

	local layoutMode = cx.cols >= 116 and "wide" or cx.cols < 66 and "small" or "split"
	return { main = u.col({ box("aidlc " .. layoutMode, children) }) }
end

local function event(state, ev, cx)
	if ev.ev ~= "action" then return end
	local act, val = ev.act, ev.value

	if act == "role" and type(val) == "string" then
		shared.role = val
		renderAll()
		return
	elseif act == "zoom" and type(val) == "string" then
		shared.zoom = val
		shared.fenceMode = false
		local inZoom = nodesInStratum(val)
		if #inZoom > 0 then
			local keep = false
			for _, n in ipairs(inZoom) do if n.id == shared.selectedNodeId then keep = true break end end
			if not keep then shared.selectedNodeId = inZoom[1].id end
		end
		renderAll()
		return
	elseif act == "addendum" and type(val) == "string" then
		shared.addendum = val
		renderAll()
		return
	elseif act == "ripple" then
		shared.rippleOn = not shared.rippleOn
		renderAll()
		cx:open(scheme .. "whiteboard/focus/" .. tostring(shared.selectedNodeId or ""))
		return
	elseif act == "fencemode" then
		shared.fenceMode = not shared.fenceMode
		renderAll()
		return
	elseif act == "cancel_confirm" then
		shared.confirmGateId, shared.confirmActionId = nil, nil
		renderAll()
		return
	elseif act == "open_wb" then
		cx:open(scheme .. "open/workbench")
		return
	elseif act == "open_atlas" then
		cx:open(scheme .. "open/atlas")
		return
	elseif act == "wb_sync" then
		publishKv()
		cx:open(scheme .. "whiteboard/sync")
		return
	elseif act == "wb_pull" then
		cx:open(scheme .. "whiteboard/pull")
		return
	elseif act == "drift_check" then
		publishKv()
		cx:open(scheme .. "drift/check")
		return
	elseif act == "opendoc" and type(val) == "string" then
		cx:open(scheme .. "doc/open?path=" .. val)
		return
	elseif act == "opengit" and type(val) == "string" then
		cx:open(scheme .. "git/open?path=" .. val)
		return
	elseif act == "launch_agent" and type(val) == "string" then
		publishKv()
		cx:open(scheme .. "agent/launch/" .. val)
		return
	elseif act == "win_select" and type(val) == "string" then
		local n = findNode(val)
		if n then
			shared.selectedNodeId = n.id
			shared.zoom = n.stratum
			renderAll()
		end
		return
	elseif act == "win_drift" then
		local pkt = tern.kv.get("aidlc_win_drift")
		if pkt and activeDriver then
			dispatchCommand(cx, {
				cmd = "ingest_telemetry",
				source = "git",
				payload = pkt,
			}, function()
				shared.zoom = "Z3_EXECUTION"
				if pkt.unitId then shared.selectedNodeId = "exec_" .. tostring(pkt.unitId) end
			end)
		end
		return
	elseif act == "win_agent" then
		local pkt = tern.kv.get("aidlc_win_agent")
		if pkt and activeDriver then
			dispatchCommand(cx, { cmd = "ingest_telemetry", source = "agent", payload = pkt })
		end
		return
	elseif act == "win_other" then
		local pkt = tern.kv.get("aidlc_win_other")
		if pkt and snap then
			dispatchCommand(cx, {
				cmd = "answer_choice",
				expectedRevision = snap.revision,
				nodeId = pkt.nodeId,
				sectionId = pkt.sectionId,
				selectedIds = {},
				customText = pkt.text,
				actorRole = shared.role,
			})
		end
		return
	end

	if not snap then return end

	if act == "space" and type(val) == "string" then
		shared.selectedNodeId = nil
		shared.scrubRev = "live"
		dispatchCommand(cx, { cmd = "select_space", spaceId = val })
	elseif act == "node" and type(val) == "string" then
		local n = findNode(val)
		if n then
			if shared.selectedNodeId == n.id and hasZoomChild(n.stratum) then
				-- Second click on selected node zooms in smoothly
				local nextZ = hasZoomChild(n.stratum)
				if nextZ then
					shared.zoom = nextZ
					local nextNodes = nodesInStratum(nextZ)
					if #nextNodes > 0 then shared.selectedNodeId = nextNodes[1].id end
				end
			else
				shared.selectedNodeId = n.id
				shared.zoom = n.stratum
				if n.stratum == "Z0_CAPABILITY" and n.id ~= snap.activeIntentId then
					dispatchCommand(cx, { cmd = "select_space", spaceId = snap.activeSpaceId, intentId = n.id })
				end
			end
			shared.confirmGateId = nil
			renderAll()
			cx:open(scheme .. "whiteboard/focus/" .. tostring(shared.selectedNodeId or ""))
		end
	elseif act == "qsel" and type(val) == "string" then
		local nid, st = string.match(val, "^([^|]+)|(.+)$")
		if nid then
			shared.selectedNodeId = nid
			if st then shared.zoom = st end
			renderAll()
			cx:open(scheme .. "whiteboard/focus/" .. nid)
		end
	elseif act == "focus_drift" and type(val) == "string" then
		for _, d in ipairs(snap.activeDrifts or {}) do
			if d.id == val then
				shared.zoom = "Z3_EXECUTION"
				shared.selectedNodeId = findNode("exec_" .. d.unitNodeId) and ("exec_" .. d.unitNodeId) or d.unitNodeId
				renderAll()
				cx:open(scheme .. "open/workbench")
				return
			end
		end
	elseif act == "scrub" and type(val) == "string" then
		shared.scrubRev = val
		dispatchCommand(cx, { cmd = "scrub_revision", revisionId = val })
	elseif act == "halo" then
		dispatchCommand(cx, { cmd = "edit_topology", expectedRevision = snap.revision, op = "expand_halo", targetId = "halo", payload = {} })
	elseif act == "fence" and type(val) == "string" then
		dispatchCommand(cx, { cmd = "edit_topology", expectedRevision = snap.revision, op = "set_fence", targetId = val, payload = {} })
	elseif act == "reorder_unit" and type(ev.item) == "string" then
		local uid = string.gsub(ev.item, "^card_", "")
		dispatchCommand(cx, { cmd = "edit_topology", expectedRevision = snap.revision, op = "move_unit_wave", targetId = uid, payload = { index = ev.value } })
	elseif act == "answer" and type(val) == "string" then
		local nid, sid, oid = string.match(val, "^([^|]+)|([^|]+)|(.+)$")
		if nid and sid and oid then
			dispatchCommand(cx, {
				cmd = "answer_choice",
				expectedRevision = snap.revision,
				nodeId = nid,
				sectionId = sid,
				selectedIds = { oid },
				actorRole = shared.role,
			})
		end
	elseif act == "other" and type(val) == "string" then
		local nid, sid = string.match(val, "^([^|]+)|(.+)$")
		if nid and sid then
			tern.kv.set("aidlc_pending_other", { nodeId = nid, sectionId = sid })
			cx:open(scheme .. "prompt/other")
		end
	elseif act == "tune" and type(val) == "string" then
		local nid, sid, cid, dir = string.match(val, "^([^|]+)|([^|]+)|([^|]+)|([+-])$")
		local node = findNode(nid)
		if node and sid and cid and dir then
			for _, sec in ipairs(node.inspectorSections or {}) do
				if sec.id == sid and sec.kind == "tuner_set" then
					for _, c in ipairs(sec.controls or {}) do
						if c.id == cid and c.type == "stepper" then
							local delta = (dir == "+" and 1 or -1) * (c.step or 1)
							local nextVal = math.clamp((c.value or 0) + delta, c.min or 0, c.max or 100)
							nextVal = math.floor(nextVal * 100 + 0.5) / 100
							dispatchCommand(cx, {
								cmd = "update_tuners",
								expectedRevision = snap.revision,
								nodeId = nid,
								sectionId = sid,
								values = { [cid] = nextVal },
							})
							return
						end
					end
				end
			end
		end
	elseif act == "toggle" and type(val) == "string" then
		local nid, sid, cid = string.match(val, "^([^|]+)|([^|]+)|(.+)$")
		local node = findNode(nid)
		if node and sid and cid then
			for _, sec in ipairs(node.inspectorSections or {}) do
				if sec.id == sid and sec.kind == "tuner_set" then
					for _, c in ipairs(sec.controls or {}) do
						if c.id == cid and c.type == "toggle" then
							dispatchCommand(cx, {
								cmd = "update_tuners",
								expectedRevision = snap.revision,
								nodeId = nid,
								sectionId = sid,
								values = { [cid] = not c.checked },
							})
							return
						end
					end
				end
			end
		end
	elseif act == "scsel" and type(val) == "string" then
		local sid, scid = string.match(val, "^([^|]+)|(.+)$")
		if sid and scid then
			shared.activeScenarioBySec[sid] = scid
			renderAll()
		end
	elseif act == "scverify" and type(val) == "string" then
		local nid, sid, scid = string.match(val, "^([^|]+)|([^|]+)|(.+)$")
		if nid and sid and scid then
			dispatchCommand(cx, {
				cmd = "verify_scenario",
				expectedRevision = snap.revision,
				nodeId = nid,
				sectionId = sid,
				scenarioId = scid,
			})
		end
	elseif act == "arm_gate" and type(val) == "string" then
		shared.confirmGateId = val
		renderAll()
	elseif act == "ratify" and type(val) == "string" then
		local gid, iHash, tHash = string.match(val, "^([^|]+)|([^|]+)|(.+)$")
		shared.confirmGateId = nil
		if gid then
			dispatchCommand(cx, {
				cmd = "ratify_gate",
				expectedRevision = snap.revision,
				gateId = gid,
				expectedIntentHash = iHash or "",
				expectedTopologyHash = tHash or "",
				actorRole = shared.role,
			}, function()
				cx:toast("success", "Gate ratified", gid)
				cx:open(scheme .. "whiteboard/sync")
			end)
		end
	elseif act == "resolve" and type(val) == "string" then
		local did, res = string.match(val, "^([^:]+):(.+)$")
		if did and res then
			dispatchCommand(cx, {
				cmd = "resolve_drift",
				expectedRevision = snap.revision,
				driftId = did,
				resolution = res,
			}, function(out)
				if out and out.resolution == "revert_and_resume" and out.offendingPath then
					tern.kv.set("aidlc_revert_req", { path = out.offendingPath, agentPane = out.agentPane })
					cx:open(scheme .. "drift/revert")
				end
				cx:toast("success", "Drift resolved", res)
			end)
		end
	elseif act == "custom" and type(val) == "string" then
		local nid, aid = string.match(val, "^([^|]+)|(.+)$")
		if nid and aid then
			dispatchCommand(cx, {
				cmd = "invoke_custom",
				expectedRevision = snap.revision,
				nodeId = nid,
				actionId = aid,
				params = {},
			}, function(out)
				if out and out.triggerWindowDriftCheck then
					cx:open(scheme .. "drift/check")
				end
			end)
		end
	elseif act == "copy_brief" then
		local sel = findNode(shared.selectedNodeId)
		local brief = `[{snap.capabilities.engineDisplayName}] {sel and roleText(sel, "title") or "Workspace"}\nRegime: {snap.regime} · Intent SHA: {tostring(snap.lockStatus.intentHash or "UNLOCKED")} · Topology SHA: {tostring(snap.lockStatus.topologyHash or "UNLOCKED")}`
		cx:copy(brief)
		cx:toast("success", "Audit brief copied")
	end
end

local function defineBlock(id: string, isWorkbench: boolean)
	tern.block.define(id, {
		font = "sans",
		mode = "screen",
		title = function()
			local eng = (snap and snap.capabilities.engineDisplayName) or "AI-DLC"
			return isWorkbench and (`{eng} · Workbench`) or (`{eng} · Atlas`)
		end,
		init = function(cx, args)
			local st = { isWorkbench = isWorkbench }
			mounted[cx.pane] = { state = st, cx = cx }
			if args and args[1] and args[1] ~= "" then
				shared.selectedNodeId = args[1]
			end
			ensureDriver(cx.cwd)
			return st
		end,
		view = view,
		event = event,
	})
end

defineBlock("atlas", false)
defineBlock("workbench", true)
