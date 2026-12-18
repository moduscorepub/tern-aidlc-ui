--!nonstrict
-- Lean, zero-invention Tern 0.9.33 UI for AI-DLC 1.0.55.
-- Renders ONLY real on-disk state from `<workspace>/<rootDir>/` (default `aidlcx/`):
--   6 scopes, 5 phases, 32 stages (`[ ]`/`[-]`/`[?]`/`[R]`/`[x]`/`[S]`, `EXECUTE`/`SKIP`),
--   active directive (`present-gate`, 9 `ask` types, `parked`, etc.), lossless `[Answer]:` questions,
--   sensors, real stage artifacts, unit dependencies, CodeKB maps, and audit/hooks health.
-- Never bypasses the agent pane's HUMAN_TURN loop: every state-advancing click dispatches
-- the exact canonical reply or slash command to the bound pane via `window.luau`.

local u = tern.ui
local Reader = require("./lib/aidlc_reader")

local scheme = "tern-aidlc-ui://"

local STATE_META = {
	pending = { marker = "[ ]", label = "Pending", tone = "quiet" },
	active = { marker = "[-]", label = "Active", tone = "blue" },
	awaiting_approval = { marker = "[?]", label = "Awaiting approval", tone = "red" },
	revising = { marker = "[R]", label = "Revising", tone = "amber" },
	completed = { marker = "[x]", label = "Completed", tone = "green" },
	skipped = { marker = "[S]", label = "Skipped", tone = "quiet" },
}

local PHASE_TONE = {
	Verified = "green",
	Active = "blue",
	Pending = "quiet",
	Skipped = "quiet",
}

local mounted = {}
local pollTimer = nil
local lastSig = ""
local cachedSnap = nil
local cachedCwd: string? = nil

local shared = {
	intentOverride = nil :: string?,
	selectedStage = nil :: string?,
	selectedArtifact = nil :: string?,
	selectedQuestionFile = nil :: string?,
	tab = "run", -- "run" | "map" | "team"
	teamFilter = "all", -- "all" | "needs_action" | "local"
	showTeamArchive = false,
	confirmDirtyTakeId = nil :: string?,
	showSkipped = false,
	showAudit = false,
}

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

local function tag(label, tone)
	return text("tag " .. (tone or "quiet"), label)
end

local function findStage(snap, slug: string?)
	if not snap or not slug then return nil end
	for _, st in ipairs(snap.stages) do
		if st.slug == slug then return st end
	end
	return nil
end

local function defaultStage(snap)
	if not snap or #snap.stages == 0 then return nil end
	if snap.activeDirective and snap.activeDirective.stage then
		local ds = findStage(snap, snap.activeDirective.stage)
		if ds then return ds end
	end
	if snap.currentStatus and snap.currentStatus.currentStage ~= "" then
		local cs = findStage(snap, snap.currentStatus.currentStage)
		if cs then return cs end
	end
	for _, st in ipairs(snap.stages) do
		if st.state == "awaiting_approval" or st.state == "revising" or st.state == "active" then
			return st
		end
	end
	for _, st in ipairs(snap.stages) do
		if st.plan == "EXECUTE" then return st end
	end
	return snap.stages[1]
end

local function publishSummary(snap)
	if not snap then return end
	local d = snap.activeDirective
	local activeStage = findStage(snap, shared.selectedStage) or defaultStage(snap)
	local scopeMeta = Reader.SCOPE_BY_ID[snap.scope]
	local execCount, doneCount = 0, 0
	for _, st in ipairs(snap.stages) do
		if st.plan == "EXECUTE" then
			execCount += 1
			if st.state == "completed" then doneCount += 1 end
		end
	end
	tern.kv.set("aidlc_summary", {
		ok = snap.foundRoot,
		workspace = snap.config.workspace,
		rootDir = snap.config.rootDir,
		commandPrefix = snap.config.commandPrefix,
		cliBin = snap.config.cliBin,
		activeSpace = snap.activeSpace,
		activeIntentId = snap.activeIntentId,
		scope = snap.scope,
		scopeTone = scopeMeta and scopeMeta.tone or "quiet",
		workflowStatus = snap.currentStatus.status,
		lifecyclePhase = snap.currentStatus.lifecyclePhase,
		currentStage = snap.currentStatus.currentStage,
		nextStage = snap.currentStatus.nextStage,
		selectedStage = activeStage and activeStage.slug or nil,
		turnOwner = snap.turnOwner,
		directiveKind = d and not d.settled and d.kind or nil,
		directiveAskType = d and not d.settled and d.askType or nil,
		directiveStage = d and not d.settled and d.stage or nil,
		execCount = execCount,
		doneCount = doneCount,
		intents = snap.intents,
		stages = snap.stages,
		phases = snap.phases,
		units = snap.units,
		teamSummary = snap.teamWorkspace and {
			foundPortableIntents = snap.teamWorkspace.foundPortableIntents == true,
			activeIntentCount = snap.teamWorkspace.activeIntentCount or 0,
			needsDecisionCount = snap.teamWorkspace.buckets and snap.teamWorkspace.buckets.needs_decision and #snap.teamWorkspace.buckets.needs_decision or 0,
			handoffCount = snap.teamWorkspace.buckets and snap.teamWorkspace.buckets.ready_for_handoff and #snap.teamWorkspace.buckets.ready_for_handoff or 0,
			localDraftCount = snap.teamWorkspace.localDraftIds and #snap.teamWorkspace.localDraftIds or 0,
		} or nil,
		runtimeGraph = snap.runtimeGraph,
	})
end

local function syncBlockStatuses(snap)
	if not snap then return end
	local d = snap.activeDirective
	for _, entry in pairs(mounted) do
		pcall(function()
			if d and not d.settled and (d.kind == "present-gate" or d.kind == "ask" or d.kind == "parked") then
				entry.cx:status("blocked", {
					kind = d.kind == "present-gate" and "permission" or "question",
					msg = d.kind == "present-gate" and ("Gate open: " .. tostring(d.stage or snap.currentStatus.currentStage))
						or (d.askType and ("Ask: " .. d.askType) or d.kind),
				})
			elseif snap.currentStatus.status == "Completed" then
				entry.cx:status("done", { msg = "Run completed" })
			elseif snap.turnOwner == "agent" then
				entry.cx:status("working", { msg = "Agent running: " .. tostring(snap.currentStatus.currentStage) })
			else
				entry.cx:status(nil)
			end
		end)
	end
end

local function reload(force: boolean?)
	local cwd = cachedCwd
	if not cwd then
		for _, entry in pairs(mounted) do
			if entry.cx and entry.cx.cwd and entry.cx.cwd ~= "" then
				cwd = entry.cx.cwd
				cachedCwd = cwd
				break
			end
		end
	end
	local sig = Reader.signature(cwd, shared.intentOverride)
	if not force and sig == lastSig and cachedSnap ~= nil then
		return
	end
	lastSig = sig
	cachedSnap = Reader.load(cwd, shared.intentOverride)
	if not findStage(cachedSnap, shared.selectedStage) then
		local def = defaultStage(cachedSnap)
		shared.selectedStage = def and def.slug or nil
		shared.selectedArtifact = nil
		shared.selectedQuestionFile = nil
	end
	publishSummary(cachedSnap)
	syncBlockStatuses(cachedSnap)
	pcall(tern.chrome.refresh)
	for pane, entry in pairs(mounted) do
		if not pcall(function() entry.cx:render() end) then
			mounted[pane] = nil
		end
	end
