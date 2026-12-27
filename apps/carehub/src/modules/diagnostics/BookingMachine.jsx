import { Inp, Sel } from '../../components/ui'
import { useLoad, muted, grid } from '../hospital/nursing/shared'
import { EQUIPMENT_STATUS } from './service'

// The machine and the length of an imaging booking, with the times the machine is already taken that day. The database
// refuses an overlap, a machine that is not in service or one that does not do this scan. `extra` is what the worklist knows of
// the examination: since carehub_20270438 it names the machines that do the scan, and a member of imaging can be booked.
export default function BookingMachine({ businessId, requestId, extra, day, equipmentId, minutes, onEquipment, onMinutes, staffId, onStaff, repository }) {
  const list = useLoad(() => repository.equipment(businessId, 'imaging'), businessId, { label: 'ImagingBooking' })
  const taken = useLoad(() => repository.equipmentDay(equipmentId, day), `${equipmentId}/${day}`, { label: 'ImagingBooking', enabled: !!equipmentId && !!day })
  const staff = useLoad(() => repository.imagingStaff(businessId), businessId, { label: 'ImagingBooking', enabled: !!extra.machine_ids })
  const machines = (list.data || []).filter((m) => m.status !== 'retired' && (!extra.machine_ids?.length || extra.machine_ids.includes(m.id)))
  const time = (ms) => new Date(ms).toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' })
  const slots = (equipmentId && day && taken.data || []).filter((s) => s.request_id !== requestId)
  return (
    <>
      <div style={grid(180)}>
        <Sel id='rx-machine' label='Machine' value={equipmentId} onChange={onEquipment} placeholder={list.status === 'loading' ? 'Loading…' : 'None'}
          options={machines.map((m) => ({ value: m.id, label: m.status === 'in_service' ? m.name : `${m.name} (${EQUIPMENT_STATUS[m.status].toLowerCase()})`, disabled: m.status !== 'in_service' }))} />
        <Inp id='rx-minutes' label='Length (minutes)' type='number' min='5' max='480' value={minutes} onChange={onMinutes} placeholder='30' />
        {extra.machine_ids && <Sel id='rx-staff' label='Staff member' value={staffId} onChange={onStaff} placeholder={staff.status === 'loading' ? 'Loading…' : 'Not decided'} options={(staff.data || []).map((s) => ({ value: s.id, label: s.name }))} />}
      </div>
      {list.status === 'error' && <div role='alert' style={muted}>The machines could not be loaded. You can still book a time.</div>}
      {staff.status === 'error' && <div role='alert' style={muted}>The staff could not be loaded. You can still book a time.</div>}
      {extra.machine_ids?.length > 0 && <div style={muted}>Only the machines that do this scan are listed.</div>}
      {equipmentId && day && taken.status === 'ready' && <div style={muted} role='status'>{slots.length ? `Taken that day: ${slots.map((s) => `${time(Date.parse(s.starts_at))} to ${time(Date.parse(s.starts_at) + s.minutes * 60000)}`).join(', ')}` : 'Free all that day.'}</div>}
    </>
  )
}
