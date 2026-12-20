// Imports never bulk-geocode on the public Nominatim service, and never replace coordinates already in the file.
import { describe, it, expect, vi } from 'vitest'
vi.mock('./locationService.js', async (orig) => ({ ...(await orig()), geocodeAddress: vi.fn(async () => ({ latitude: 6.5, longitude: 3.3 })) }))
import { geocodeRecords } from './importService.js'
import { geocodeAddress } from './locationService.js'

describe('geocodeRecords', () => {
  it('public service: records without coordinates are reported, nothing is looked up', async () => {
    const { geocoded, failed } = await geocodeRecords(
      [{ name: 'A', latitude: 6.6, longitude: 3.35 }, { name: 'B', address: '1 Allen Avenue, Ikeja' }],
      { geocoderPolicy: { allowsBulk: false } },
    )
    expect(geocoded).toEqual([{ name: 'A', latitude: 6.6, longitude: 3.35 }])
    expect(failed[0].reason).toMatch(/add latitude and longitude/)
    expect(geocodeAddress).not.toHaveBeenCalled()
  })

  it('self-hosted geocoder: fills only missing coordinates', async () => {
    const { geocoded } = await geocodeRecords(
      [{ name: 'A', latitude: 6.6, longitude: 3.35, address: 'x' }, { name: 'B', address: '1 Allen Avenue, Ikeja' }],
      { geocoderPolicy: { allowsBulk: true } },
    )
    expect(geocoded[0]).toMatchObject({ latitude: 6.6, longitude: 3.35 })
    expect(geocoded[1]).toMatchObject({ latitude: 6.5, longitude: 3.3 })
    expect(geocodeAddress).toHaveBeenCalledTimes(1)
  })
})
