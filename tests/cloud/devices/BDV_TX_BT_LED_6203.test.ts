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

// Cooling -> End as the last minute runs out, finishing at 165 Wh
const COOLING_TO_END = buf(
    'AAFF300A0066006245000100EC0054000300040007000000000100290807000500960F07000082000000800700000000000000000000000000000300040007000000000100290408000700A50F07000082200000800700000000000000000000000000CBA3BB',
)

// single-record snapshot after power-off: the settings clear, the cycle's energy stays
const OFF_SNAPSHOT = buf(
    'AAFF300A003C00624F000100EB002A000000000000000000000100000004000200A50F00000082200000000700000000000000000000000000DF5CBB',
)

// Dial turned while idle, each frame's current record carrying the newly selected course
const DIAL_TO_QUICK_DRY = buf(
    'AAFF300A0066006257000100EC0054000300040007000000002900290100000200000F07000082200000800700000000000000000000000000000000050009000000001E001E0100000200000F0900008220000080070000000000000000000000000012A6BB',
)
const DIAL_TO_HEAVY_DUTY = buf(
    'AAFF300A0066006258000100EC0054000000050009000000001E001E0100000200000F0900008220000080070000000000000000000000000000030005001D000000003600360100000200000F1D000082200000800700000000000000000000000000A6A1BB',
)
const DIAL_TO_PERM_PRESS = buf(
    'AAFF300A006600625B000100EC00540005000500FF000000004600460100000200000F1000008220000080070000000000000000000000000000030003001A000000002000200100000200000F1A000082200000800700000000000000000000000000DF91BB',
)
const DIAL_TO_DELICATES = buf(
    'AAFF300A006600625C000100EC005400030003001A000000002000200100000200000F1A00008220000080070000000000000000000000000000030002000A000000001C001C0100000200000F0A000082200000800700000000000000000000000000AA54BB',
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
        assert.equal(p.course, 'Normal')
    })

    test('follows the dial through the courses while idle', () => {
        let p = feed(DIAL_TO_QUICK_DRY)
        assert.equal(p.status, 'Standby')
        assert.equal(p.course, 'Quick Dry')
        assert.equal(p.temp, 'High')
        assert.equal(p.dry_level, 'Not selected')
        assert.equal(p.remaining_time, 30)

        p = feed(DIAL_TO_HEAVY_DUTY)
        assert.equal(p.course, 'Heavy Duty')
        assert.equal(p.remaining_time, 54)

        p = feed(DIAL_TO_PERM_PRESS)
        assert.equal(p.course, 'Perm Press')
        assert.equal(p.temp, 'Medium')

        p = feed(DIAL_TO_DELICATES)
        assert.equal(p.course, 'Delicates')
        assert.equal(p.temp, 'Low')
    })

    test('follows the remaining time when the estimate jumps', () => {
        const p = feed(DRYING_29_TO_28, DRYING_20_TO_17)
        assert.equal(p.remaining_time, 17)
        assert.equal(p.initial_time, 41)
        assert.equal(p.energy, 85)
    })

    test('reports the end of the cycle', () => {
        const p = feed(COOLING_TO_END)
        assert.equal(p.power, 'ON')
        assert.equal(p.status, 'End')
        assert.equal(p.remaining_time, 1)
        assert.equal(p.energy, 165)
    })

    test('decodes the power-off snapshot and clears the stale times', () => {
        const p = feed(OFF_SNAPSHOT)
        assert.equal(p.power, 'OFF')
        assert.equal(p.status, 'Off')
        assert.equal(p.remaining_time, 0)
        assert.equal(p.initial_time, 0)
        assert.equal(p.energy, 165)
        assert.equal(p.dry_level, 'Not selected')
        assert.equal(p.temp, 'Not selected')
    })

    test('ignores the washer-sized records of the same envelope', () => {
        const malformed = Buffer.from(DRYING_29_TO_28)
        malformed[2] = 0x20 // washer class byte
        assert.deepEqual(feed(malformed), {})
    })
})
