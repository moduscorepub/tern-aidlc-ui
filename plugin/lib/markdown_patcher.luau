--!nonstrict
-- Lossless Markdown question / [Answer]: parser and patcher.
-- Preserves every untouched line, comment, blank line, and code fence bit-for-bit.

local M = {}

local function splitLines(src: string): ({ string }, string)
	local eol = string.find(src, "\r\n", 1, true) and "\r\n" or "\n"
	local normalized = string.gsub(src, "\r\n", "\n")
	local lines = {}
	local pos = 1
	local len = #normalized
	while pos <= len do
		local nl = string.find(normalized, "\n", pos, true)
		if nl then
			table.insert(lines, string.sub(normalized, pos, nl - 1))
			pos = nl + 1
		else
			table.insert(lines, string.sub(normalized, pos))
			pos = len + 1
		end
	end
	if string.sub(normalized, -1) == "\n" then
		table.insert(lines, "")
	end
	return lines, eol
end

local function trim(s: string): string
	return (string.gsub(string.gsub(s, "^%s+", ""), "%s+$", ""))
end

export type ParsedOption = {
	id: string,
	label: string,
	lineIndex: number,
	checked: boolean,
}

export type ParsedQuestion = {
	id: string,
	title: string,
	prompt: string,
	headingLine: number,
	answerLine: number?,
	answerValue: string,
	options: { ParsedOption },
	selectedIds: { string },
	resolved: boolean,
}

function M.parseQuestions(src: string, opts: {
	questionHeading: string?,
	optionBullet: string?,
	answerMarker: string?,
}?): { ParsedQuestion }
	local cfg = opts or {}
	local qPat = cfg.questionHeading or "^##+%s+Q(%d+)[:.]%s*(.+)$"
	local optPat = cfg.optionBullet or "^%-%s*%[([ xX])%]%s*(.+)$"
	local ansPat = cfg.answerMarker or "^%[Answer%]:%s*(.*)$"

	local lines = splitLines(src)
	local questions = {}
	local current = nil
	local inFence = false

	for idx, line in ipairs(lines) do
		if string.match(line, "^```") then
			inFence = not inFence
			continue
		end
		if inFence then continue end

		local qNum, qTitle = string.match(line, qPat)
		if qNum and qTitle then
			current = {
				id = "q" .. qNum,
				title = trim(qTitle),
				prompt = "",
				headingLine = idx,
				answerLine = nil,
				answerValue = "",
				options = {},
				selectedIds = {},
				resolved = false,
			}
			table.insert(questions, current)
		elseif current then
			-- Stop absorbing if a top-level heading starts
			if string.match(line, "^#%s+") then
				current = nil
			else
				local ans = string.match(line, ansPat)
				if ans ~= nil then
					current.answerLine = idx
					current.answerValue = trim(ans)
				else
					local mark, label = string.match(line, optPat)
					if mark and label then
						local optIdx = #current.options + 1
						local optId = current.id .. "_opt" .. tostring(optIdx)
						local checked = (mark == "x" or mark == "X")
						table.insert(current.options, {
							id = optId,
							label = trim(label),
							lineIndex = idx,
							checked = checked,
						})
						if checked then
							table.insert(current.selectedIds, optId)
						end
					elseif #current.options == 0 and current.answerLine == nil then
						local t = trim(line)
						if t ~= "" and not string.match(t, "^<!%-%-") then
							if current.prompt == "" then
								current.prompt = t
							else
								current.prompt = current.prompt .. " " .. t
							end
						end
					end
				end
			end
		end
	end

	for _, q in ipairs(questions) do
		if #q.selectedIds == 0 and q.answerValue ~= "" then
			for _, opt in ipairs(q.options) do
				if opt.label == q.answerValue then
					table.insert(q.selectedIds, opt.id)
				end
			end
		end
		q.resolved = (#q.selectedIds > 0) or (q.answerValue ~= "")
		if q.prompt == "" then
			q.prompt = q.title
		end
	end

	return questions
end

function M.patchAnswer(
	src: string,
	questionId: string,
	selectedIds: { string },
	customText: string?,
	opts: {
		questionHeading: string?,
		optionBullet: string?,
		answerMarker: string?,
	}?
): (string?, string?)
	local lines, eol = splitLines(src)
	local questions = M.parseQuestions(src, opts)
	local target = nil
	for _, q in ipairs(questions) do
		if q.id == questionId then
			target = q
			break
		end
	end
	if not target then
		return nil, "Question not found: " .. tostring(questionId)
	end

	local selectedSet = {}
	for _, sid in ipairs(selectedIds) do
		selectedSet[sid] = true
	end

	local chosenLabels = {}
	for _, opt in ipairs(target.options) do
		local isSelected = selectedSet[opt.id] == true
		if isSelected then
			table.insert(chosenLabels, opt.label)
		end
		local mark = isSelected and "x" or " "
		lines[opt.lineIndex] = string.gsub(lines[opt.lineIndex], "^(%-%s*%[)[ xX](%])", "%1" .. mark .. "%2", 1)
	end

	local answerStr = table.concat(chosenLabels, "; ")
	if customText and trim(customText) ~= "" then
		answerStr = answerStr == "" and trim(customText) or (answerStr .. " | " .. trim(customText))
	end

	if target.answerLine then
		lines[target.answerLine] = "[Answer]: " .. answerStr
	else
		local insertAt = target.headingLine + 1
		if #target.options > 0 then
			insertAt = target.options[#target.options].lineIndex + 1
		end
		table.insert(lines, insertAt, "[Answer]: " .. answerStr)
	end

	return table.concat(lines, eol), nil
end

return M
