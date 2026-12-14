--!nonstrict
-- Local HTTP/NDJSON streaming adapter driver.
-- Streams CanonicalSnapshot lines from GET /v1/aidlc/stream?format=ndjson
-- Dispatches AidlcCommand envelopes to POST /v1/aidlc/command

local M = {}

function M.create(opts: { baseUrl: string })
	local base = string.gsub(opts.baseUrl or "http://127.0.0.1:4320", "/+$", "")
	local epoch = 0
	local retryTimer = nil
	local stopped = false
	local currentSpaceId: string? = nil

	local driver = {
		id = "http",
	}

	function driver:start(onSnapshot, onError)
		stopped = false
		local function connect()
			if stopped then return end
			epoch += 1
			local token = epoch
			local buffer = ""
			local watchdog = nil

			local function offline(msg)
				if token ~= epoch or stopped then return end
				epoch += 1
				if watchdog then watchdog:cancel() end
				onError(msg)
				if retryTimer then retryTimer:cancel() end
				retryTimer = tern.timer(2500, connect)
			end

			local function arm()
				if watchdog then watchdog:cancel() end
				watchdog = tern.timer(12000, function()
					offline("No adapter stream heartbeat for 12s")
				end)
			end
			arm()

			local query = currentSpaceId and ("&space=" .. currentSpaceId) or ""
			tern.fetch(`{base}/v1/aidlc/stream?format=ndjson{query}`, {
				timeout_ms = 3600000,
				stream = function(chunk, head)
					if token ~= epoch or stopped or head.status ~= 200 then
						return false
					end
					buffer ..= chunk
					local nl = string.find(buffer, "\n", 1, true)
					while nl do
						local line = string.sub(buffer, 1, nl - 1)
						buffer = string.sub(buffer, nl + 1)
						if line ~= "" then
							local ok, msg = pcall(tern.json.decode, line)
							if not ok or type(msg) ~= "table" then
								offline("Adapter emitted invalid JSON frame")
								return false
							end
							local snap = (msg.type == "snapshot" and msg.snapshot) or msg
							if type(snap) ~= "table" or snap.protocolVersion ~= "1.0" or type(snap.topology) ~= "table" then
								offline("Adapter emitted incompatible Protocol v1 frame")
								return false
							end
							arm()
							onSnapshot(snap)
						end
						nl = string.find(buffer, "\n", 1, true)
					end
					if #buffer > 16 * 1024 * 1024 then return false end
				end,
			}, function(res)
				if token ~= epoch or stopped then return end
				if res.timed_out then
					connect()
				else
					offline(res.error or `HTTP stream closed ({res.status})`)
				end
			end)
		end
		connect()
	end

	function driver:send(cmd, cb)
		if cmd.cmd == "select_space" and type(cmd.spaceId) == "string" then
			currentSpaceId = cmd.spaceId
		end
		tern.fetch(base .. "/v1/aidlc/command", {
			method = "POST",
			headers = { ["Content-Type"] = "application/json" },
			body = tern.json.encode(cmd),
			timeout_ms = 8000,
		}, function(res)
			local okDec, body = pcall(tern.json.decode, res.body or "")
			if res.status == 200 and okDec and type(body) == "table" and body.ok == true then
				if cb then cb(true, body.result, nil) end
			else
				local err = res.error or (type(body) == "table" and body.error) or `HTTP {res.status}`
				if cb then cb(false, nil, tostring(err)) end
			end
		end)
	end

	function driver:stop()
		stopped = true
		epoch += 1
		if retryTimer then
			retryTimer:cancel()
			retryTimer = nil
		end
	end

	return driver
end

return M
