// The template registry. A template is a React component taking { content, business, catalogue, reviews, ctx,
// template } plus its label and sections. The built-in industry templates are registered by builtins.js; a new
// industry adds a component and one registerTemplate call (and a website_templates row, which the database checks
// a site's template against).
const templates = new Map()

export function registerTemplate(key, definition) {
  if (!/^[a-z][a-z0-9_]{1,30}$/.test(key)) throw new Error(`Invalid template key: ${key}`)
  if (typeof definition?.component !== 'function') throw new Error(`Template ${key} needs a component`)
  templates.set(key, { key, label: definition.label || key, sections: definition.sections || [], component: definition.component })
}

// Unknown keys fall back to the general template, so a site whose template was retired still renders.
export const getTemplate = (key) => templates.get(key) || templates.get('general') || null
export const hasTemplate = (key) => templates.has(key)
export const registeredTemplates = () => [...templates.values()]
