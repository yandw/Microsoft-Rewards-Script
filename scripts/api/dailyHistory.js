// Aggregates per-day, per-account earned points by replaying the bot's log files
// (logs/YYYY-MM-DD.log, written by src/logging/Logger.ts with 90-day retention)
// through the same parser the live API uses. Run summaries come from the
// ACCOUNT-END / RUN-END lines; a file may contain several runs in one day.
import fs from 'node:fs'
import path from 'node:path'
import { parseLogLine, createRunState, applyLogToRunState, summarizeRunState } from './logParser.js'

const DAY_FILE_RE = /^\d{4}-\d{2}-\d{2}\.log$/

function toRunRecord(state, runEndEntry) {
    const summary = summarizeRunState(state)
    // Parallel bot processes append to the same day file, so live (non-final)
    // point lines can belong to another process's run. Finished runs therefore
    // only list accounts that reached ACCOUNT-END / a failure marker; live-only
    // accounts are kept just for unfinished trailing runs.
    const accounts = (
        runEndEntry ? summary.accounts.filter(a => a.success != null || a.collectedPoints != null) : summary.accounts
    ).map(a => ({
        email: a.email,
        collected: a.collectedPoints ?? a.live?.gained ?? 0,
        finalPoints: a.finalPoints ?? a.live?.balance ?? null,
        success: a.success
    }))
    return {
        finishedAt: runEndEntry?.ts ?? summary.live.updatedAt ?? null,
        finished: summary.finished === true,
        success: runEndEntry ? runEndEntry.message.startsWith('全部账户完成') : null,
        collected: summary.collected ?? 0,
        runtimeMinutes: summary.totals?.runtimeMinutes ?? null,
        accounts
    }
}

// File lines carry a `YYYY-MM-DD HH:mm:ss.SSS` local-time prefix (Logger.ts)
// before the console envelope `[…] [user] [LEVEL] …` that LINE_RE anchors on.
const FILE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d+) (.*)$/

function processLogFile(filePath) {
    const lines = fs.readFileSync(filePath, 'utf8').split('\n')
    let state = createRunState()
    const runs = []
    for (const line of lines) {
        if (!line.trim()) continue
        const prefix = line.match(FILE_PREFIX_RE)
        const entry = parseLogLine(prefix ? prefix[2] : line, 'logfile')
        if (prefix) entry.ts = prefix[1]
        if (applyLogToRunState(state, entry) === 'run-end') {
            runs.push(toRunRecord(state, entry))
            state = createRunState()
        }
    }
    // Trailing run that never reached RUN-END (e.g. killed or split across midnight)
    if (state.order.length > 0 && !state.finished) {
        runs.push(toRunRecord(state, null))
    }
    return runs
}

export function buildDailyHistory(logsDir, days = 30, { maxDays = 90 } = {}) {
    const limit = Math.max(1, Math.min(Number(days) || 30, maxDays))

    let names
    try {
        names = fs.readdirSync(logsDir)
    } catch (err) {
        return {
            dir: logsDir,
            requestedDays: limit,
            days: [],
            total: 0,
            note: err.code === 'ENOENT' ? 'logs directory not found' : `failed to read logs directory: ${err.message}`
        }
    }

    const files = names
        .filter(name => DAY_FILE_RE.test(name))
        .sort((a, b) => b.localeCompare(a))
        .slice(0, limit)

    let total = 0
    const dayList = []
    for (const name of files) {
        const date = name.slice(0, 10)
        let runs = []
        let note = null
        try {
            runs = processLogFile(path.join(logsDir, name))
        } catch (err) {
            note = `failed to read: ${err.message}`
        }
        const collected = runs.reduce((sum, r) => sum + (Number(r.collected) || 0), 0)
        total += collected
        dayList.push({ date, collected, runs, ...(note ? { note } : {}) })
    }

    return { dir: logsDir, requestedDays: limit, days: dayList, total }
}
