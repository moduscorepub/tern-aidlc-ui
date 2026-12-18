--!nonstrict
-- Lossless Markdown `*-questions.md` parser and `[Answer]:` patcher for AI-DLC 1.0.55.
-- Supports both canonical lettered options (`A. ...`, `B. ...`, `X. Other (please specify)`)
-- and checkbox options (`- [ ] ...`). Preserves every untouched line, blank line,
-- comment, and code fence byte-for-byte.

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
	key: string,
	label: string,
	lineIndex: number,
	checked: boolean,
	isCheckbox: boolean,
	isOther: boolean,
}

export type ParsedQuestion = {
	id: string,
	number: string,
	title: string,
	prompt: string,
	headingLine: number,
	answerLine: number?,
	answerValue: string,
	options: { ParsedOption },
	selectedKeys: { string },
	resolved: boolean,
}

local function matchQuestionHeading(line: string): (string?, string?)
	-- Matches `## Q1: Title`, `### Q1. Title`, `## Question 1: Title`, `### 1. Title`
	local num, title = string.match(line, "^##+%s+[Qq]uestion%s+(%d+)[:.)%-]?%s*(.*)$")
	if num then return num, title end
	num, title = string.match(line, "^##+%s+[Qq](%d+)[:.)%-]?%s*(.*)$")
	if num then return num, title end
	num, title = string.match(line, "^##+%s+(%d+)[.):]%s+(.+)$")
	if num then return num, title end
	return nil, nil
end

local function matchOptionLine(line: string): (string?, string?, boolean, boolean)
	-- 1. Checkbox bullet: `- [ ] A. Label` or `- [x] Label`
	local mark, rest = string.match(line, "^%s*%-%s*%[([ xX])%]%s*(.+)$")
	if mark and rest then
		local letter, after = string.match(rest, "^%*?%*?([A-Za-z])%*?%*?[:.)]%s+(.+)$")
		if letter and after then
			return string.upper(letter), trim(after), (mark == "x" or mark == "X"), true
		end
		return nil, trim(rest), (mark == "x" or mark == "X"), true
	end
	-- 2. Canonical lettered option: `A. Label`, `- A. Label`, `**A)** Label`, `X. Other (please specify)`
	local letter, label = string.match(line, "^%s*%-?%s*%*?%*?([A-Za-z])%*?%*?[.)]%s+(.+)$")
	if letter and label then
		return string.upper(letter), trim(label), false, false
	end
	letter, label = string.match(line, "^%s*%-?%s*%*?%*?([A-Za-z])%*?%*?:%s+(.+)$")
	if letter and label then
		return string.upper(letter), trim(label), false, false
	end
	return nil, nil, false, false
end

local function isOtherLabel(key: string, label: string): boolean
	local lower = string.lower(label)
	return key == "X" or string.find(lower, "other", 1, true) ~= nil
end

