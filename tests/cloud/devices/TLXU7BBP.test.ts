import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import DUT from '@/cloud/devices/TLXU7BBP'
import type { Metadata } from '@/cloud/thinq'
import { MockHAConnection, MockThinq2Device, buf } from '@/tests/helpers/mocks'

const DEVICE_ID = 'test-id'
const MODEL_ID = 'TLXU7BBP'
const META: Metadata = { modelId: MODEL_ID, modelName: MODEL_ID, swVersion: '0.0.0' }

// Real wire frames from a TLXU7BBP. Each 0xEC frame holds the previous and current 57-byte records.

// Spinning -> End: the lid unlocks and the tub clean counter steps from 58 to 59
const SPIN_TO_END = buf(
    'AAFF200A0084004671000100EC00720000000E0FFF0000000000000000010027004900000E0C78000000003A0F0000000020000010010030000000000000040000000000000000000000000E0FFF000000000000000001002700510000100E78000000003B0F000000002000000000003000000000000004000000000000000000E534BB',
)

// single-record snapshot after power-off, carrying the last cycle's settings
const OFF_SNAPSHOT = buf(
    'AAFF200A004B00467C000100EB00390003080E0FFF000000000000000001002700510000001078000000003B0F0000000020000000000030000000000000040000000000000000000D0BBB',
)

function feed(...frames: Buffer[]) {
    const ha = new MockHAConnection()
    const thinq = new MockThinq2Device(DEVICE_ID, META)
    new DUT(ha.asConnection(), thinq, META)
    for (const frame of frames) thinq.emit('data', frame)
    return ha.devices[DEVICE_ID].properties
}

describe('TLXU7BBP', () => {
    test('reports the end-of-cycle transition from the current record', () => {
        const p = feed(SPIN_TO_END)
        assert.equal(p.power, 'ON')
        assert.equal(p.status, 'End')
        assert.equal(p.remaining_time, 1)
        assert.equal(p.initial_time, 39)
        assert.equal(p.energy, 81)
        assert.equal(p.rinse, 'Normal')
        assert.equal(p.spin, 'High')
        assert.equal(p.tub_clean_count, 59)
        assert.equal(p.lid_lock, 'OFF')
    })

    test('decodes the power-off snapshot and clears the stale times', () => {
        const p = feed(OFF_SNAPSHOT)
        assert.equal(p.power, 'OFF')
        assert.equal(p.status, 'Off')
        assert.equal(p.remaining_time, 0)
        assert.equal(p.initial_time, 0)
        assert.equal(p.energy, 81)
        assert.equal(p.soil, 'Normal')
        assert.equal(p.temp, 'Cool')
        assert.equal(p.rinse, 'Normal')
        assert.equal(p.spin, 'High')
    })

    test('rejects frames whose declared record length does not match this model', () => {
        const malformed = Buffer.from(SPIN_TO_END)
        malformed[13] = 0
        malformed[14] = 100 // two TLVE5BB-sized 50-byte records
        assert.deepEqual(feed(malformed), {})
    })
})
