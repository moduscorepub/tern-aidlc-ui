--!nonstrict
-- Pure-Luau mechanical drift matcher shared by host.luau and window.luau.
-- Precedence (highest wins):
--   1. ignoredGeneratedPaths -> ALLOW (zero false-positive drift fatigue)
--   2. forbiddenPaths        -> BOUNDARY_BREACH (compiled from Read-Only / Forbidden fences)
--   3. watchedContracts      -> CONTRACT_DRIFT (when content hash diverges from lock manifest)
--   4. allowedPaths          -> SCOPE_CREEP_DRIFT (if non-empty and path outside allowed set)

local M = {}

local function normalizePath(path: string): string
	local s = string.gsub(path, "\\", "/")
	s = string.gsub(s, "^%./+", "")
	s = string.gsub(s, "/+", "/")
	return s
end

-- Convert a POSIX glob (*, **, ?, **) into a Lua pattern.
function M.globToPattern(glob: string): string
	local g = normalizePath(glob)
	local out = { "^" }
	local i = 1
	local len = #g
	while i <= len do
		local ch = string.sub(g, i, i)
		if ch == "*" then
			if string.sub(g, i + 1, i + 1) == "*" then
				if string.sub(g, i + 2, i + 2) == "/" then
					table.insert(out, ".*")
					i += 3
				else
					table.insert(out, ".*")
					i += 2
				end
			else
				table.insert(out, "[^/]*")
				i += 1
			end
		elseif ch == "?" then
			table.insert(out, "[^/]")
			i += 1
		elseif string.find("^$()%.[]+-", ch, 1, true) then
			table.insert(out, "%" .. ch)
			i += 1
		else
			table.insert(out, ch)
			i += 1
		end
	end
	table.insert(out, "$")
	return table.concat(out)
end

function M.matchesAny(path: string, globs: { string }?): string?
	if type(globs) ~= "table" or #globs == 0 then
		return nil
	end
	local norm = normalizePath(path)
	for _, glob in ipairs(globs) do
		if type(glob) == "string" and glob ~= "" then
			local pat = M.globToPattern(glob)
			if string.match(norm, pat) ~= nil then
				return glob
			end
		end
	end
	return nil
end

export type DriftCheckResult = {
	clean: boolean,
	checkedCount: number,
	ignoredCount: number,
	breaches: { { kind: string, path: string, matchedRule: string } },
}

function M.evaluatePaths(
	paths: { string },
	envelope: {
		allowedPaths: { string }?,
		forbiddenPaths: { string }?,
		watchedContracts: { string }?,
		ignoredGeneratedPaths: { string }?,
		contractHashes: { [string]: string }?,
	},
	readHashFn: ((path: string) -> string?)?
): DriftCheckResult
	local breaches = {}
	local checked, ignored = 0, 0
	for _, rawPath in ipairs(paths) do
		local path = normalizePath(rawPath)
		if M.matchesAny(path, envelope.ignoredGeneratedPaths) then
			ignored += 1
		else
			checked += 1
			local forbidden = M.matchesAny(path, envelope.forbiddenPaths)
			if forbidden then
				table.insert(breaches, {
					kind = "boundary_breach",
					path = path,
					matchedRule = forbidden,
				})
			else
				local contractRule = M.matchesAny(path, envelope.watchedContracts)
				if contractRule and readHashFn and type(envelope.contractHashes) == "table" then
					local expected = envelope.contractHashes[path]
					local actual = readHashFn(path)
					if expected and actual and expected ~= actual then
						table.insert(breaches, {
							kind = "contract_drift",
							path = path,
							matchedRule = contractRule,
						})
					end
				end
				if type(envelope.allowedPaths) == "table" and #envelope.allowedPaths > 0 then
					if not M.matchesAny(path, envelope.allowedPaths) then
						table.insert(breaches, {
							kind = "boundary_breach",
							path = path,
							matchedRule = "outside allowedPaths",
						})
					end
				end
			end
		end
	end
	return {
		clean = #breaches == 0,
		checkedCount = checked,
		ignoredCount = ignored,
		breaches = breaches,
	}
end

return M
