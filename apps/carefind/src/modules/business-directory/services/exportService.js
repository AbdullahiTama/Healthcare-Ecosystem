import { formatDistance, calculateDistance } from './locationService.js';
import { pdfFileName } from '../../../lib/documents';

/**
 * Export Service
 * Handles exporting business data to CSV, Excel and JSON files, and the list as a document (PDF): the document is
 * shown in full first, then printed, saved as a PDF or shared (Part D, docs/architecture/Document-Handling.md).
 *
 * Excel export is handled server-side via /api/excel-export to avoid
 * bundling the xlsx library in the browser.
 */

/**
 * Default export fields
 */
const DEFAULT_FIELDS = [
  'name',
  'category',
  'address',
  'state',
  'lga',
  'city',
  'phone',
  'email',
  'website',
  'verification_status',
  'latitude',
  'longitude',
];

/**
 * Field labels for display
 */
const FIELD_LABELS = {
  name: 'Business Name',
  category: 'Category',
  subcategory: 'Subcategory',
  address: 'Address',
  state: 'State',
  lga: 'LGA',
  city: 'City',
  area: 'Area',
  phone: 'Phone',
  email: 'Email',
  website: 'Website',
  whatsapp: 'WhatsApp',
  contact_person: 'Contact Person',
  latitude: 'Latitude',
  longitude: 'Longitude',
  verification_status: 'Verification Status',
  data_source: 'Data Source',
  distance: 'Distance (km)',
  created_at: 'Created At',
  updated_at: 'Updated At',
};

/**
 * Transform business data for export
 */
function transformForExport(businesses, fields = DEFAULT_FIELDS, referenceLocation = null) {
  return businesses.map((business) => {
    const row = {};

    for (const field of fields) {
      const label = FIELD_LABELS[field] || field;

      if (field === 'category' && business.category) {
        row[label] = business.category.name || '';
      } else if (field === 'subcategory' && business.subcategory) {
        row[label] = business.subcategory.name || '';
      } else if (field === 'distance' && referenceLocation && business.latitude) {
        // Calculate distance if reference location provided
        const dist = calculateDistance(
          referenceLocation.latitude,
          referenceLocation.longitude,
          business.latitude,
          business.longitude
        );
        row[label] = formatDistance(dist);
      } else if (field === 'created_at' || field === 'updated_at') {
        row[label] = business[field] ? new Date(business[field]).toLocaleDateString() : '';
      } else {
        row[label] = business[field] || '';
      }
    }

    return row;
  });
}

/**
 * Export to CSV
 */
export function toCSV(businesses, options = {}) {
  const { fields = DEFAULT_FIELDS, referenceLocation = null, filename = 'businesses' } = options;

  const transformed = transformForExport(businesses, fields, referenceLocation);
  const labels = fields.map((f) => FIELD_LABELS[f] || f);

  // Create CSV content
  const csvContent = [
    labels.join(','),
    ...transformed.map((row) =>
      labels
        .map((label) => {
          const value = String(row[label] || '');
          // Escape commas and quotes
          if (value.includes(',') || value.includes('"') || value.includes('\n')) {
            return `"${value.replace(/"/g, '""')}"`;
          }
          return value;
        })
        .join(',')
    ),
  ].join('\n');

  // Create blob and download
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  downloadBlob(blob, `${filename}.csv`);

  return { success: true, count: businesses.length };
}

/**
 * Export to Excel (server-side via /api/excel-export)
 */
export async function toExcel(businesses, options = {}) {
  const { fields = DEFAULT_FIELDS, referenceLocation = null, filename = 'businesses' } = options;

  const { supabase } = await import('../../../config/supabaseClient.js');
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('Your session has expired. Please sign in again.');

  const res = await fetch('/api/excel-export', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.access_token}`,
    },
    body: JSON.stringify({ businesses, fields, filename }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Excel export failed');
  }

  const blob = await res.blob();
  downloadBlob(blob, `${filename}.xlsx`);

  return { success: true, count: businesses.length };
}

/**
 * The list as a document (packages/shared-documents): the same fields and labels as the CSV and Excel files, laid out
 * landscape so a dozen columns fit. Every value is escaped by the renderer.
 */
export function directoryListDocument(businesses, options = {}) {
  const {
    fields = DEFAULT_FIELDS,
    referenceLocation = null,
    title = 'Business Directory',
    generatedAt = new Date().toISOString(),
  } = options;

  const transformed = transformForExport(businesses, fields, referenceLocation);
  const labels = fields.map((f) => FIELD_LABELS[f] || f);
  const wide = new Set(['name', 'address']);

  return {
    title,
    fileName: pdfFileName('business-directory', generatedAt.slice(0, 10)),
    orientation: 'landscape',
    brand: { name: 'CareFind', details: 'Business Directory', logoUrl: '' },
    subject: [['Records', businesses.length.toLocaleString()]],
    generatedAt,
    blocks: [
      {
        type: 'table',
        head: labels,
        rows: transformed.map((row) => labels.map((label) => String(row[label] ?? ''))),
        align: fields.map((f) => (f === 'distance' ? 'right' : 'left')),
        widths: fields.map((f) => (wide.has(f) ? '*' : 'auto')),
      },
      businesses.length ? null : { type: 'text', tone: 'muted', text: 'No businesses match these filters.' },
    ].filter(Boolean),
  };
}

/**
 * Export to JSON
 */
export function toJSON(businesses, options = {}) {
  const { fields = DEFAULT_FIELDS, referenceLocation = null, filename = 'businesses' } = options;

  const transformed = transformForExport(businesses, fields, referenceLocation);

  const jsonContent = JSON.stringify(transformed, null, 2);
  const blob = new Blob([jsonContent], { type: 'application/json' });

  downloadBlob(blob, `${filename}.json`);

  return { success: true, count: businesses.length };
}

/**
 * Download blob as file
 */
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Export businesses based on format
 */
export function exportBusinesses(businesses, format, options = {}) {
  switch (format.toLowerCase()) {
    case 'csv':
      return toCSV(businesses, options);
    case 'excel':
    case 'xlsx':
      return toExcel(businesses, options);
    case 'json':
      return toJSON(businesses, options);
    default:
      throw new Error(`Unsupported export format: ${format}`);
  }
}

/**
 * Generate export template (empty file with headers)
 */
export function generateExportTemplate(format, options = {}) {
  const { fields = DEFAULT_FIELDS } = options;

  const emptyBusinesses = [];
  return exportBusinesses(emptyBusinesses, format, {
    ...options,
    filename: 'business_export_template',
  });
}

export default {
  toCSV,
  toExcel,
  directoryListDocument,
  toJSON,
  exportBusinesses,
  generateExportTemplate,
  FIELD_LABELS,
  DEFAULT_FIELDS,
};