function M.parseQuestions(src: string): { ParsedQuestion }
	local lines = splitLines(src)
	local questions: { ParsedQuestion } = {}
	local current: ParsedQuestion? = nil
	local inFence = false

	for idx, line in ipairs(lines) do
		if string.match(line, "^```") then
			inFence = not inFence
			continue
		end
		if inFence then continue end

		local qNum, qTitle = matchQuestionHeading(line)
		if qNum then
			local cleanTitle = trim(qTitle or "")
			if cleanTitle == "" then cleanTitle = "Question " .. qNum end
			current = {
				id = "q" .. qNum,
				number = qNum,
				title = cleanTitle,
				prompt = "",
				headingLine = idx,
				answerLine = nil,
				answerValue = "",
				options = {},
				selectedKeys = {},
				resolved = false,
			}
			table.insert(questions, current)
		elseif current then
			if string.match(line, "^#%s+") then
				current = nil
			else
				local ans = string.match(line, "^%s*%*?%*?%[Answer%]%*?%*?:%s*(.*)$")
				if ans ~= nil then
					current.answerLine = idx
					current.answerValue = trim(ans)
				else
					local key, label, checked, isCheckbox = matchOptionLine(line)
					if label then
						local optIdx = #current.options + 1
						local optKey = key or string.char(64 + math.min(optIdx, 26))
						local optId = current.id .. "_" .. optKey
						table.insert(current.options, {
							id = optId,
							key = optKey,
							label = label,
							lineIndex = idx,
							checked = checked,
							isCheckbox = isCheckbox,
							isOther = isOtherLabel(optKey, label),
						})
						if checked then
							table.insert(current.selectedKeys, optKey)
						end
					elseif #current.options == 0 and current.answerLine == nil then
						local t = trim(line)
						if t ~= "" and not string.match(t, "^<!%-%-") and not string.match(t, "^%-%-%-") then
							current.prompt = current.prompt == "" and t or (current.prompt .. " " .. t)
						end
					end
				end
			end
		end
	end

	for _, q in ipairs(questions) do
		if q.answerValue ~= "" and #q.selectedKeys == 0 then
			local leadKey = string.match(q.answerValue, "^([A-Za-z])%s*[:.)%-]?")
			local upperLead = leadKey and string.upper(leadKey) or nil
			for _, opt in ipairs(q.options) do
				if (upperLead and opt.key == upperLead and (#q.answerValue == 1 or string.sub(q.answerValue, 2, 2):match("[%s:.)%-]")))
					or opt.label == q.answerValue then
					table.insert(q.selectedKeys, opt.key)
					opt.checked = true
				end
			end
		end
		q.resolved = (q.answerValue ~= "") or (#q.selectedKeys > 0)
		if q.prompt == "" then
			q.prompt = q.title
		end
	end

	return questions
end

-- Patch a single question's `[Answer]:` line (and checkboxes if checkbox format is used).
-- `optionKey` may be `"A"`, `"B"`, `"X"`, etc.; `customText` is appended when choosing Other or free-form.
function M.patchAnswer(
	src: string,
	questionId: string,
	optionKey: string?,
	customText: string?
): (string?, string?)
	local lines, eol = splitLines(src)
	local questions = M.parseQuestions(src)
	local target: ParsedQuestion? = nil
	for _, q in ipairs(questions) do
		if q.id == questionId then
			target = q
			break
		end
	end
	if not target then
		return nil, "Question not found: " .. tostring(questionId)
	end

	local chosenOpt: ParsedOption? = nil
	local wantKey = optionKey and string.upper(optionKey) or nil
	for _, opt in ipairs(target.options) do
		local isSelected = (wantKey ~= nil and opt.key == wantKey)
		if isSelected then
			chosenOpt = opt
		end
		if opt.isCheckbox then
			local line = lines[opt.lineIndex]
			if line then
				lines[opt.lineIndex] = string.gsub(line, "^(%s*%-%s*%[)[ xX](%])", "%1" .. (isSelected and "x" or " ") .. "%2", 1)
			end
		end
	end

	local answerText = ""
	local cleanCustom = customText and trim(customText) or ""
	if chosenOpt then
		if chosenOpt.isOther and cleanCustom ~= "" then
			answerText = chosenOpt.key .. " - " .. cleanCustom
		elseif cleanCustom ~= "" then
			answerText = chosenOpt.key .. " - " .. cleanCustom
		else
			answerText = chosenOpt.key .. " - " .. chosenOpt.label
		end
	elseif cleanCustom ~= "" then
		answerText = cleanCustom
	end

	if target.answerLine and lines[target.answerLine] then
		local existing = lines[target.answerLine]
		local prefix = string.match(existing, "^(%s*%*?%*?%[Answer%]%*?%*?:)") or "[Answer]:"
		lines[target.answerLine] = answerText ~= "" and (prefix .. " " .. answerText) or prefix
	else
		local insertAt = target.headingLine + 1
		if #target.options > 0 then
			insertAt = target.options[#target.options].lineIndex + 1
		end
		table.insert(lines, insertAt, answerText ~= "" and ("[Answer]: " .. answerText) or "[Answer]:")
	end

	return table.concat(lines, eol), nil
end

return M
