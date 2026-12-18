--!nonstrict
-- Lean Window Orchestrator for AI-DLC 1.0.55 Run Control.
-- Owns:
--   1. Pane-safe HUMAN_TURN message delivery (`cx.agents:ask` or `cx:run`)
--   2. Native pickers & prompts (Start Run, Stand-Alone/Utility Commands, Bind Pane, Intent, Redirect, Config)
--   3. Real `runtime-graph.json` + Unit DAG Whiteboard drawing (`cx.whiteboard`)
--   4. Event-driven refresh on `agent_finished` / `command_finished`
--   5. Carly status export & context

local Reader = require("./lib/aidlc_reader")

local scheme = "tern-aidlc-ui://"

local STATE_COLORS = {
	completed = { color = "#097651", fill = "#e4f6f0", tag = "[x]" },
	active = { color = "#165ad9", fill = "#e7f1ff", tag = "[-]" },
	awaiting_approval = { color = "#b43047", fill = "#fdecef", tag = "[?]" },
	revising = { color = "#975208", fill = "#fff2da", tag = "[R]" },
	pending = { color = "#5b708b", fill = "#f3f6fa", tag = "[ ]" },
	skipped = { color = "#7c8ea6", fill = "#f6f8fb", tag = "[S]", dash = "dashed" },
}

local function summary()
	local s = tern.kv.get("aidlc_summary")
	return type(s) == "table" and s or nil
end

local function findBlockPane(cx, blockName: string): number?
	local kind = "tern-aidlc-ui." .. blockName
	local focused = cx.session:focused()
	local tab = focused and cx.session:tab_of(focused) or nil
	for _, p in ipairs(cx.session:panes()) do
		if tab and p.tab == tab and p.block == kind then return p.pane end
	end
	for _, p in ipairs(cx.session:panes()) do
		if p.block == kind then return p.pane end
	end
	return nil
end

local function findRunPane(cx): number?
	return findBlockPane(cx, "run")
end

local function openRunBlock(cx, intentId: string?)
	local existing = findRunPane(cx)
	if existing then
		if intentId then
			cx.session:event(existing, { ev = "action", act = "win_select_intent", value = intentId })
		else
			cx.session:event(existing, { ev = "action", act = "win_refresh" })
		end
		cx.layout:focus(existing)
		return existing
	end
	return cx:new_block("tern-aidlc-ui.run", intentId and { intentId } or {}, "beside", { ratio = 0.48 })
end

local function openTeamBlock(cx)
	local existing = findBlockPane(cx, "team")
	if existing then
		cx.session:event(existing, { ev = "action", act = "win_refresh" })
		cx.layout:focus(existing)
		return existing
	end
	return cx:new_block("tern-aidlc-ui.team", {}, "beside", { ratio = 0.48 })
end

local function notifyRefresh(cx)
	for _, p in ipairs(cx.session:panes()) do
		if p.block == "tern-aidlc-ui.run" or p.block == "tern-aidlc-ui.team" then
			pcall(function() cx.session:event(p.pane, { ev = "action", act = "win_refresh" }) end)
		end
	end
end

