--!nonstrict
-- Zero-port stdio JSON-Lines adapter driver using tern.process.spawn.
-- Protocol:
--   stdout lines: {"type":"snapshot","snapshot":{...}} OR {"type":"response","id":1,"ok":true,"result":{...}}
--   stdin  lines: {"id":1,"command":{...}}\n

local M = {}

local function splitCommandLine(cmdStr: string): { string }
	local argv = {}
	for tok in string.gmatch(cmdStr, "%S+") do
		table.insert(argv, tok)
	end
	return argv
end

function M.create(opts: { argv: { string }?, cmdLine: string?, cwd: string?, env: { [string]: string }? })
	local argv = opts.argv
	if (not argv or #argv == 0) and type(opts.cmdLine) == "string" then
		argv = splitCommandLine(opts.cmdLine)
	end
	local child = nil
	local pending = {}
	local reqSeq = 0
	local stopped = false
	local retryTimer = nil

	local driver = {
		id = "stdio",
	}

	function driver:start(onSnapshot, onError)
		stopped = false
		if not argv or #argv == 0 then
			onError("Stdio adapter command is empty")
			return
		end
		local function launch()
			if stopped then return end
			local okSpawn, handleOrErr = pcall(function()
				return tern.process.spawn(argv, {
					cwd = opts.cwd,
					env = opts.env,
					split = "lines",
					stdout = function(line)
						if stopped or type(line) ~= "string" or line == "" then return end
						local okDec, msg = pcall(tern.json.decode, line)
						if not okDec or type(msg) ~= "table" then return end
						if msg.type == "snapshot" and type(msg.snapshot) == "table" then
							onSnapshot(msg.snapshot)
						elseif msg.protocolVersion == "1.0" and type(msg.topology) == "table" then
							onSnapshot(msg)
						elseif msg.type == "response" and msg.id ~= nil then
							local cb = pending[msg.id]
							pending[msg.id] = nil
							if cb then
								cb(msg.ok == true, msg.result, msg.error)
							end
						elseif msg.type == "error" then
							onError(tostring(msg.error or "Adapter error"))
						end
					end,
					exit = function(res)
						child = nil
						for id, cb in pairs(pending) do
							pending[id] = nil
							cb(false, nil, "Adapter process exited")
						end
						if stopped then return end
						local reason = (res.stderr and res.stderr ~= "") and string.sub(res.stderr, 1, 180)
							or `Adapter process exited ({res.status})`
						onError(reason)
						if retryTimer then retryTimer:cancel() end
						retryTimer = tern.timer(2500, launch)
					end,
				})
			end)
			if not okSpawn then
				onError("Failed to start stdio adapter: " .. tostring(handleOrErr))
				if retryTimer then retryTimer:cancel() end
				retryTimer = tern.timer(3000, launch)
				return
			end
			child = handleOrErr
		end
		launch()
	end

	function driver:send(cmd, cb)
		if not child then
			if cb then cb(false, nil, "Adapter process not connected") end
			return
		end
		reqSeq += 1
		local id = reqSeq
		if cb then
			pending[id] = cb
		end
		local payload = tern.json.encode({ id = id, command = cmd }) .. "\n"
		local okWrite, err = pcall(function()
			child:write(payload)
		end)
		if not okWrite then
			pending[id] = nil
			if cb then cb(false, nil, tostring(err)) end
		end
	end

	function driver:stop()
		stopped = true
		if retryTimer then
			retryTimer:cancel()
			retryTimer = nil
		end
		if child then
			pcall(function() child:close_stdin() end)
			pcall(function() child:kill("terminate") end)
			child = nil
		end
		pending = {}
	end

	return driver
end

return M
