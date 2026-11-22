import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildDailyHistory } from './dailyHistory.js'

// File lines as written by src/logging/Logger.ts: a local-time prefix followed
// by the same envelope the live stdout parser expects.
function fileLine(ts, user, title, message, level = 'INFO', platform = 'MAIN') {
    return `${ts} [${ts}] [${user}] [${level}] ${platform} [${title}] ${message}`
}

function writeDay(dir, date, lines) {
    fs.writeFileSync(path.join(dir, `${date}.log`), lines.join('\n') + '\n', 'utf8')
}

function runOneAccount(user, email, gained, balanceBefore, ts, { failed = false } = {}) {
    return [
        fileLine(ts, user, 'RUN-START', `启动微软奖励脚本 | v4.3.6 | 账户数: 1 | 集群数: 1`),
        fileLine(ts, user, 'ACCOUNT-START', `开始处理账户: ${email} | geoLocale: CN | locale: zh-CN`),
        failed
            ? fileLine(
                  ts,
                  user,
                  'ACCOUNT-END',
                  `账户存在失败活动: ${email} | 获得积分=${gained} | 原余额=${balanceBefore} | 现余额=${balanceBefore + gained} | 持续秒数=60.0`
              )
            : fileLine(
                  ts,
                  user,
                  'ACCOUNT-END',
                  `账户完成: ${email} | 获得积分=${gained} | 原余额=${balanceBefore} | 现余额=${balanceBefore + gained} | 持续秒数=60.0`
              ),
        failed
            ? fileLine(
                  ts,
                  user,
                  'RUN-END',
                  `账户处理结束，存在失败活动 | 处理账户数=1 | 获得积分=${gained} | 原余额=${balanceBefore} | 现余额=${balanceBefore + gained} | 运行分钟数=1.0`
              )
            : fileLine(
                  ts,
                  user,
                  'RUN-END',
                  `全部账户完成 | 处理账户数=1 | 获得积分=${gained} | 原余额=${balanceBefore} | 现余额=${balanceBefore + gained} | 运行分钟数=1.0`
              )
    ]
}

test('aggregates per-account collected points for several runs in one day file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-history-'))
    try {
        writeDay(dir, '2026-11-22', [
            ...runOneAccount('alpha', 'alpha@example.com', 270, 0, '2026-11-22 17:40:29.284'),
            ...runOneAccount('beta', 'beta@example.com', 15, 100, '2026-11-22 18:58:24.750', { failed: true })
        ])

        const result = buildDailyHistory(dir, 7)

        assert.equal(result.days.length, 1)
        assert.equal(result.total, 285)
        const day = result.days[0]
        assert.equal(day.date, '2026-11-22')
        assert.equal(day.collected, 285)
        assert.equal(day.runs.length, 2)

        const [first, second] = day.runs
        assert.equal(first.collected, 270)
        assert.equal(first.success, true)
        assert.equal(first.finished, true)
        assert.equal(first.finishedAt, '2026-11-22 17:40:29.284')
        assert.deepEqual(first.accounts, [
            { email: 'alpha@example.com', collected: 270, finalPoints: 270, success: true }
        ])

        assert.equal(second.collected, 15)
        assert.equal(second.success, false)
        assert.deepEqual(second.accounts, [
            { email: 'beta@example.com', collected: 15, finalPoints: 115, success: false }
        ])
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('finished runs only attribute accounts that reached ACCOUNT-END when runs interleave', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-history-'))
    try {
        // Simulates two parallel bot processes appending to one day file: beta's
        // live gains land between alpha's start and its ACCOUNT-END.
        writeDay(dir, '2026-11-22', [
            fileLine(
                '2026-11-22 10:00:00.000',
                'alpha',
                'RUN-START',
                `启动微软奖励脚本 | v4.3.6 | 账户数: 1 | 集群数: 1`
            ),
            fileLine(
                '2026-11-22 10:01:00.000',
                'alpha',
                'ACCOUNT-START',
                '开始处理账户: alpha@example.com | geoLocale: CN | locale: zh-CN'
            ),
            fileLine(
                '2026-11-22 10:02:00.000',
                'beta',
                'RUN-START',
                `启动微软奖励脚本 | v4.3.6 | 账户数: 1 | 集群数: 1`
            ),
            fileLine(
                '2026-11-22 10:03:00.000',
                'beta',
                'ACCOUNT-START',
                '开始处理账户: beta@example.com | geoLocale: CN | locale: zh-CN'
            ),
            fileLine(
                '2026-11-22 10:04:00.000',
                'beta',
                'DAILY-CHECK-IN',
                '每日签到完成 | pointsGained=50 | currentBalance=50'
            ),
            fileLine(
                '2026-11-22 11:00:00.000',
                'alpha',
                'ACCOUNT-END',
                '账户完成: alpha@example.com | 获得积分=270 | 原余额=0 | 现余额=270 | 持续秒数=3540.0'
            ),
            fileLine(
                '2026-11-22 11:00:00.500',
                'alpha',
                'RUN-END',
                '全部账户完成 | 处理账户数=1 | 获得积分=270 | 原余额=0 | 现余额=270 | 运行分钟数=59.0'
            )
        ])

        const result = buildDailyHistory(dir, 7)

        assert.equal(result.total, 270)
        const [run] = result.days[0].runs
        assert.equal(run.collected, 270)
        assert.deepEqual(run.accounts, [
            { email: 'alpha@example.com', collected: 270, finalPoints: 270, success: true }
        ])
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('includes a trailing unfinished run from a file cut off before RUN-END', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-history-'))
    try {
        writeDay(dir, '2026-11-22', [
            fileLine(
                '2026-11-22 23:50:00.000',
                'alpha',
                'RUN-START',
                `启动微软奖励脚本 | v4.3.6 | 账户数: 1 | 集群数: 1`
            ),
            fileLine(
                '2026-11-22 23:51:00.000',
                'alpha',
                'ACCOUNT-START',
                '开始处理账户: alpha@example.com | geoLocale: CN | locale: zh-CN'
            ),
            fileLine(
                '2026-11-22 23:52:00.000',
                'alpha',
                'DAILY-CHECK-IN',
                '每日签到完成 | pointsGained=30 | currentBalance=30'
            )
        ])

        const result = buildDailyHistory(dir, 7)

        assert.equal(result.total, 30)
        const [run] = result.days[0].runs
        assert.equal(run.finished, false)
        assert.equal(run.success, null)
        assert.equal(run.collected, 30)
        assert.deepEqual(run.accounts, [{ email: 'alpha@example.com', collected: 30, finalPoints: 30, success: null }])
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('scans only the requested number of most recent day files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-history-'))
    try {
        writeDay(dir, '2026-11-20', runOneAccount('old', 'old@example.com', 100, 0, '2026-11-20 07:30:00.000'))
        writeDay(dir, '2026-11-21', runOneAccount('mid', 'mid@example.com', 50, 0, '2026-11-21 07:30:00.000'))
        writeDay(dir, '2026-11-22', runOneAccount('new', 'new@example.com', 10, 0, '2026-11-22 07:30:00.000'))

        const result = buildDailyHistory(dir, 2)

        assert.deepEqual(
            result.days.map(d => d.date),
            ['2026-11-22', '2026-11-21']
        )
        assert.equal(result.total, 60)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('returns an empty result with a note when the logs directory is missing', () => {
    const missing = path.join(os.tmpdir(), `daily-history-missing-${Date.now()}`)

    const result = buildDailyHistory(missing, 30)

    assert.deepEqual(result.days, [])
    assert.equal(result.total, 0)
    assert.match(result.note, /logs directory not found/)
})
