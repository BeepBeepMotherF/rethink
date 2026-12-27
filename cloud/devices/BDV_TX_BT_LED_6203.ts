import HADevice from './base'
import { Device as Thinq2Device } from '../thinq2/device'
import { type Connection } from '../homeassistant'
import { type Metadata } from '../thinq'
import { allowExtendedType } from '@/util/casting'
import AABBDevice from './aabb_device'
import { Enum } from '@/util/enum'
import { STATES_UP, DRY_LEVELS, TEMPERATURES, ERRORS_UP } from './dryer_common'

// LG electric dryer, matched on modelId "BDV_TX_BT_LED_6203" (thinq2 deviceType 202, RTL8720cm module).
//
// Same long AABB envelope and 42-byte record as BDH_D30007_US: class byte 0x30, 0xEC frames with the
// previous and current record, 0xEB with a single one. The time, state, error and energy fields sit at
// the same offsets. The difference is that this is a conventional dryer with a temperature setting
// where the heat-pump model has Eco Hybrid: rec[3] carries the temperature in modelJson's codes, and
// rec[2] stays 0.
//
// rec[1] (dry level), rec[3] (temperature) and rec[5] (course) were identified by turning the dial
// through the cycles: each selection loaded that course's modelJson default dry level and temperature
// into rec[1] and rec[3].

const STATUS_REQUEST = 'F0ED112101000000180411120000'

const CLASS_BYTE = 0x30
const RECORD_LEN = 42

const DRY_LEVEL_OFFSET = 1
const TEMP_OFFSET = 3
const COURSE_OFFSET = 5
// big-endian minute counts, as on BDH_D30007_US
const REMAIN_TIME_OFFSET = 9
const INITIAL_TIME_OFFSET = 11
const STATE_OFFSET = 13
const ERROR_OFFSET = 15
// big-endian Wh used by the running cycle, rising by about 4 Wh a minute while drying
const SPENT_POWER_OFFSET = 17

const STATE_POWEROFF = 0

// Course codes, each read off the panel's dial. modelJson names the courses but carries no codes for
// them, and two differ from BDH_D30007_US (Perm Press is 5 there, Heavy Duty 17). Time Dry and Air Dry
// have not been seen yet.
const COURSE = Enum.of({
    Bedding: 4,
    Normal: 7,
    'Quick Dry': 9,
    Delicates: 10,
    'Perm Press': 26,
    'Heavy Duty': 29,
    'AI Dry': 44,
    // a cycle pushed from the app; which one is not in rec[5]
    'Downloaded cycle': 255,
})

export default class Device extends AABBDevice {
    constructor(HA: Connection, thinq: Thinq2Device, meta: Metadata) {
        super(HA, thinq, true)
        this.setConfig(
            allowExtendedType({
                ...HADevice.config(meta, { name: 'LG Dryer' }),
                components: {
                    power: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-power',
                        state_topic: '$this/power',
                        name: 'Power',
                        icon: 'mdi:tumble-dryer',
                        device_class: 'running',
                    },
                    status: {
                        platform: 'sensor',
                        unique_id: '$deviceid-status',
                        state_topic: '$this/status',
                        name: 'Status',
                        icon: 'mdi:state-machine',
                        device_class: 'enum',
                        options: STATES_UP.options,
                    },
                    error: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-error',
                        state_topic: '$this/error',
                        name: 'Error',
                        icon: 'mdi:check-circle',
                        device_class: 'problem',
                        entity_category: 'diagnostic',
                    },
                    error_message: {
                        platform: 'sensor',
                        unique_id: '$deviceid-error-message',
                        state_topic: '$this/error_message',
                        name: 'Error message',
                        icon: 'mdi:alert-circle-outline',
                        device_class: 'enum',
                        entity_category: 'diagnostic',
                        options: ERRORS_UP.options,
                    },
                    course: {
                        platform: 'sensor',
                        unique_id: '$deviceid-course',
                        state_topic: '$this/course',
                        name: 'Course',
                        icon: 'mdi:pin-outline',
                        device_class: 'enum',
                        options: COURSE.options,
                    },
                    remaining_time: {
                        platform: 'sensor',
                        unique_id: '$deviceid-remaining_time',
                        state_topic: '$this/remaining_time',
                        name: 'Remaining time',
                        icon: 'mdi:timer-outline',
                        device_class: 'duration',
                        unit_of_measurement: 'min',
                    },
                    initial_time: {
                        platform: 'sensor',
                        unique_id: '$deviceid-initial_time',
                        state_topic: '$this/initial_time',
                        name: 'Initial time estimate',
                        icon: 'mdi:timer-sand',
                        device_class: 'duration',
                        unit_of_measurement: 'min',
                    },
                    energy: {
                        platform: 'sensor',
                        unique_id: '$deviceid-energy',
                        state_topic: '$this/energy',
                        name: 'Energy',
                        icon: 'mdi:lightning-bolt',
                        device_class: 'energy',
                        unit_of_measurement: 'Wh',
                        state_class: 'total_increasing',
                    },
                    dry_level: {
                        platform: 'sensor',
                        unique_id: '$deviceid-dry_level',
                        state_topic: '$this/dry_level',
                        name: 'Dry level',
                        icon: 'mdi:water-percent',
                        device_class: 'enum',
                        options: DRY_LEVELS.options,
                    },
                    temp: {
                        platform: 'sensor',
                        unique_id: '$deviceid-temp',
                        state_topic: '$this/temp',
                        name: 'Temperature',
                        icon: 'mdi:thermometer',
                        device_class: 'enum',
                        options: TEMPERATURES.options,
                    },
                },
            }),
        )
    }

    // Asking once per connect, as LG's cloud does, so the entities are filled in after a restart
    // rather than waiting for the next change at the panel.
    start() {
        this.send(Buffer.from(STATUS_REQUEST, 'hex'))
    }

    processAABB(buf: Buffer) {
        this.processEnvelopedStatus(buf, CLASS_BYTE, RECORD_LEN, this.processStatus)
    }

    private processStatus(rec: Buffer) {
        const state = rec[STATE_OFFSET]
        const isOff = state === STATE_POWEROFF

        this.publishProperty('power', isOff ? 'OFF' : 'ON')
        this.publishProperty('status', STATES_UP.map(state))
        const error = rec[ERROR_OFFSET]
        this.publishProperty('error_message', ERRORS_UP.map(error)) // publish message before set error state
        this.publishProperty('error', error ? 'ON' : 'OFF')
        this.publishProperty('course', COURSE.map(rec[COURSE_OFFSET]))
        this.publishProperty('remaining_time', isOff ? 0 : rec.readUInt16BE(REMAIN_TIME_OFFSET))
        this.publishProperty('initial_time', isOff ? 0 : rec.readUInt16BE(INITIAL_TIME_OFFSET))
        this.publishProperty('energy', rec.readUInt16BE(SPENT_POWER_OFFSET))
        this.publishProperty('dry_level', DRY_LEVELS.map(rec[DRY_LEVEL_OFFSET]))
        this.publishProperty('temp', TEMPERATURES.map(rec[TEMP_OFFSET]))
    }
}
