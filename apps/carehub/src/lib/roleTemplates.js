import { defaultCanAddProducts } from './permissions'

// Role templates for common business types
// These provide sensible defaults that can be customized when creating new roles

export const ROLE_TEMPLATES = {
  pharmacy: [
    {
      name: 'Senior Pharmacist',
      description: 'Experienced pharmacist with inventory and reporting access',
      permissions: {
        nav: ['dashboard', 'pos', 'inventory', 'clients', 'consultation', 'rx_inbox', 'reports', 'adr-reports'],
        canEditPrice: false,
        canEditStock: true,
        canDelete: false,
        canViewReports: true,
        canExportReports: true,
        canManageStaff: false,
        canViewFinance: false,
        canMakeSales: true,
        canViewSettings: false,
      },
    },
    {
      name: 'Pharmacy Assistant',
      description: 'Counter staff focused on sales and customer service',
      permissions: {
        nav: ['dashboard', 'pos', 'clients'],
        canEditPrice: false,
        canEditStock: false,
        canDelete: false,
        canViewReports: false,
        canExportReports: false,
        canManageStaff: false,
        canViewFinance: false,
        canMakeSales: true,
        canViewSettings: false,
      },
    },
    {
      name: 'Inventory Manager',
      description: 'Manages stock levels, purchases, and warehouse operations',
      permissions: {
        nav: ['dashboard', 'inventory', 'purchases', 'demand', 'stock'],
        canEditPrice: true,
        canEditStock: true,
        canDelete: false,
        canViewReports: true,
        canExportReports: true,
        canManageStaff: false,
        canViewFinance: true,
        canMakeSales: false,
        canViewSettings: false,
      },
    },
  ],
  hospital: [
    {
      name: 'Head Nurse',
      description: 'Senior nursing staff with triage and patient management access',
      permissions: {
        nav: ['dashboard', 'triage', 'clients', 'reception', 'adr-reports'],
        canEditPrice: false,
        canEditStock: false,
        canDelete: false,
        canViewReports: true,
        canExportReports: false,
        canManageStaff: false,
        canViewFinance: false,
        canMakeSales: false,
        canViewSettings: false,
      },
    },
    {
      name: 'Medical Receptionist',
      description: 'Front desk staff managing appointments and patient intake',
      permissions: {
        nav: ['dashboard', 'reception', 'clients', 'appointments'],
        canEditPrice: false,
        canEditStock: false,
        canDelete: false,
        canViewReports: false,
        canExportReports: false,
        canManageStaff: false,
        canViewFinance: false,
        canMakeSales: false,
        canViewSettings: false,
      },
    },
    {
      name: 'Lab Supervisor',
      description: 'Manages laboratory operations and reporting',
      permissions: {
        nav: ['dashboard', 'lab', 'clients', 'reports', 'adr-reports'],
        canEditPrice: false,
        canEditStock: true,
        canDelete: false,
        canViewReports: true,
        canExportReports: true,
        canManageStaff: false,
        canViewFinance: false,
        canMakeSales: false,
        canViewSettings: false,
      },
    },
  ],
  enterprise: [
    {
      name: 'Regional Manager',
      description: 'Oversees multiple locations with full operational access',
      permissions: {
        nav: ['dashboard', 'orders', 'warehouses', 'stock', 'territories', 'reports', 'adr-reports'],
        canEditPrice: true,
        canEditStock: true,
        canDelete: false,
        canViewReports: true,
        canExportReports: true,
        canManageStaff: true,
        canViewFinance: true,
        canMakeSales: false,
        canViewSettings: false,
      },
    },
    {
      name: 'Warehouse Operator',
      description: 'Manages stock movements and warehouse operations',
      permissions: {
        nav: ['dashboard', 'warehouses', 'stock', 'orders'],
        canEditPrice: false,
        canEditStock: true,
        canDelete: false,
        canViewReports: false,
        canExportReports: false,
        canManageStaff: false,
        canViewFinance: false,
        canMakeSales: false,
        canViewSettings: false,
      },
    },
    // Replaces the old "Sales Representative" template, which had no field tool and no messages. Roles already
    // created from it are stored copies and do not change.
    {
      name: 'Field Rep',
      description: 'Field sales rep: checks in, logs visits, finds facilities in their area, raises orders and messages the office',
      permissions: {
        // Facility Discovery: reps search hospitals, pharmacies and labs by location (operating models spec 5.1).
        nav: ['activity', 'orders', 'messages', 'discovery'],
        canEditPrice: false,
        canEditStock: false,
        canDelete: false,
        canViewReports: false,
        canExportReports: false,
        canManageStaff: false,
        canManageDirectory: false,
        canViewFinance: false,
        canMakeSales: false,
        canViewSettings: false,
      },
    },
    {
      name: 'Field Manager',
      description: 'Manages the field team: team reports, team check-ins, order approvals and places to confirm',
      permissions: {
        nav: ['dashboard', 'activity', 'orders', 'messages', 'territories'],
        canEditPrice: false,
        canEditStock: false,
        canDelete: false,
        canViewReports: true,
        canExportReports: false,
        canManageStaff: false,
        // "Manage field team": the key the database reads (caller_sees_all_activity).
        canManageDirectory: true,
        canViewFinance: false,
        canMakeSales: false,
        canViewSettings: false,
      },
    },
  ],
}

export function getTemplatesForBusinessType(businessType) {
  if (businessType === 'hospital') return ROLE_TEMPLATES.hospital
  if (businessType === 'manufacturer_importer' || businessType === 'wholesale') return ROLE_TEMPLATES.enterprise
  if (businessType === 'pharmacy' || businessType === 'skincare' || businessType === 'dental' || businessType === 'optical' || businessType === 'wellness') {
    return ROLE_TEMPLATES.pharmacy
  }
  return []
}

export function applyTemplate(template) {
  return {
    name: template.name,
    label: template.name,
    nav: template.permissions.nav,
    canEditPrice: template.permissions.canEditPrice,
    canEditStock: template.permissions.canEditStock,
    canAddProducts: typeof template.permissions.canAddProducts === 'boolean' ? template.permissions.canAddProducts : defaultCanAddProducts(template.permissions),
    canDelete: template.permissions.canDelete,
    canViewReports: template.permissions.canViewReports,
    canExportReports: template.permissions.canExportReports,
    canManageStaff: template.permissions.canManageStaff,
    canViewFinance: template.permissions.canViewFinance,
    canMakeSales: template.permissions.canMakeSales,
    canViewSettings: template.permissions.canViewSettings,
  }
}
