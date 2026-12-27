import { Inp, Sel } from '../../components/ui'
import { useLoad, muted, grid } from '../hospital/nursing/shared'
import { EQUIPMENT_STATUS } from './service'

// The machine and the length of an imaging booking, with the times the machine is already taken that day. The database
// refuses an overlap or a machine that is not in service.
export default function BookingMachine({ businessId, requestId, day, equipmentId, minutes, onEquipment, onMinutes, repository }) {
  const list = useLoad(() => repository.equipment(businessId, 'imaging'), businessId, { label: 'ImagingBooking' })
  const taken = useLoad(() => repository.equipmentDay(equipmentId, day), `${equipmentId}/${day}`, { label: 'ImagingBooking', enabled: !!equipmentId && !!day })
  const machines = (list.data || []).filter((m) => m.status !== 'retired')
  const time = (ms) => new Date(ms).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })
  const slots = (equipmentId && day && taken.data || []).filter((s) => s.request_id !== requestId)
  return (
    <>
      <div style={grid(180)}>
        <Sel id='rx-machine' label='Machine' value={equipmentId} onChange={onEquipment} placeholder={list.status === 'loading' ? 'Loading…' : 'None'}
          options={machines.map((m) => ({ value: m.id, label: m.status === 'in_service' ? m.name : `${m.name} (${EQUIPMENT_STATUS[m.status].toLowerCase()})`, disabled: m.status !== 'in_service' }))} />
        <Inp id='rx-minutes' label='Length (minutes)' type='number' min='5' max='480' value={minutes} onChange={onMinutes} placeholder='30' />
      </div>
      {list.status === 'error' && <div role='alert' style={muted}>The machines could not be loaded. You can still book a time.</div>}
      {equipmentId && day && taken.status === 'ready' && <div style={muted} role='status'>{slots.length ? `Taken that day: ${slots.map((s) => `${time(Date.parse(s.starts_at))} to ${time(Date.parse(s.starts_at) + s.minutes * 60000)}`).join(', ')}` : 'Free all that day.'}</div>}
    </>
  )
}
