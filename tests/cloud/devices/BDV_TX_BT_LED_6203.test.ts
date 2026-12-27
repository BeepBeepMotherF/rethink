import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import DUT from '@/cloud/devices/BDV_TX_BT_LED_6203'
import type { Metadata } from '@/cloud/thinq'
import { MockHAConnection, MockThinq2Device, buf } from '@/tests/helpers/mocks'

const DEVICE_ID = 'test-id'
const MODEL_ID = 'BDV_TX_BT_LED_6203'
const META: Metadata = { modelId: MODEL_ID, modelName: MODEL_ID, swVersion: '0.0.0' }

// Real wire frames from a Normal cycle run with its default dry level (Iron) and temperature
// (Medium-High). Each 0xEC frame holds the previous and current 42-byte records.

// 29 -> 28 minutes left, 48 -> 52 Wh
const DRYING_29_TO_28 = buf(
    'AAFF300A00660061A8000100EC0054000300040007000000001D00290701000200300F07000082000000800700000000000000000000000000000300040007000000001C00290701000200340F070000820000008007000000000000000000000000005428BB',
)

// the estimate drops from 20 to 17 minutes while energy holds at 85 Wh
const DRYING_20_TO_17 = buf(
    'AAFF300A00660061D2000100EC0054000300040007000000001400290701000200550F07000082000000800700000000000000000000000000000300040007000000001100290701000200550F07000082000000800700000000000000000000000000BDB7BB',
)

function feed(...frames: Buffer[]) {
    const ha = new MockHAConnection()
    const thinq = new MockThinq2Device(DEVICE_ID, META)
    new DUT(ha.asConnection(), thinq, META)
    for (const frame of frames) thinq.emit('data', frame)
    return ha.devices[DEVICE_ID].properties
}

describe('BDV_TX_BT_LED_6203', () => {
    test('decodes the current record of a drying update', () => {
        const p = feed(DRYING_29_TO_28)
        assert.equal(p.power, 'ON')
        assert.equal(p.status, 'Drying')
        assert.equal(p.error, 'OFF')
        assert.equal(p.error_message, 'OK')
        assert.equal(p.remaining_time, 28)
        assert.equal(p.initial_time, 41)
        assert.equal(p.energy, 52)
        assert.equal(p.dry_level, 'Normal') // DRYLEVEL_IRON
        assert.equal(p.temp, 'Mid High')
    })

    test('follows the remaining time when the estimate jumps', () => {
        const p = feed(DRYING_29_TO_28, DRYING_20_TO_17)
        assert.equal(p.remaining_time, 17)
        assert.equal(p.initial_time, 41)
        assert.equal(p.energy, 85)
    })

    test('ignores the washer-sized records of the same envelope', () => {
        const malformed = Buffer.from(DRYING_29_TO_28)
        malformed[2] = 0x20 // washer class byte
        assert.deepEqual(feed(malformed), {})
    })
})