end

local function startPoller()
	if pollTimer then return end
	local function tick()
		if next(mounted) == nil then
			pollTimer = nil
			return
		end
		reload(false)
		pollTimer = tern.timer(1200, tick)
	end
	pollTimer = tern.timer(1200, tick)
end

local function sendToPane(cx, payload: string, label: string?)
	tern.kv.set("aidlc_pending_send", {
		text = payload,
		label = label or payload,
		workspace = cachedSnap and cachedSnap.config.workspace or cachedCwd,
		ts = tern.now(),
	})
	cx:open(scheme .. "send")
end

local function openFileInDocs(cx, absPath: string)
	tern.kv.set("aidlc_pending_open", { path = absPath, ts = tern.now() })
	cx:open(scheme .. "open-file")
end

local function sensorSummary(sensors)
	local total, passed, failed = #sensors, 0, 0
	for _, s in ipairs(sensors) do
		if s.status == "passed" then passed += 1
		elseif s.status == "failed" then failed += 1 end
	end
	return total, passed, failed
end

local function renderHeader(snap)
	local scopeMeta = Reader.SCOPE_BY_ID[snap.scope]
	local bound = tern.kv.get("aidlc_bound_pane")
	local boundLabel = (type(bound) == "table" and bound.pane) and ("Pane #" .. tostring(bound.pane)) or "Bind pane"

	local intentText = snap.activeIntentId or "No active intent"
	local left = {
		box("identity", {
			box("mark", { box("bar", {}), box("bar", {}), box("bar", {}) }),
			text("wordmark", "AI-DLC"),
		}),
		tag(snap.activeSpace, "quiet"),
		btn(intentText .. (#snap.intents > 1 and " ▾" or ""), "pick_intent", "choice"),
	}
	if snap.scope ~= "" then
		push(left, tag(snap.scope, scopeMeta and scopeMeta.tone or "blue"))
	end
	if snap.runPath then
		local wfTone = snap.currentStatus.status == "Completed" and "green"
			or (snap.currentStatus.status == "parked" and "amber" or "blue")
		push(left, tag(snap.currentStatus.status, wfTone))
	end

	local turnText = "Idle"
	local turnTone = "quiet"
	local d = snap.activeDirective
	if d and not d.settled then
		if d.kind == "present-gate" then
			turnText = "Your turn · Gate open"
			turnTone = "red"
		elseif d.kind == "ask" then
			turnText = "Your turn · " .. tostring(d.askType or "ask")
			turnTone = "blue"
		elseif d.kind == "parked" then
			turnText = "Parked"
			turnTone = "amber"
		elseif d.kind == "error" then
			turnText = "Engine error"
			turnTone = "red"
		elseif d.kind == "done" then
			turnText = "Done"
			turnTone = "green"
		else
			turnText = "Agent · " .. d.kind
			turnTone = "blue"
		end
	elseif snap.turnOwner == "human" then
		turnText = "Your turn"
		turnTone = "amber"
	elseif snap.turnOwner == "agent" then
		turnText = "Agent running"
		turnTone = "blue"
	end

	local right = {
		tag(turnText, turnTone),
		btn(boundLabel, "bind_pane", "soft"),
		btn("Commands", "commands", "soft"),
		btn("Config", "configure", "link"),
	}

	local twCount = (snap.teamWorkspace and snap.teamWorkspace.activeIntentCount) or 0
	local teamTabLabel = twCount > 0 and ("Team (" .. tostring(twCount) .. ")") or "Team Workspace"
	local nav = box("between nav", {
		box("row", {
			btn("Run", "tab=run", "tab" .. (shared.tab == "run" and " active" or "")),
			btn("Map & Units", "tab=map", "tab" .. (shared.tab == "map" and " active" or "")),
			btn(teamTabLabel, "tab=team", "tab" .. (shared.tab == "team" and " active" or "")),
		}),
		box("row", {
			btn(shared.showAudit and "Hide Audit" or ("Audit (" .. tostring(#snap.auditEvents) .. ")"), "toggle_audit", "soft"),
			btn("Whiteboard", "whiteboard", "soft"),
			btn("Refresh", "refresh", "link"),
		}),
	})

	return {
		box("mast", { box("row wrap", left), box("row wrap right-group", right) }),
		nav,
	}
end

local function renderDirectiveBanner(snap)
	local d = snap.activeDirective
	if not d or d.settled then return nil end
	local prefix = snap.config.commandPrefix

	if d.kind == "present-gate" then
		local scopeMeta = Reader.SCOPE_BY_ID[snap.scope]
		local stageObj = findStage(snap, d.stage or snap.currentStatus.currentStage)
		local gateChoices = (d.options and #d.options > 0) and d.options
			or (scopeMeta and scopeMeta.gateChoices)
			or {
				{ label = "Approve", reply = "approve", primary = true },
				{ label = "Request Changes", reply = "Request Changes", primary = false },
			}

		local children = {
			box("between", {
				text("eyebrow red-text", "HUMAN STOP · PRESENT-GATE"),
				tag(tostring(d.stage or snap.currentStatus.currentStage or "gate"), "red"),
			}),
			text("title", d.title or ("Approval gate open · " .. tostring(stageObj and stageObj.title or d.stage or snap.scope))),
		}
		if d.message and d.message ~= "" then
			push(children, text("body", d.message))
		end
		if d.warning and d.warning ~= "" then
			push(children, text("warn-line", d.warning))
		end

		if stageObj and #stageObj.sensors > 0 then
			local chips = {}
			for _, s in ipairs(stageObj.sensors) do
				local tone = s.status == "passed" and "green" or (s.status == "failed" and "red" or "amber")
				local lbl = s.name .. (s.blocking and " (blocking)" or "") .. " · " .. s.status
				push(chips, tag(lbl, tone))
			end
			push(children, box("row wrap", chips))
		end

		local actionBtns = {}
		for i, ch in ipairs(gateChoices) do
			local cls = (ch.primary or i == 1) and "cta" or "soft"
			push(actionBtns, btn(ch.label, "gate_reply=" .. tostring(i), cls, nil, false, "gate_" .. tostring(i)))
		end
		push(children, box("row wrap", actionBtns))
		push(children, text("sub", "Sends your literal reply to the bound agent pane so aidlc-record-human-turn logs HUMAN_TURN."))
		return box("sheet banner gate-banner", children)
	end

	if d.kind == "ask" then
		local children = {
			box("between", {
				text("eyebrow blue-text", "ENGINE ASK · " .. string.upper(tostring(d.askType or "QUESTION"))),
				d.stage and tag(d.stage, "blue") or nil,
			}),
			text("title", d.title or d.prompt or "The engine is waiting for your choice"),
		}
		if d.prompt and d.title and d.prompt ~= d.title then
			push(children, text("body", d.prompt))
		elseif d.message and d.message ~= "" then
			push(children, text("body", d.message))
		end
		local optBtns = {}
		for i, opt in ipairs(d.options or {}) do
			push(optBtns, btn(opt.label, "ask_reply=" .. tostring(i), i == 1 and "cta" or "soft", nil, false, "ask_" .. tostring(i)))
		end
		push(optBtns, btn("Type custom reply...", "prompt_redirect", "link"))
		push(children, box("row wrap", optBtns))
		return box("sheet banner ask-banner", children)
	end

	if d.kind == "parked" then
		return box("sheet banner warn-banner", {
			box("between", {
				text("eyebrow amber-text", "WORKFLOW PARKED"),
				btn("Resume (" .. prefix .. " --resume)", "cmd_resume", "cta"),
			}),
			text("body", d.message or ("This run is parked at " .. tostring(snap.currentStatus.currentStage) .. ". Resume to continue the loop.")),
		})
	end

	if d.kind == "error" then
		return box("sheet banner gate-banner", {
			text("eyebrow red-text", "ENGINE ERROR"),
			text("body", d.message or "The engine stopped with an error."),
		})
	end

	if d.kind == "notice" or d.kind == "done" then
		return box("sheet banner " .. (d.kind == "done" and "ok-banner" or "ask-banner"), {
			text("eyebrow", string.upper(d.kind)),
			text("body", d.message or (d.kind == "done" and "Workflow or stage completed." or "")),
		})
	end

	return box("sheet banner", {
		box("between", {
			text("eyebrow blue-text", "ACTIVE DIRECTIVE · " .. string.upper(d.kind)),
			d.stage and tag(d.stage, "blue") or nil,
		}),
		text("body", d.message or ("Agent executing " .. tostring(d.stage or snap.currentStatus.currentStage))),
	})
end

local function renderScopeLauncher(snap)
	local prefix = snap.config.commandPrefix
	local cards = {}
	for _, sc in ipairs(Reader.SCOPES) do
		push(cards, box("scope-card tone-" .. sc.tone, {
			box("between", {
				text("small-title", sc.id),
				tag(sc.humanStops > 0 and (tostring(sc.humanStops) .. " gate") or "0 gates", sc.humanStops > 0 and "red" or "quiet"),
			}),
			text("body", sc.useFor),
			text("stamp", sc.chain),
			text("sub", sc.stageCount .. " · " .. sc.endResult),
			btn("Start " .. sc.id, "start_scope=" .. sc.id, "soft"),
		}))
	end
	return box("sheet hero", {
		box("between", {
			text("eyebrow", snap.foundRoot and "START A RUN" or "NO RECORD ROOT FOUND"),
			tag(snap.config.rootDir .. " · " .. prefix, "quiet"),
		}),
		text("headline", snap.foundRoot and "Six scopes, step by step." or ("No " .. snap.config.rootDir .. "/ folder in this workspace yet")),
		text("body", snap.foundRoot
			and "Pick a scope to launch in your bound agent pane, or run compose for a custom plan."
			or ("Checked " .. snap.config.workspace .. ". Click Config to point at another root directory or start a run directly.")),
		box("scope-grid", cards),
		box("row wrap", {
			btn("Compose custom plan (" .. prefix .. " compose)", "start_scope=compose", "cta"),
			btn("Stand-alone & utility commands", "commands", "soft"),
			btn("Configure root / prefix", "configure", "link"),
		}),
	})
end

local function renderStageRail(snap, selected)
	local skippedCount = 0
	for _, st in ipairs(snap.stages) do
		if st.plan == "SKIP" then skippedCount += 1 end
	end

	local railRows = {
		box("between", {
			text("section", "Stages"),
			skippedCount > 0 and btn(shared.showSkipped and ("Hide SKIP (" .. skippedCount .. ")") or ("Show SKIP (" .. skippedCount .. ")"), "toggle_skip", "link") or nil,
		}),
	}

	local stagesByPhase = {}
	for _, st in ipairs(snap.stages) do
		if shared.showSkipped or st.plan ~= "SKIP" then
			stagesByPhase[st.phase] = stagesByPhase[st.phase] or {}
			table.insert(stagesByPhase[st.phase], st)
		end
	end

	for _, ph in ipairs(snap.phases) do
		local list = stagesByPhase[ph.id]
		if list and #list > 0 then
			push(railRows, box("between phase-head", {
				text("eyebrow", ph.label),
				tag(ph.status, PHASE_TONE[ph.status] or "quiet"),
			}))
			for _, st in ipairs(list) do
				local sm = STATE_META[st.state] or STATE_META.pending
				local isSel = selected and selected.slug == st.slug
				local totalS, passedS, failedS = sensorSummary(st.sensors)
				local badges = {}
				if st.plan == "SKIP" then
					push(badges, tag("SKIP", "quiet"))
				end
				if st.validity and st.validity ~= "current" then
					push(badges, tag(st.validity, "amber"))
				end
				if totalS > 0 then
					push(badges, tag(tostring(passedS) .. "/" .. tostring(totalS), failedS > 0 and "red" or "green"))
				end
				local rowMeta = {
					box("row stage-left", {
						text("marker tone-" .. sm.tone, sm.marker),
						box("grow", {
							text("small-title", st.number .. " " .. st.title),
							text("stamp", st.slug),
						}),
					}),
					#badges > 0 and box("row", badges) or nil,
				}
				push(railRows, btn(st.title, "stage=" .. st.slug, "record" .. (isSel and " selected" or "") .. (st.plan == "SKIP" and " muted-row" or ""), {
					box("between", rowMeta),
				}, false, "st_" .. st.slug))
			end
		end
	end

	push(railRows, box("row wrap rail-foot", {
		btn("New run", "start_run", "soft"),
		btn("Redirect...", "prompt_redirect", "soft"),
	}))

	return box("rail", { box("sheet detail", railRows) })
end

local function renderQuestionsCard(snap, stage)
	if #stage.questionFiles == 0 then return nil end
	local activeQPath = stage.questionFiles[1]
	for _, p in ipairs(stage.questionFiles) do
		if p == shared.selectedQuestionFile then activeQPath = p break end
	end
	local questions = Reader.readQuestions(activeQPath)
	if #questions == 0 then return nil end

	local resolvedCount = 0
	for _, q in ipairs(questions) do
		if q.resolved then resolvedCount += 1 end
	end

	local fileName = string.match(activeQPath, "([^/]+)$") or activeQPath
	local rows = {
		box("between", {
			box("row", {
				text("section", "Questions · " .. fileName),
				tag(tostring(resolvedCount) .. "/" .. tostring(#questions) .. " answered", resolvedCount == #questions and "green" or "amber"),
			}),
			box("row", {
				btn("Open file", "open_path=" .. activeQPath, "link"),
				btn("Send \"done\" to agent", "send_done", "cta"),
			}),
		}),
		text("sub", "Clicking an option patches [Answer]: losslessly in place. AIDLCX has no file watcher — click Send \"done\" when finished so HUMAN_TURN fires."),
	}

	for _, q in ipairs(questions) do
		local qBody = {
			box("between", {
				text("small-title", "Q" .. q.number .. " · " .. q.title),
				q.resolved and tag("Answered", "green") or tag("Open", "amber"),
			}),
		}
		if q.prompt ~= q.title then
			push(qBody, text("body", q.prompt))
		end
		if q.answerValue ~= "" then
			push(qBody, text("answer-line", "[Answer]: " .. q.answerValue))
		end
		local optList = {}
		for _, opt in ipairs(q.options) do
			local selected = opt.checked
			local act = opt.isOther
				and ("q_other=" .. q.id .. "|" .. opt.key .. "|" .. activeQPath)
				or ("q_pick=" .. q.id .. "|" .. opt.key .. "|" .. activeQPath)
			push(optList, btn(opt.key .. ". " .. opt.label, act, "option" .. (selected and " chosen" or ""), nil, false, q.id .. "_" .. opt.key))
		end
		push(qBody, box("flow compact", optList))
		push(rows, box("question-card", qBody))
	end

	return box("sheet detail", rows)
end

local function renderSensorsCard(stage)
	if #stage.sensors == 0 then return nil end
	local total, passed, failed = sensorSummary(stage.sensors)
	local rows = {
		box("between", {
			text("section", "Sensors"),
			tag(tostring(passed) .. "/" .. tostring(total) .. " passed", failed > 0 and "red" or "green"),
		}),
	}
	for _, s in ipairs(stage.sensors) do
		local tone = s.status == "passed" and "green" or (s.status == "failed" and "red" or "amber")
		push(rows, box("sensor-row", {
			box("between", {
				box("row", {
					text("small-title", s.name),
					s.blocking and tag("blocking", "red") or nil,
				}),
				tag(s.status, tone),
			}),
			s.summary and text("sub", s.summary) or nil,
		}))
	end
	return box("sheet detail", rows)
end

local function renderArtifactsCard(stage)
	if #stage.artifacts == 0 then
		return box("sheet detail", {
			text("section", "Artifacts"),
			text("sub", "No stage artifacts written to disk yet for " .. stage.slug .. "."),
		})
	end

	local chosen = stage.artifacts[1]
	for _, a in ipairs(stage.artifacts) do
		if a.absPath == shared.selectedArtifact then
			chosen = a
			break
		end
	end

	local tabs = {}
	for _, a in ipairs(stage.artifacts) do
		local active = (a.absPath == chosen.absPath)
		push(tabs, btn(a.name, "artifact=" .. a.absPath, "choice" .. (active and " chosen" or ""), nil, false, "art_" .. a.relPath))
	end

	local raw = Reader.readArtifact(chosen.absPath) or ""
	local preview
	if chosen.kind == "md" then
		preview = u.md(raw)
	elseif chosen.kind == "json" then
		local tree = tern.parse.json_tree(raw)
		preview = tree or u.code(raw, "json")
	elseif chosen.kind == "jsonl" then
		preview = u.code(raw, "json")
	else
		preview = u.code(raw, "text")
	end

	return box("sheet detail", {
		box("between", {
			text("section", "Artifacts (" .. tostring(#stage.artifacts) .. ")"),
			btn("Open in Docs", "open_path=" .. chosen.absPath, "soft"),
		}),
		box("row wrap artifact-tabs", tabs),
		text("stamp", chosen.relPath),
		box("artifact-body", { preview }),
	})
end

local function renderStageDetail(snap, stage)
	local prefix = snap.config.commandPrefix
	local sm = STATE_META[stage.state] or STATE_META.pending
	local headerMeta = {
		box("between", {
			box("row", {
				text("eyebrow", "STAGE " .. stage.number .. " · " .. string.upper(stage.phase)),
				tag(sm.marker .. " " .. sm.label, sm.tone),
				tag(stage.plan, "quiet"),
				stage.validity and tag(stage.validity, stage.validity == "current" and "green" or "amber") or nil,
			}),
			text("stamp", stage.agent or ""),
		}),
		text("headline", stage.title),
	}
	if snap.requestText and stage.slug == snap.currentStatus.currentStage then
		push(headerMeta, text("body", "Request: " .. snap.requestText))
	end
	if snap.verificationCommand and (stage.slug == "requirements-analysis" or stage.slug == "build-and-test") then
		push(headerMeta, box("pair", { text("muted", "Verification command"), text("stamp", snap.verificationCommand) }))
	end
	if snap.deployLedgerCount > 0 and string.sub(stage.slug, 1, 7) == "deploy-" then
		push(headerMeta, box("pair", { text("muted", "Deploy ledger"), text("stamp", tostring(snap.deployLedgerCount) .. " entries in deploy-ledger.jsonl") }))
	end

	local actions = {
		btn("Redirect in plain words...", "prompt_redirect", "soft"),
		btn("Jump (" .. prefix .. " --stage " .. stage.slug .. ")", "jump_stage=" .. stage.slug, "link"),
	}
	if stage.standalone then
		push(actions, btn("Run alone (" .. prefix .. "-" .. stage.slug .. ")", "run_alone=" .. stage.slug, "cta"))
	end
	push(headerMeta, box("row wrap controls", actions))

	local clean = {}
	push(clean, renderDirectiveBanner(snap))
	push(clean, box("sheet hero", headerMeta))
	push(clean, renderQuestionsCard(snap, stage))
	push(clean, renderSensorsCard(stage))
	push(clean, renderArtifactsCard(stage))
	return box("lead", clean)
end

local function renderMapTab(snap)
	local prefix = snap.config.commandPrefix
	local cli = snap.config.cliBin
	local sections = {}

	-- 1. Compiled Stage Flow (`runtime-graph.json` + `aidlc-state.md`)
	local phaseCols = {}
	for _, ph in ipairs(snap.phases) do
		local items = {
			box("between", {
				text("eyebrow", ph.label),
				tag(ph.status, PHASE_TONE[ph.status] or "quiet"),
			}),
		}
		local count = 0
		for _, st in ipairs(snap.stages) do
			if st.phase == ph.id and st.plan == "EXECUTE" then
				count += 1
				local sm = STATE_META[st.state] or STATE_META.pending
				push(items, btn(st.title, "open_stage=" .. st.slug, "flow-node tone-" .. sm.tone, {
					box("between", {
						text("small-title", st.number .. " " .. st.title),
						text("marker tone-" .. sm.tone, sm.marker),
					}),
					text("stamp", st.slug),
				}, false, "map_" .. st.slug))
			end
		end
		if count > 0 then
			push(phaseCols, box("phase-col", items))
		end
	end

	push(sections, box("sheet hero", {
		box("between", {
			text("section", "Run Stage Graph (" .. (snap.scope ~= "" and snap.scope or "custom") .. ")"),
			btn("Draw on Whiteboard", "whiteboard", "cta"),
		}),
		text("sub", snap.runtimeGraph and "Backed by runtime-graph.json and aidlc-state.md. Click any stage to inspect it." or "Derived from aidlc-state.md EXECUTE stages."),
		box("phase-grid", phaseCols),
	}))

	-- 2. Units & Dependencies (only when `unit-of-work*.md` exist)
	if #snap.units > 0 then
		local unitCards = {}
		for _, unit in ipairs(snap.units) do
			local deps = #unit.dependsOn > 0 and ("Depends on: " .. table.concat(unit.dependsOn, ", ")) or "Root unit (no upstream deps)"
			local stories = #unit.stories > 0 and ("Stories: " .. table.concat(unit.stories, ", ")) or nil
			local uHead = { text("small-title", unit.id .. " · " .. unit.title) }
			if unit.kind then push(uHead, tag(unit.kind, "blue")) end
			local uBody = { box("between", uHead), text("stamp", deps) }
			if stories then push(uBody, text("sub", stories)) end
			if unit.owner then push(uBody, text("sub", "Lease / owner: " .. unit.owner)) end
			push(uBody, btn("Claim unit (" .. cli .. " team take --unit " .. unit.id .. ")", "claim_unit=" .. unit.id, "soft"))
			push(unitCards, box("unit-card", uBody))
		end
		push(sections, box("sheet detail", {
			box("between", {
				text("section", "Units & Dependencies (" .. tostring(#snap.units) .. ")"),
				btn("Team board", "cmd_team_board", "link"),
			}),
			box("unit-grid", unitCards),
		}))
	end

	-- 3. CodeKB Maps (only when `spaces/<space>/codekb/<repo>/` exists)
	if #snap.codeKbRepos > 0 then
		local repoRows = { text("section", "Space CodeKB Maps (" .. snap.activeSpace .. ")") }
		for _, r in ipairs(snap.codeKbRepos) do
			local fileBtns = {}
			for _, f in ipairs(r.files) do
				push(fileBtns, btn(f.name, "open_path=" .. f.absPath, "choice", nil, false, "kb_" .. r.repo .. "_" .. f.name))
			end
			push(repoRows, box("flow compact", {
				text("small-title", r.repo .. " (" .. tostring(#r.files) .. " maps)"),
				box("row wrap", fileBtns),
			}))
		end
		push(sections, box("sheet detail", repoRows))
	end

	-- 4. Saved Compose Plans (`scopes/*.md`, only when present)
	if #snap.savedPlans > 0 then
		local planBtns = {}
		for _, pl in ipairs(snap.savedPlans) do
			push(planBtns, btn("Run " .. pl.name, "start_scope=" .. pl.name, "soft"))
		end
		push(sections, box("sheet detail", {
			text("section", "Saved Plans (" .. snap.config.rootDir .. "/scopes/)"),
			box("row wrap", planBtns),
		}))
	end

	-- 5. Scope Handoff Reference
	push(sections, box("sheet detail", {
		text("section", "Scope Handoff Chain"),
		text("stamp", "discover --(spec)--> build --(PR)--> review - -(merged work)- -> deploy"),
		text("stamp", "test --(TF-n leads)--> fix --(PR)--> review"),
		box("row wrap", {
			btn("Start new run (" .. prefix .. ")", "start_run", "soft"),
			btn("All stand-alone & utility commands", "commands", "link"),
		}),
	}))

	return box("flow", sections)
end

local function renderAuditDrawer(snap)
	if not shared.showAudit then return nil end
	local prefix = snap.config.commandPrefix
	local cli = snap.config.cliBin
	local hooks = {}
	for _, h in ipairs(snap.hooksHealth) do
		push(hooks, tag(h.name .. " · " .. h.stamp, "quiet"))
	end
	local evRows = {}
	for i = #snap.auditEvents, math.max(1, #snap.auditEvents - 14), -1 do
		local ev = snap.auditEvents[i]
		push(evRows, box("audit-row", {
			text("stamp", string.sub(ev.timestamp, 12, 19)),
			tag(ev.event, ev.event == "STAGE_AWAITING_APPROVAL" and "red" or (ev.event == "GATE_APPROVED" and "green" or "quiet")),
			text("sub grow", ev.detail or ""),
		}))
	end
	if #evRows == 0 then
		push(evRows, text("sub", "No audit events recorded yet."))
	end

	local healthTags = {
		tag("Stop hook holds: " .. tostring(snap.stopHookBlocks), snap.stopHookBlocks > 0 and "amber" or "quiet"),
	}
	if snap.humanTurnTs then push(healthTags, tag("human-turn: " .. snap.humanTurnTs, "quiet")) end
	if snap.engineTouchTs then push(healthTags, tag("engine-touch: " .. snap.engineTouchTs, "quiet")) end

	local drawerRows = {
		box("between", {
			text("section", "Audit Log & Engine Health"),
			box("row", {
				btn(prefix .. " --status", "cmd_status", "soft"),
				btn(cli .. " --doctor", "cmd_doctor", "soft"),
			}),
		}),
		box("row wrap", healthTags),
	}
	if #hooks > 0 then push(drawerRows, box("row wrap", hooks)) end
	push(drawerRows, box("flow compact", evRows))
	return box("sheet detail", drawerRows)
end

local function findPortableIntent(tw, intentId: string?)
	if not tw or not intentId then return nil end
	for _, it in ipairs(tw.intents or {}) do
		if it.id == intentId then return it end
	end
	return nil
end

local function renderPortableIntentCard(snap, card)
	local cli = snap.config.cliBin
	local isSelected = (snap.activeIntentId == card.id)
	local cls = "team-card"
		.. (isSelected and " selected" or "")
		.. ((card.unresolvedConflictCount or 0) > 0 and " conflict" or (card.dirtyCodeWarning and " dirty" or ""))

	local badges = {
		tag(tostring(card.phase) .. " · " .. tostring(card.stage), card.phase == "construction" and "blue" or "purple"),
		tag(tostring(card.scope or "feature"), "quiet"),
	}
	if card.visibility == "local" then
		table.insert(badges, tag("Local Draft", "quiet"))
	end
	if (card.unresolvedConflictCount or 0) > 0 then
		table.insert(badges, tag(tostring(card.unresolvedConflictCount) .. " conflict", "red"))
	end
	if card.dirtyCodeWarning then
		table.insert(badges, tag("Uncommitted Local Code", "amber"))
	end
	if card.ownershipMode == "per_unit" then
		table.insert(badges, tag("Per-Unit", "teal"))
	elseif card.owner then
		table.insert(badges, tag(card.owner, "quiet"))
	else
		table.insert(badges, tag("Unassigned", "blue"))
	end

	local bodyKids = {
		box("between wrap", {
			text("small-title", card.title .. " (" .. card.id .. ")"),
			box("row wrap", badges),
		}),
	}

	local metaParts = {}
	table.insert(metaParts, "epoch " .. tostring(card.epoch or 0))
	if card.repos and #card.repos > 0 then
		table.insert(metaParts, "repos: " .. table.concat(card.repos, ", "))
	end
	if (card.openQuestionCount or 0) > 0 then
		table.insert(metaParts, tostring(card.openQuestionCount) .. " open questions")
	end
	if card.branch then
		table.insert(metaParts, card.branch)
	end
	table.insert(bodyKids, text("sub", table.concat(metaParts, " · ")))

	if card.gates and #card.gates > 0 then
		local gRow = {}
		for _, g in ipairs(card.gates) do
			local gTone = g.status == "approved" and "green" or ((g.status == "stale" or g.status == "rejected") and "red" or "amber")
			local gTxt = "Gate " .. g.gateId .. ": " .. g.status .. (g.approvedBy and (" (" .. g.approvedBy .. ")") or "")
			table.insert(gRow, tag(gTxt, gTone))
		end
		table.insert(bodyKids, box("row wrap", gRow))
	end

	if card.units and #card.units > 0 then
		local uRow = {}
		for _, u in ipairs(card.units) do
			local unclaimed = (u.status == "unclaimed" or u.status == "handed_off" or not u.owner)
			local uCls = "unit-chip" .. (unclaimed and " unclaimed" or "") .. (u.dirtyLocalChanges and " dirty-unit" or "")
			local who = u.owner or (u.status == "handed_off" and "HANDED OFF" or "UNCLAIMED")
			local dirtyTxt = u.dirtyLocalChanges and (" · dirty:" .. tostring(u.dirtyFileCount or 1)) or ""
			table.insert(uRow, text(uCls, u.unitId .. " · " .. who .. dirtyTxt))
		end
		table.insert(bodyKids, box("row wrap", uRow))
	end

	if card.conflictBranches and #card.conflictBranches > 0 then
		table.insert(bodyKids, box("banner red", {
			text("sub", "Unresolved conflict side-branch: " .. table.concat(card.conflictBranches, ", ")),
		}))
	end

	if shared.confirmDirtyTakeId == card.id then
		table.insert(bodyKids, box("banner amber", {
			text("sub", "Previous owner flagged uncommitted local code. Confirm takeover from last synced checkpoint?"),
			box("row wrap", {
				btn("Confirm Take Over", "team_take_confirm=" .. card.id, "cta"),
				btn("Cancel", "team_cancel_confirm", "soft"),
			}),
		}))
	end

	local actRow = {}
	if card.visibility == "local" then
		table.insert(actRow, btn("Publish to Team (" .. cli .. " team publish)", "team_publish=" .. card.id, "cta"))
	elseif card.lifecycleStatus ~= "archived" and card.lifecycleStatus ~= "completed" then
		if card.ownershipMode == "per_unit" and card.units then
			for _, u in ipairs(card.units) do
				if not u.owner or u.status == "unclaimed" or u.status == "handed_off" then
					table.insert(actRow, btn("Claim " .. u.unitId, "team_claim_portable=" .. card.id .. "|" .. u.unitId, "cta"))
				end
			end
		else
			table.insert(actRow, btn("Take Over", "team_take=" .. card.id .. "|" .. (card.dirtyCodeWarning and "1" or "0"), "cta"))
		end
		table.insert(actRow, btn("Handoff", "team_handoff=" .. card.id, "soft"))
		table.insert(actRow, btn("Fork", "team_fork=" .. card.id, "link"))
		table.insert(actRow, btn("Archive", "team_archive=" .. card.id, "link"))
	else
		table.insert(actRow, btn("Fork as Precedent", "team_fork=" .. card.id, "soft"))
	end
	if card.handoffBriefPath then
		table.insert(actRow, btn("Open HANDOFF.md", "open_path=" .. card.handoffBriefPath, "link"))
	end
	if card.draftPr and card.draftPr.url then
		table.insert(actRow, btn("Copy Draft PR #" .. tostring(card.draftPr.number or ""), "copy_text=" .. card.draftPr.url, "link"))
	end
	table.insert(bodyKids, box("row wrap", actRow))

	return box(cls, bodyKids)
end

local function renderTeamTab(snap, standalone: boolean)
	local tw = snap.teamWorkspace
	local cli = snap.config.cliBin
	local activeCount = tw and tw.activeIntentCount or 0
	local localCount = tw and tw.localDraftIds and #tw.localDraftIds or 0
	local needsCount = tw and tw.buckets and tw.buckets.needs_decision and #tw.buckets.needs_decision or 0
	local handoffCount = tw and tw.buckets and tw.buckets.ready_for_handoff and #tw.buckets.ready_for_handoff or 0

	local topBtns = {
		btn("Sync Team (" .. cli .. " team sync)", "team_sync", "soft"),
		btn("Team Board", "cmd_team_board", "soft"),
	}
	if standalone then
		table.insert(topBtns, btn("Open Run Control", "open_run_block", "cta"))
	end

	local filterRow = {
		btn("All Team", "team_filter=all", "choice" .. (shared.teamFilter == "all" and " chosen" or "")),
		btn("Needs Action (" .. tostring(needsCount + handoffCount) .. ")", "team_filter=needs_action", "choice" .. (shared.teamFilter == "needs_action" and " chosen" or "")),
		btn("Local Drafts (" .. tostring(localCount) .. ")", "team_filter=local", "choice" .. (shared.teamFilter == "local" and " chosen" or "")),
	}

	local sections = {
		box("sheet", {
			box("between wrap", {
				box("stack", {
					text("eyebrow", "PORTABLE TEAM WORKSPACE · SQUAD ACTION QUEUE"),
					text("section", tostring(activeCount) .. " active intents · " .. tostring(needsCount) .. " decisions · " .. tostring(handoffCount) .. " handoffs"),
				}),
				box("row wrap", topBtns),
			}),
			box("row wrap", filterRow),
		}),
	}

	if not tw or not tw.foundPortableIntents then
		table.insert(sections, box("sheet", {
			text("section", "No portable team intents found on disk yet"),
			text("sub", "Sync intents into <rootDir>/active/<id>/intent.json (via aidlcx-team-sync) or run " .. cli .. " team share to populate the Squad Action Queue."),
		}))
		return box("stack", sections)
	end

	if shared.teamFilter == "local" then
		local lCards = {}
		for _, id in ipairs(tw.localDraftIds or {}) do
			local c = findPortableIntent(tw, id)
			if c then table.insert(lCards, renderPortableIntentCard(snap, c)) end
		end
		table.insert(sections, box("sheet", {
			text("section", "Local Scratch Drafts (" .. tostring(#lCards) .. ")"),
			#lCards > 0 and box("team-bucket", lCards) or text("sub", "No local-only drafts under .local/drafts/."),
		}))
		return box("stack", sections)
	end

	local defs = {
		{ id = "needs_decision", label = "Needs Decision / Gate", tone = "amber" },
		{ id = "ready_for_handoff", label = "Ready for Handoff / Open Units", tone = "blue" },
		{ id = "in_flight", label = "In Flight", tone = "green" },
	}
	for _, bdef in ipairs(defs) do
		if shared.teamFilter ~= "needs_action" or bdef.id ~= "in_flight" then
			local ids = (tw.buckets and tw.buckets[bdef.id]) or {}
			local cards = {}
			for _, id in ipairs(ids) do
				local c = findPortableIntent(tw, id)
				if c then table.insert(cards, renderPortableIntentCard(snap, c)) end
			end
			table.insert(sections, box("sheet", {
				box("between", { text("section", bdef.label), tag(tostring(#cards), bdef.tone) }),
				#cards > 0 and box("team-bucket", cards) or text("sub", "Nothing waiting in this bucket."),
			}))
		end
	end

	local archIds = (tw.buckets and tw.buckets.completed_archive) or {}
	local archKids = {
		box("between", {
			text("section", "Completed Archive (" .. tostring(#archIds) .. ")"),
			btn(shared.showTeamArchive and "Hide Archive" or "Show Archive", "team_toggle_archive", "link"),
		}),
	}
	if shared.showTeamArchive then
		local aCards = {}
		for _, id in ipairs(archIds) do
			local c = findPortableIntent(tw, id)
			if c then table.insert(aCards, renderPortableIntentCard(snap, c)) end
		end
		table.insert(archKids, #aCards > 0 and box("team-bucket", aCards) or text("sub", "No archived portable intents yet."))
	end
	table.insert(sections, box("sheet", archKids))

	return box("stack", sections)
end

local function view(state, cx)
	mounted[cx.pane].cx = cx
	if not cachedCwd and cx.cwd and cx.cwd ~= "" then
		cachedCwd = cx.cwd
	end
	if not cachedSnap then
		reload(true)
	end
	local snap = cachedSnap
	local children = {}
	for _, h in ipairs(renderHeader(snap)) do push(children, h) end

	if state and state.isTeamBlock then
		push(children, renderTeamTab(snap, true))
	elseif shared.tab == "team" then
		push(children, renderTeamTab(snap, false))
	elseif not snap.runPath then
		push(children, renderScopeLauncher(snap))
	elseif shared.tab == "map" then
		push(children, renderMapTab(snap))
	else
		local selected = findStage(snap, shared.selectedStage) or defaultStage(snap)
		if selected then
			push(children, box("columns", {
				renderStageRail(snap, selected),
				renderStageDetail(snap, selected),
			}))
		else
			push(children, renderScopeLauncher(snap))
		end
	end

	push(children, renderAuditDrawer(snap))

	local mode = cx.cols >= 118 and "wide" or (cx.cols < 68 and "small" or "split")
	return { main = u.col({ box("aidlc " .. mode, children) }) }
end

local function event(state, ev, cx)
	if ev.ev ~= "action" then return end
	local act, val = ev.act, ev.value

	if act == "refresh" or act == "win_refresh" then
		reload(true)
		return
	elseif act == "win_select_intent" and type(val) == "string" then
		shared.intentOverride = val ~= "" and val or nil
		shared.selectedStage = nil
		shared.selectedArtifact = nil
		shared.selectedQuestionFile = nil
		reload(true)
		return
	elseif act == "win_patch_other" and type(val) == "string" then
		local qId, optKey, filePath, custom = string.match(val, "^([^|]+)|([^|]+)|([^|]+)|(.*)$")
		if qId and filePath then
			local ok, err = Reader.patchQuestionFile(filePath, qId, optKey, custom)
			if ok then
				cx:toast("success", "Saved [Answer]:", "Click Send \"done\" to advance")
				reload(true)
			else
				cx:toast("error", "Patch failed", err)
			end
		end
		return
	elseif act == "tab" and (val == "run" or val == "map" or val == "team") then
		shared.tab = val
	elseif act == "team_filter" and (val == "all" or val == "needs_action" or val == "local") then
		shared.teamFilter = val
	elseif act == "team_toggle_archive" then
		shared.showTeamArchive = not shared.showTeamArchive
	elseif act == "team_cancel_confirm" then
		shared.confirmDirtyTakeId = nil
	elseif act == "copy_text" and type(val) == "string" then
		cx:copy(val)
		cx:toast("info", "Copied", val)
		return
	elseif act == "open_run_block" then
		cx:open(scheme .. "open")
		return
	elseif act == "toggle_skip" then
		shared.showSkipped = not shared.showSkipped
	elseif act == "toggle_audit" then
		shared.showAudit = not shared.showAudit
	elseif act == "stage" and type(val) == "string" then
		shared.selectedStage = val
		shared.selectedArtifact = nil
		shared.selectedQuestionFile = nil
	elseif act == "open_stage" and type(val) == "string" then
		shared.selectedStage = val
		shared.selectedArtifact = nil
		shared.tab = "run"
	elseif act == "artifact" and type(val) == "string" then
		shared.selectedArtifact = val
	elseif act == "open_path" and type(val) == "string" then
		openFileInDocs(cx, val)
		return
	elseif act == "q_pick" and type(val) == "string" then
		local qId, optKey, filePath = string.match(val, "^([^|]+)|([^|]+)|(.+)$")
		if qId and filePath then
			local ok, err = Reader.patchQuestionFile(filePath, qId, optKey, nil)
			if ok then
				cx:toast("success", "Patched [Answer]:", qId .. " -> " .. optKey)
				reload(true)
			else
				cx:toast("error", "Patch failed", err)
			end
		end
		return
	elseif act == "q_other" and type(val) == "string" then
		tern.kv.set("aidlc_pending_other", { spec = val, pane = cx.pane, ts = tern.now() })
		cx:open(scheme .. "prompt-other")
		return
	elseif act == "send_done" then
		sendToPane(cx, "done", "Send done")
		return
	elseif act == "gate_reply" and cachedSnap and cachedSnap.activeDirective then
		local idx = tonumber(val)
		local d = cachedSnap.activeDirective
		local scopeMeta = Reader.SCOPE_BY_ID[cachedSnap.scope]
		local list = (d.options and #d.options > 0) and d.options or (scopeMeta and scopeMeta.gateChoices) or {}
		local chosen = idx and list[idx]
		if chosen then
			sendToPane(cx, chosen.reply or chosen.label, chosen.label)
		end
		return
	elseif act == "ask_reply" and cachedSnap and cachedSnap.activeDirective then
		local idx = tonumber(val)
		local chosen = idx and cachedSnap.activeDirective.options and cachedSnap.activeDirective.options[idx]
		if chosen then
			sendToPane(cx, chosen.reply or chosen.label, chosen.label)
		end
		return
	elseif act == "cmd_resume" and cachedSnap then
		sendToPane(cx, cachedSnap.config.commandPrefix .. " --resume", "Resume run")
		return
	elseif act == "cmd_status" and cachedSnap then
		sendToPane(cx, cachedSnap.config.commandPrefix .. " --status", "Status")
		return
	elseif act == "cmd_doctor" and cachedSnap then
		sendToPane(cx, cachedSnap.config.cliBin .. " --doctor", "Doctor")
		return
	elseif act == "cmd_team_board" and cachedSnap then
		sendToPane(cx, cachedSnap.config.cliBin .. " engine orchestrate team-board", "Team board")
		return
	elseif act == "jump_stage" and cachedSnap and type(val) == "string" then
		sendToPane(cx, cachedSnap.config.commandPrefix .. " --stage " .. val, "Jump to " .. val)
		return
	elseif act == "run_alone" and cachedSnap and type(val) == "string" then
		sendToPane(cx, cachedSnap.config.commandPrefix .. "-" .. val, "Run " .. val)
		return
	elseif act == "claim_unit" and cachedSnap and type(val) == "string" then
		sendToPane(cx, cachedSnap.config.cliBin .. " team take --unit " .. val, "Claim " .. val)
		return
	elseif act == "team_sync" and cachedSnap then
		sendToPane(cx, cachedSnap.config.cliBin .. " team sync", "Team sync")
		return
	elseif act == "team_take" and cachedSnap and type(val) == "string" then
		local iid, dirty = string.match(val, "^([^|]+)|(.+)$")
		if iid and dirty == "1" then
			shared.confirmDirtyTakeId = iid
		elseif iid then
			sendToPane(cx, cachedSnap.config.cliBin .. " team take " .. iid, "Take " .. iid)
			return
		end
	elseif act == "team_take_confirm" and cachedSnap and type(val) == "string" then
		shared.confirmDirtyTakeId = nil
		sendToPane(cx, cachedSnap.config.cliBin .. " team take " .. val, "Take " .. val)
		return
	elseif act == "team_claim_portable" and cachedSnap and type(val) == "string" then
		local iid, uid = string.match(val, "^([^|]+)|(.+)$")
		if iid and uid then
			sendToPane(cx, cachedSnap.config.cliBin .. " team claim " .. iid .. " " .. uid, "Claim " .. uid)
			return
		end
	elseif act == "team_handoff" and cachedSnap and type(val) == "string" then
		cx:open(scheme .. "prompt-handoff/" .. val)
		return
	elseif act == "team_fork" and cachedSnap and type(val) == "string" then
		cx:open(scheme .. "prompt-fork/" .. val)
		return
	elseif act == "team_publish" and cachedSnap and type(val) == "string" then
		sendToPane(cx, cachedSnap.config.cliBin .. " team publish " .. val, "Publish " .. val)
		return
	elseif act == "team_archive" and cachedSnap and type(val) == "string" then
		sendToPane(cx, cachedSnap.config.cliBin .. " team archive " .. val, "Archive " .. val)
		return
	elseif act == "start_scope" and type(val) == "string" then
		cx:open(scheme .. "start-scope/" .. val)
		return
	elseif act == "start_run" then
		cx:open(scheme .. "start-run")
		return
	elseif act == "commands" then
		cx:open(scheme .. "commands")
		return
	elseif act == "bind_pane" then
		cx:open(scheme .. "bind-pane")
		return
	elseif act == "pick_intent" then
		cx:open(scheme .. "pick-intent")
		return
	elseif act == "prompt_redirect" then
		cx:open(scheme .. "prompt-redirect")
		return
	elseif act == "whiteboard" then
		cx:open(scheme .. "board")
		return
	elseif act == "configure" then
		cx:open(scheme .. "configure")
		return
	end

	publishSummary(cachedSnap)
	cx:render()
end

-- Chrome status widget (`tern-aidlc-ui/aidlc-run`)
tern.chrome.widget("aidlc-run", {
	name = "AI-DLC Run",
	description = "Current AI-DLC scope, stage, and open gate/ask indicator",
	icon = "sparkle",
	styles = { "text", "bar", "ring" },
	render = function()
		local s = tern.kv.get("aidlc_summary")
		local cmd = "plugin.tern-aidlc-ui.open-run"
		if type(s) ~= "table" or not s.ok then
			return { text = "AI-DLC · idle", tone = "muted", command = cmd }
		end
		local dKind = s.directiveKind
		local waiting = (dKind == "present-gate" or dKind == "ask" or dKind == "parked")
		local label = (s.scope ~= "" and s.scope or "run") .. " · " .. (s.currentStage ~= "" and s.currentStage or "ready")
		if dKind == "present-gate" then label = label .. " [?]" end
		local tone = dKind == "present-gate" and "error"
			or (waiting and "warn" or (s.workflowStatus == "Completed" and "ok" or "accent"))
		local val = (s.execCount and s.execCount > 0) and (s.doneCount / s.execCount) or 0
		local cardRows = {
			{ label = "Space", text = tostring(s.activeSpace or "default") },
			{ label = "Intent", text = tostring(s.activeIntentId or "none") },
			{ label = "Scope", text = tostring(s.scope or "none") .. " · " .. tostring(s.workflowStatus or "Idle") },
			{ label = "Directive", text = tostring(dKind or "none"), href = scheme .. "open" },
		}
		if type(s.teamSummary) == "table" and s.teamSummary.foundPortableIntents then
			table.insert(cardRows, {
				label = "Team Queue",
				text = tostring(s.teamSummary.activeIntentCount) .. " active · "
					.. tostring(s.teamSummary.needsDecisionCount) .. " decisions · "
					.. tostring(s.teamSummary.handoffCount) .. " handoffs",
				href = scheme .. "open-team",
			})
		end
		return {
			command = cmd,
			text = label,
			tone = tone,
			value = math.clamp(val, 0, 1),
			card = cardRows,
		}
	end,
})

-- Command lens for `aidlc*` terminal runs
tern.lens.define("aidlc-cli", {
	open = function(run)
		return { cmd = run.command or "", lines = {} }
	end,
	line = function(state, line)
		if #state.lines < 80 then
			table.insert(state.lines, line.text)
		end
	end,
	finish = function(state, status)
		state.exitCode = status
		reload(true)
	end,
	view = function(state)
		local ok = state.exitCode == nil or state.exitCode == 0
		local tone = state.exitCode == nil and "accent" or (ok and "ok" or "error")
		local statusText = state.exitCode == nil and "Running" or (ok and "OK" or ("Exit " .. tostring(state.exitCode)))
		local children = {
			u.row({ u.badge(statusText, tone), u.button("Open Run Control", { actions = { click = "open_run" } }) }),
		}
		if #state.lines > 0 then
			table.insert(children, u.code(table.concat(state.lines, "\n"), "text"))
		end
		return u.card({ u.span("AI-DLC CLI · ", "bold"), u.span(state.cmd, "muted") }, children)
	end,
	event = function(state, ev, cx)
		if ev.ev == "action" and ev.act == "open_run" then
			cx:open(scheme .. "open")
		end
	end,
})

tern.block.define("run", {
	font = "sans",
	mode = "screen",
	title = function()
		if cachedSnap and cachedSnap.activeIntentId then
			return "AI-DLC · " .. cachedSnap.activeIntentId
		end
		return "AI-DLC · Run Control"
	end,
	init = function(cx, args)
		if cx.cwd and cx.cwd ~= "" then cachedCwd = cx.cwd end
		if args and type(args[1]) == "string" and args[1] ~= "" then
			shared.intentOverride = args[1]
		end
		local state = { isTeamBlock = false }
		mounted[cx.pane] = { state = state, cx = cx }
		reload(true)
		startPoller()
		return state
	end,
	view = view,
	event = event,
})

tern.block.define("team", {
	font = "sans",
	mode = "screen",
	title = function()
		local c = cachedSnap and cachedSnap.teamWorkspace and cachedSnap.teamWorkspace.activeIntentCount or 0
		return c > 0 and ("AI-DLC · Team (" .. tostring(c) .. ")") or "AI-DLC · Team Workspace"
	end,
	init = function(cx)
		if cx.cwd and cx.cwd ~= "" then cachedCwd = cx.cwd end
		local state = { isTeamBlock = true }
		mounted[cx.pane] = { state = state, cx = cx }
		reload(true)
		startPoller()
		return state
	end,
	view = view,
	event = event,
})

tern.on("pane_exited", function(ev)
	mounted[ev.pane] = nil
end)

tern.on("unload", function()
	if pollTimer then
		pollTimer:cancel()
		pollTimer = nil
	end
end)
