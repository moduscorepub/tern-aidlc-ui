--!nonstrict
-- Workspace & root configuration for AI-DLC 1.0.55 Run Control.
-- Zero hardcoded organization paths or host names.
-- Defaults to `aidlcx` root dir and `/aidlcx` command prefix, configurable via:
--   1. Environment variables: TERN_AIDLC_WORKSPACE, TERN_AIDLC_ROOT, TERN_AIDLC_PREFIX, TERN_AIDLC_CLI
--   2. Optional `.tern-aidlc.json` at the workspace root
--   3. Persistent `tern.kv.get("aidlc_config")` overrides

local M = {}

local MAX_CONFIG_BYTES = 16384

local function trim(s: string?): string
	if type(s) ~= "string" then return "" end
	return (string.gsub(string.gsub(s, "^%s+", ""), "%s+$", ""))
end

local function cleanPath(p: string): string
	if p == "/" then return "/" end
	return (string.gsub(p, "/+$", ""))
end

local function joinPath(a: string, b: string): string
	if b == "" then return a end
	if string.sub(b, 1, 1) == "/" then return cleanPath(b) end
	if a == "" or a == "/" then return "/" .. b end
	return cleanPath(a) .. "/" .. b
end

local function parentDir(p: string): string?
	local c = cleanPath(p)
	if c == "" or c == "/" then return nil end
	local parent = string.match(c, "^(.+)/[^/]+$")
	if not parent or parent == "" then return "/" end
	return parent
end

local function readJson(path: string): any
	if not tern.fs.exists(path) then return nil end
	local ok, raw = pcall(tern.fs.read, path, MAX_CONFIG_BYTES)
	if not ok or type(raw) ~= "string" then return nil end
	local dok, parsed = pcall(tern.json.decode, raw)
	return dok and type(parsed) == "table" and parsed or nil
end

local function isAidlcRoot(dir: string, rootName: string): boolean
	local root = joinPath(dir, rootName)
	if not tern.fs.exists(root) then return false end
	return tern.fs.exists(joinPath(root, "spaces"))
		or tern.fs.exists(joinPath(root, "active-space"))
		or tern.fs.exists(joinPath(root, "scopes"))
end

-- Walk upward from `startDir` looking for an existing workspace root containing `rootName` or `.tern-aidlc.json`.
local function discoverWorkspace(startDir: string?, preferredRoot: string?): (string, string)
	local candidates = {}
	if preferredRoot and preferredRoot ~= "" then
		table.insert(candidates, preferredRoot)
	end
	if preferredRoot ~= "aidlcx" then table.insert(candidates, "aidlcx") end
	if preferredRoot ~= "aidlc" then table.insert(candidates, "aidlc") end

	local cur = trim(startDir)
	if cur ~= "" then
		cur = cleanPath(cur)
		for _ = 1, 10 do
			local cfgFile = readJson(joinPath(cur, ".tern-aidlc.json"))
			if cfgFile and type(cfgFile.rootDir) == "string" and trim(cfgFile.rootDir) ~= "" then
				return cur, trim(cfgFile.rootDir)
			end
			for _, rootName in ipairs(candidates) do
				if isAidlcRoot(cur, rootName) then
					return cur, rootName
				end
			end
			local up = parentDir(cur)
			if not up or up == cur then break end
			cur = up
		end
	end

	local fallbackWs = trim(startDir)
	if fallbackWs == "" then
		fallbackWs = cleanPath(tern.plugin.dir .. "/..")
	end
	return cleanPath(fallbackWs), (preferredRoot and preferredRoot ~= "" and preferredRoot or "aidlcx")
end

export type ResolvedConfig = {
	workspace: string,
	rootDir: string,
	rootPath: string,
	commandPrefix: string,
	cliBin: string,
}

function M.resolve(cwdHint: string?): ResolvedConfig
	local kv = tern.kv.get("aidlc_config")
	if type(kv) ~= "table" then kv = {} end

	local envWs = trim(tern.getenv("TERN_AIDLC_WORKSPACE"))
	local envRoot = trim(tern.getenv("TERN_AIDLC_ROOT"))
	local envPrefix = trim(tern.getenv("TERN_AIDLC_PREFIX"))
	local envCli = trim(tern.getenv("TERN_AIDLC_CLI"))

	local startDir = envWs ~= "" and envWs
		or (type(kv.workspace) == "string" and trim(kv.workspace) ~= "" and trim(kv.workspace))
		or trim(cwdHint)

	local preferredRoot = envRoot ~= "" and envRoot
		or (type(kv.rootDir) == "string" and trim(kv.rootDir) ~= "" and trim(kv.rootDir))
		or nil

	local workspace, detectedRoot = discoverWorkspace(startDir, preferredRoot)
	local fileCfg = readJson(joinPath(workspace, ".tern-aidlc.json")) or {}

	local rootDir = envRoot ~= "" and envRoot
		or (type(kv.rootDir) == "string" and trim(kv.rootDir) ~= "" and trim(kv.rootDir))
		or (type(fileCfg.rootDir) == "string" and trim(fileCfg.rootDir) ~= "" and trim(fileCfg.rootDir))
		or detectedRoot

	local defaultPrefix = "/" .. rootDir
	local commandPrefix = envPrefix ~= "" and envPrefix
		or (type(kv.commandPrefix) == "string" and trim(kv.commandPrefix) ~= "" and trim(kv.commandPrefix))
		or (type(fileCfg.commandPrefix) == "string" and trim(fileCfg.commandPrefix) ~= "" and trim(fileCfg.commandPrefix))
		or defaultPrefix
	if string.sub(commandPrefix, 1, 1) ~= "/" then
		commandPrefix = "/" .. commandPrefix
	end

	local cliBin = envCli ~= "" and envCli
		or (type(kv.cliBin) == "string" and trim(kv.cliBin) ~= "" and trim(kv.cliBin))
		or (type(fileCfg.cliBin) == "string" and trim(fileCfg.cliBin) ~= "" and trim(fileCfg.cliBin))
		or rootDir

	return {
		workspace = workspace,
		rootDir = rootDir,
		rootPath = joinPath(workspace, rootDir),
		commandPrefix = commandPrefix,
		cliBin = cliBin,
	}
end

function M.joinPath(a: string, b: string): string
	return joinPath(a, b)
end

return M
