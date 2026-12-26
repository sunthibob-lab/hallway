import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adapt, bestLevel, healthOf, LEVELS, newAdapt, PAUSED, type Sample } from '../client/src/lib/quality.ts'

const good: Sample = { loss: 0, available: null, cpuLimited: false }
const lossy: Sample = { loss: 0.2, available: null, cpuLimited: false }
const run = (from: number, samples: Sample[], best = 0) => samples.reduce((a, s) => adapt(a, s, best), newAdapt(from))
const times = <T>(n: number, x: T) => Array.from({ length: n }, () => x)

test('more people means less video each', () => {
  assert.deepEqual([1, 2, 4, 7].map((n) => bestLevel('auto', n)), [0, 1, 2, 3])
  assert.equal(LEVELS[bestLevel('saver', 1)].height, 270)
  assert.equal(bestLevel('high', 1), 0)
})
test('steps down on loss, pausing video only after a long bad spell', () => {
  assert.equal(run(0, times(1, lossy)).level, 0)
  assert.equal(run(0, times(2, lossy)).level, 1)
  assert.equal(run(0, times(8, lossy)).level, PAUSED - 1)
  assert.equal(run(0, times(12, lossy)).level, PAUSED - 1)
  assert.equal(run(0, times(13, lossy)).level, PAUSED)
})
test('one bad reading among good ones changes nothing', () => {
  assert.equal(run(0, [good, { ...good, loss: 0.12 }, good, good, { ...good, loss: 0.12 }, good]).level, 0)
})
test('loss that comes and goes still counts', () => {
  assert.ok(run(0, [0, 0.5, 0.25, 0, 0.5, 0.25, 0, 0.4].map((loss) => ({ ...good, loss }))).level >= 2)
})
test('one old report is not counted again and again', () => {
  const noNews: Sample = { ...good, loss: null }
  assert.equal(run(PAUSED - 1, [lossy, lossy, ...times(20, noNews)]).level, PAUSED - 1)
  assert.equal(run(PAUSED, [good, noNews, noNews, noNews, noNews]).level, PAUSED - 1)
})
test('comes back step by step when the connection recovers', () => {
  assert.equal(run(PAUSED, times(4, good)).level, PAUSED)
  assert.equal(run(PAUSED, times(5, good)).level, PAUSED - 1)
  assert.equal(run(PAUSED, times(25, good)).level, 0)
})
test('steps down when bandwidth is short, and does not climb past what fits', () => {
  assert.equal(run(0, times(2, { loss: 0, available: 400_000, cpuLimited: false })).level, 1)
  assert.equal(run(2, times(20, { loss: 0, available: 400_000, cpuLimited: false })).level, 2)
})
test('a struggling computer sends less, but never less than the smallest picture', () => {
  assert.equal(run(0, times(4, { ...good, cpuLimited: true })).level, 0 + 1)
  assert.equal(run(3, times(30, { ...good, cpuLimited: true }), 3).level, PAUSED - 1)
})
test('health labels', () => assert.deepEqual([healthOf(0, 40), healthOf(0.04, 40), healthOf(0, 700)], ['good', 'ok', 'poor']))
