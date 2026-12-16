import { registerTemplate } from './registry.js'
import { TEMPLATE_SECTIONS } from './content.js'
import ManufacturerTemplate from './templates/ManufacturerTemplate.jsx'
import PharmacyTemplate from './templates/PharmacyTemplate.jsx'
import HospitalTemplate from './templates/HospitalTemplate.jsx'
import CosmeticsTemplate from './templates/CosmeticsTemplate.jsx'
import GeneralTemplate from './templates/GeneralTemplate.jsx'

registerTemplate('manufacturer', { label: 'Manufacturers and Importers', sections: TEMPLATE_SECTIONS.manufacturer, component: ManufacturerTemplate })
registerTemplate('pharmacy', { label: 'Community Pharmacies', sections: TEMPLATE_SECTIONS.pharmacy, component: PharmacyTemplate })
registerTemplate('hospital', { label: 'Hospitals and Healthcare Facilities', sections: TEMPLATE_SECTIONS.hospital, component: HospitalTemplate })
registerTemplate('cosmetics', { label: 'Cosmetics Brands and Beauty Businesses', sections: TEMPLATE_SECTIONS.cosmetics, component: CosmeticsTemplate })
registerTemplate('general', { label: 'General Healthcare Business', sections: TEMPLATE_SECTIONS.general, component: GeneralTemplate })
