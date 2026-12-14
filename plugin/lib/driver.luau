--!nonstrict
-- Uniform AdapterDriver resolver.
-- Resolves Pure-Luau Declarative (zero runtime/ports), zero-port stdio pipe, or HTTP/NDJSON
-- without leaking any engine specifics into host.luau.

local Declarative = require("./declarative_adapter")
local Stdio = require("./stdio_driver")
local Http = require("./http_driver")

local M = {}

function M.resolve(cwd: string?)
	local mode = tern.getenv("TERN_AIDLC_MODE")
	local stdioCmd = tern.getenv("TERN_AIDLC_STDIO_CMD")
	local httpUrl = tern.getenv("TERN_AIDLC_URL")
	local workspace = tern.getenv("TERN_AIDLC_WORKSPACE") or cwd or tern.plugin.dir

	if mode == "stdio" or (not mode and stdioCmd and stdioCmd ~= "") then
		return Stdio.create({
			cmdLine = stdioCmd or "",
			cwd = workspace,
		})
	end

	if mode == "http" or (not mode and httpUrl and httpUrl ~= "") then
		return Http.create({
			baseUrl = httpUrl or "http://127.0.0.1:4320",
		})
	end

	return Declarative.create({
		workspace = workspace,
		mappingPath = tern.getenv("TERN_AIDLC_MAPPING"),
		readOnlyOverride = tern.getenv("TERN_AIDLC_READ_ONLY") == "1",
	})
end

return M