-- Resolve target pane for HUMAN_TURN delivery:
-- 1. Explicitly bound pane if alive
-- 2. Running agent pane in same workspace (or any open agent pane)
-- 3. Terminal pane in same workspace
local function resolveTargetPane(cx, workspace: string?): (number?, string?)
	local bound = tern.kv.get("aidlc_bound_pane")
	if type(bound) == "table" and type(bound.pane) == "number" then
		local info = cx.session:pane(bound.pane)
		if info then
			return bound.pane, info.kind == "agent" and "agent" or "terminal"
		end
	end

	local agentsOk, agents = pcall(function() return cx.agents:list() end)
	if agentsOk and type(agents) == "table" then
		if workspace and workspace ~= "" then
			for _, a in ipairs(agents) do
				if a.state ~= "exited" and a.cwd and string.sub(a.cwd, 1, #workspace) == workspace then
					return a.pane, "agent"
				end
			end
		end
		for _, a in ipairs(agents) do
			if a.state ~= "exited" then
				return a.pane, "agent"
			end
		end
	end

	for _, p in ipairs(cx.session:panes()) do
		if p.kind == "terminal" and workspace and workspace ~= "" and p.cwd and string.sub(p.cwd, 1, #workspace) == workspace then
			return p.pane, "terminal"
		end
	end
	for _, p in ipairs(cx.session:panes()) do
		if p.kind == "terminal" then
			return p.pane, "terminal"
		end
	end
	return nil, nil
end

local function dispatchToPane(cx, textToSend: string, label: string?, workspace: string?)
	local paneId, kind = resolveTargetPane(cx, workspace)
	if paneId and kind == "agent" then
		local ok, err = pcall(function() cx.agents:ask(paneId, textToSend) end)
		if ok then
			cx:toast("success", "Sent to agent pane #" .. tostring(paneId), label or textToSend)
			return
		end
		cx:toast("info", "Agent ask fallback: " .. tostring(err))
	elseif paneId and kind == "terminal" then
		local ok = pcall(function() cx:run(paneId, textToSend .. "\r") end)
		if ok then
			cx:toast("success", "Sent to pane #" .. tostring(paneId), label or textToSend)
			return
		end
	end

	-- Fallback: copy to clipboard so nothing is ever lost
	cx:copy(textToSend)
	cx:toast("info", "No bound agent pane · copied to clipboard", textToSend)
end

local function bindPanePicker(cx)
	local items = {}
	local bound = tern.kv.get("aidlc_bound_pane")
	local boundId = type(bound) == "table" and bound.pane or nil

	local aok, agents = pcall(function() return cx.agents:list() end)
	if aok and type(agents) == "table" then
		for _, a in ipairs(agents) do
			table.insert(items, {
				label = "Agent #" .. tostring(a.pane) .. (a.command and (" · " .. a.command) or ""),
				detail = (a.cwd or "") .. " [" .. tostring(a.state) .. "]",
				group = "Agent panes",
				current = (boundId == a.pane),
				pane = a.pane,
				kind = "agent",
			})
		end
	end
	for _, p in ipairs(cx.session:panes()) do
		if p.kind == "terminal" then
			table.insert(items, {
				label = "Terminal #" .. tostring(p.pane) .. (p.title and p.title ~= "" and (" · " .. p.title) or ""),
				detail = p.cwd or "",
				group = "Terminal panes",
				current = (boundId == p.pane),
				pane = p.pane,
				kind = "terminal",
			})
		end
	end
	table.insert(items, { label = "Auto-detect pane", detail = "Clear explicit binding", group = "Options", clear = true })

	cx:pick({ placeholder = "Bind target pane for AI-DLC replies", action = "Bind", items = items }):next(function(choice, _, pcx)
		if not choice or not pcx then return end
		if choice.clear then
			tern.kv.set("aidlc_bound_pane", nil)
			pcx:toast("info", "Pane binding cleared", "Auto-detect active")
		else
			tern.kv.set("aidlc_bound_pane", { pane = choice.pane, kind = choice.kind })
			pcx:toast("success", "Bound pane #" .. tostring(choice.pane), choice.label)
		end
		notifyRefresh(pcx)
	end)
end

local function startScopePrompt(cx, scopeId: string)
	local s = summary()
	local prefix = (s and s.commandPrefix) or "/aidlcx"
	local ws = s and s.workspace or nil
	local hint = scopeId == "compose"
		and "Describe the task for compose..."
		or ("Describe the request for " .. scopeId .. "...")
	cx:prompt({ placeholder = hint, action = "Send to pane" }):next(function(val, _, pcx)
		if not pcx or not val or val == "" then return end
		local cmd = scopeId == "compose"
			and (prefix .. ' compose "' .. val .. '"')
			or (prefix .. ' --scope ' .. scopeId .. ' "' .. val .. '"')
		dispatchToPane(pcx, cmd, "Start " .. scopeId, ws)
	end)
end

local function startRunPicker(cx)
	local items = {}
	for _, sc in ipairs(Reader.SCOPES) do
		table.insert(items, {
			label = sc.id,
			detail = sc.useFor .. " · " .. sc.chain,
			group = "Six scopes",
			scope = sc.id,
		})
	end
	table.insert(items, {
		label = "compose",
		detail = "Custom plan built from task complexity and stage grid",
		group = "Custom planner",
		scope = "compose",
	})
	cx:pick({ placeholder = "Choose AI-DLC scope", action = "Select", items = items }):next(function(choice, _, pcx)
		if not choice or not pcx then return end
		startScopePrompt(pcx, choice.scope)
	end)
end

local function commandsPicker(cx)
	local s = summary()
	local prefix = (s and s.commandPrefix) or "/aidlcx"
	local cli = (s and s.cliBin) or "aidlcx"
	local ws = s and s.workspace or nil

	local items = {
		{ label = prefix .. " --status", detail = "Show current stage, phase, and validity", group = "Run control", cmd = prefix .. " --status" },
		{ label = prefix .. " --resume", detail = "Resume a parked workflow", group = "Run control", cmd = prefix .. " --resume" },
		{ label = cli .. " --doctor", detail = "Check workspace and workflow health", group = "Run control", cmd = cli .. " --doctor" },
		{ label = cli .. " team share", detail = "Share intent on intent/<id> Draft PR", group = "Team sync", cmd = cli .. " team share" },
		{ label = cli .. " team sync", detail = "Push/pull updates on shared intent", group = "Team sync", cmd = cli .. " team sync" },
		{ label = cli .. " team list", detail = "List shared intents in workspace", group = "Team sync", cmd = cli .. " team list" },
		{ label = cli .. " engine orchestrate team-board", detail = "Read-only view of team Construction leases", group = "Team sync", cmd = cli .. " engine orchestrate team-board" },
	}
	for _, c in ipairs(Reader.STANDALONE_COMMANDS) do
		table.insert(items, { label = prefix .. c.suffix, detail = c.detail, group = c.group, cmd = prefix .. c.suffix })
	end
	for _, c in ipairs(Reader.UTILITY_COMMANDS) do
		table.insert(items, { label = prefix .. c.suffix, detail = c.detail, group = c.group, cmd = prefix .. c.suffix })
	end

	cx:pick({ placeholder = "Run AI-DLC stand-alone or utility command", action = "Send", items = items }):next(function(choice, _, pcx)
		if not choice or not pcx then return end
		dispatchToPane(pcx, choice.cmd, choice.label, ws)
	end)
end

local function intentPicker(cx)
	local s = summary()
	if not s or not s.intents or #s.intents == 0 then
		cx:toast("info", "No intents found in this workspace")
		return
	end
	local items = {}
	for _, it in ipairs(s.intents) do
		table.insert(items, {
			label = it.id,
			detail = (it.scope and (it.scope .. " · ") or "") .. tostring(it.title or ""),
			current = (it.id == s.activeIntentId),
			id = it.id,
		})
	end
	cx:pick({ placeholder = "Switch viewed AI-DLC intent", action = "Open", items = items }):next(function(choice, _, pcx)
		if not choice or not pcx then return end
		openRunBlock(pcx, choice.id)
	end)
end

local function configurePicker(cx)
	local s = summary()
	local curRoot = (s and s.rootDir) or "aidlcx"
	local curPrefix = (s and s.commandPrefix) or "/aidlcx"
	local curCli = (s and s.cliBin) or "aidlcx"
	cx:pick({
		placeholder = "Configure AI-DLC workspace settings",
		action = "Edit",
		items = {
			{ label = "Record root directory", detail = "Current: " .. curRoot, field = "rootDir", value = curRoot },
			{ label = "Slash command prefix", detail = "Current: " .. curPrefix, field = "commandPrefix", value = curPrefix },
			{ label = "CLI binary name", detail = "Current: " .. curCli, field = "cliBin", value = curCli },
			{ label = "Reset overrides to auto-detect", detail = "Clears saved KV overrides", reset = true },
		},
	}):next(function(choice, _, pcx)
		if not choice or not pcx then return end
		if choice.reset then
			tern.kv.set("aidlc_config", nil)
			pcx:toast("info", "AI-DLC config reset to auto-detect")
			notifyRefresh(pcx)
			return
		end
		pcx:prompt({ placeholder = choice.label, value = choice.value, action = "Save" }):next(function(val, _, qcx)
			if not qcx or not val or val == "" then return end
			local cfg = tern.kv.get("aidlc_config")
			if type(cfg) ~= "table" then cfg = {} end
			cfg[choice.field] = val
			tern.kv.set("aidlc_config", cfg)
			qcx:toast("success", "Saved " .. choice.field, val)
			notifyRefresh(qcx)
		end)
	end)
end

local function drawWhiteboard(cx)
	local s = summary()
	if not s or not s.ok then
		cx:toast("info", "Open AI-DLC Run Control first")
		return
	end
	local edits = {
		{ op = "look", look = "clean" },
		{ op = "paper", paper = "dots" },
	}
	local function add(sh)
		sh.op = "add"
		table.insert(edits, sh)
	end

	add({
		type = "text", x = 36, y = 20, font_size = 20, bold = true, color = "#5b82b8",
		text = "AI-DLC Run Map · " .. tostring(s.activeIntentId or "workspace") .. (s.scope ~= "" and (" (" .. s.scope .. ")") or ""),
	})

	local colX = 36
	local maxH = 260
	local placed = {}
	local prevRef: string? = nil

	for _, ph in ipairs(s.phases or {}) do
		local colStages = {}
		for _, st in ipairs(s.stages or {}) do
			if st.phase == ph.id and st.plan == "EXECUTE" then
				table.insert(colStages, st)
			end
		end
		if #colStages > 0 then
			add({ type = "text", x = colX, y = 66, font_size = 13, bold = true, color = "#566880", text = ph.label .. " · " .. ph.status })
			for i, st in ipairs(colStages) do
				local sc = STATE_COLORS[st.state] or STATE_COLORS.pending
				local y = 96 + (i - 1) * 108
				local ref = "st_" .. st.slug
				add({
					type = "rect", ref = ref, x = colX, y = y, w = 228, h = 84,
					text = sc.tag .. " " .. st.number .. " " .. st.title .. "\n" .. st.slug,
					font_size = 13, bold = (st.state == "awaiting_approval" or st.state == "active"),
					color = sc.color, fill = sc.fill, dash = sc.dash,
					width = (st.state == "awaiting_approval" or st.state == "active") and 3 or 1.5,
				})
				placed[st.slug] = ref
				maxH = math.max(maxH, y + 110)
				if prevRef then
					add({ type = "arrow", from_shape = prevRef, to_shape = ref, color = sc.color, width = 1.5, route = "straight" })
				end
				prevRef = ref
			end
			colX += 276
		end
	end

	-- Optional Section 2: Real Unit Dependency DAG (only when `unit-of-work*.md` exist)
	if s.units and #s.units > 0 then
		local uTop = maxH + 30
		add({ type = "text", x = 36, y = uTop, font_size = 18, bold = true, color = "#5b82b8", text = "Units & Dependencies" })
		for i, unit in ipairs(s.units) do
			local ux = 36 + ((i - 1) % 4) * 268
			local uy = uTop + 36 + math.floor((i - 1) / 4) * 108
			add({
				type = "rect", ref = "u_" .. unit.id, x = ux, y = uy, w = 236, h = 80,
				text = unit.id .. " · " .. unit.title .. (unit.owner and ("\nLease: " .. unit.owner) or ""),
				font_size = 13, color = "#165ad9", fill = "#edf4ff", width = 1.5,
			})
			maxH = math.max(maxH, uy + 110)
		end
		for _, unit in ipairs(s.units) do
			for _, dep in ipairs(unit.dependsOn or {}) do
				add({ type = "arrow", from_shape = "u_" .. dep, to_shape = "u_" .. unit.id, color = "#165ad9", width = 1.5, route = "straight" })
			end
		end
	end

	table.insert(edits, { op = "show", x = -20, y = -20, w = math.max(920, colX + 40), h = maxH + 40 })
	cx.whiteboard:open({ how = "tab", focus = true }):next(function(pane, err, wcx)
		if not wcx then return end
		if not pane then wcx:toast("error", "Whiteboard unavailable", err) return end
		local ok, res = pcall(function() return wcx.whiteboard:edit(pane, edits) end)
		if not ok then wcx:toast("error", "Whiteboard edit failed", tostring(res)) end
	end)
end

-- Palette commands
local function command(id: string, title: string, run)
	tern.command({ id = id, title = "AI-DLC: " .. title, group = "AI-DLC", run = run })
end
command("open-run", "Open Run Control", function(cx) openRunBlock(cx) end)
command("open-team", "Open Team Workspace", function(cx) openTeamBlock(cx) end)
command("start-run", "Start New Run (Pick Scope)", startRunPicker)
command("commands", "Stand-Alone & Utility Commands", commandsPicker)
command("bind-pane", "Bind Target Agent Pane", bindPanePicker)
command("draw-whiteboard", "Draw Run & Unit Map on Whiteboard", drawWhiteboard)
command("configure", "Configure Root Dir & Command Prefix", configurePicker)

-- Internal plugin link router
tern.route.link(function(link, cx)
	if string.sub(link.url, 1, #scheme) ~= scheme then return nil end
	local rest = string.sub(link.url, #scheme + 1)
	if rest == "open" then
		openRunBlock(cx)
	elseif rest == "open-team" then
		openTeamBlock(cx)
	elseif rest == "send" then
		local p = tern.kv.get("aidlc_pending_send")
		if type(p) == "table" and type(p.text) == "string" and p.text ~= "" then
			dispatchToPane(cx, p.text, p.label, p.workspace)
		end
	elseif rest == "open-file" then
		local p = tern.kv.get("aidlc_pending_open")
		if type(p) == "table" and type(p.path) == "string" then
			pcall(function() cx.docs:open(p.path, { how = "beside" }) end)
		end
	elseif rest == "bind-pane" then
		bindPanePicker(cx)
	elseif rest == "pick-intent" then
		intentPicker(cx)
	elseif rest == "start-run" then
		startRunPicker(cx)
	elseif rest == "commands" then
		commandsPicker(cx)
	elseif rest == "configure" then
		configurePicker(cx)
	elseif rest == "board" then
		drawWhiteboard(cx)
	elseif rest == "prompt-redirect" then
		local s = summary()
		cx:prompt({ placeholder = "Plain-English redirect or reply to send to agent...", action = "Send" }):next(function(val, _, pcx)
			if not pcx or not val or val == "" then return end
			dispatchToPane(pcx, val, "Redirect", s and s.workspace or nil)
		end)
	elseif rest == "prompt-other" then
		local p = tern.kv.get("aidlc_pending_other")
		if type(p) == "table" and type(p.spec) == "string" then
			cx:prompt({ placeholder = "Enter custom answer for Other...", action = "Save [Answer]:" }):next(function(val, _, pcx)
				if not pcx or not val or val == "" then return end
				local runPane = p.pane or findRunPane(pcx)
				if runPane then
					pcx.session:event(runPane, { ev = "action", act = "win_patch_other", value = p.spec .. "|" .. val })
				end
			end)
		end
	else
		local handoffId = string.match(rest, "^prompt%-handoff/([%w%._%-]+)$")
		if handoffId then
			local s = summary()
			local cli = (s and s.cliBin) or "aidlcx"
			cx:prompt({ placeholder = "Optional handoff note or target email...", action = "Send Handoff" }):next(function(val, _, pcx)
				if not pcx or val == nil then return end
				local noteArg = val ~= "" and (" --note " .. tern.json.encode(val)) or ""
				dispatchToPane(pcx, cli .. " team handoff " .. handoffId .. noteArg, "Handoff " .. handoffId, s and s.workspace or nil)
			end)
			return { handled = true }
		end
		local forkId = string.match(rest, "^prompt%-fork/([%w%._%-]+)$")
		if forkId then
			local s = summary()
			local cli = (s and s.cliBin) or "aidlcx"
			cx:prompt({ placeholder = "New fork slug (e.g. alt-retry-design)...", action = "Send Fork" }):next(function(val, _, pcx)
				if not pcx or not val or val == "" then return end
				local slug = string.lower(string.gsub(val, "[^%w%-]+", "-"))
				dispatchToPane(pcx, cli .. " team fork " .. forkId .. " " .. slug .. " --title " .. tern.json.encode(val), "Fork " .. forkId, s and s.workspace or nil)
			end)
			return { handled = true }
		end
		local scopeId = string.match(rest, "^start%-scope/([%w_-]+)$")
		if scopeId then
			startScopePrompt(cx, scopeId)
		end
	end
	return { handled = true }
end)

-- Event-driven refresh after agent turns or CLI commands complete
tern.on("agent_finished", function(_, cx)
	notifyRefresh(cx)
end)

tern.on("command_finished", function(_, cx)
	notifyRefresh(cx)
end)

-- Carly context & status export
tern.carly.context(function()
	local s = summary()
	if not s or not s.ok or not s.activeIntentId then return nil end
	local dText = s.directiveKind and (" · directive=" .. s.directiveKind) or ""
	return "AI-DLC (" .. tostring(s.rootDir) .. ") · intent=" .. tostring(s.activeIntentId)
		.. " · scope=" .. tostring(s.scope)
		.. " · stage=" .. tostring(s.currentStage)
		.. " · status=" .. tostring(s.workflowStatus) .. dText
end)

tern.carly.export("aidlc_status", {
	sig = "aidlc_status() -> any",
	doc = "Current AI-DLC 1.0.55 run state (scope, phase, stage, directive, intents, units).",
}, function(_, call)
	call:reply(summary() or { ok = false })
end)
