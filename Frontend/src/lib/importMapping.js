/**
 * Pure data-import mapping logic, kept out of the JSX so it can be checked
 * with Node's built-in test runner. It mirrors the backend contract in
 * ImportJobSheetMappingService (allowed target fields, options, header rules).
 */

import contract from '../../../backend/src/main/resources/import-contract.json' with { type: 'json' }

export const IMPORT_CONTRACT = contract
export const CONTRACT_VERSION = contract.version
export const SHEET_TYPES = [
  ...contract.operations.map(({ type: value, label, available }) => ({ value, label, disabled: available === false })),
  { value: 'REFERENCE_ONLY', label: 'Reference only (no import)' },
  { value: 'SKIP', label: 'Skip this sheet' },
]
export const TARGET_FIELDS = Object.fromEntries(contract.operations.map(op => [op.type, op.fields.map(f => [f.key, f.label])]))
export const OPTION_FIELDS = Object.fromEntries(contract.operations.map(op => [op.type, op.options.map(f => [f.key, f.label, f.kind, f.choices])]))
export const SUPPORTS_WIDE = new Set(contract.operations.filter(op => op.layouts.includes('WIDE')).map(op => op.type))
export const VALIDATABLE_TYPE = 'SALARY_ENTITLEMENTS'
export const VALIDATABLE_TYPES = new Set(contract.operations.filter(op => op.available !== false).map(op => op.type))
const operationFor = draft => contract.operations.find(op => op.type === draft?.type)
const tokenPresent = (draft, token) => token === '$components'
  ? (draft.components || []).some(c => c.code?.trim() && c.header)
  : Boolean(token.startsWith('$') ? draft.options?.[token.slice(1)] : draft.columns?.[token])
const activeGroups = draft => (operationFor(draft)?.groups || []).filter(g => !g.layout || g.layout === (draft.options?.layout || 'LONG'))
export function fieldRequirement(draft, field) {
  const groups = activeGroups(draft).filter(g => g.choices.some(c => c.includes(field)))
  if (!groups.length) return 'Optional'
  if (groups.some(g => g.choices.length === 1 && g.choices[0].length === 1)) return 'Required'
  return groups.some(g => g.choices.some(c => !c.includes(field) && c.every(t => tokenPresent(draft, t)))) ? 'Alternative supplied' : 'One required alternative'
}
export function operationGuidance(draft) { return operationFor(draft)?.guidance || '' }

export function preparationChecklist(type, layout = 'AUTO') {
  return (operationFor({ type })?.preparation || [])
    .filter(item => !item.layout || layout === 'AUTO' || item.layout === layout)
    .map(item => item.message)
}

export const CONFIDENCE = {
  HIGH: 'HIGH',
  REVIEW: 'REVIEW',
  UNMATCHED: 'UNMATCHED',
}

export function validationBlocker(draft) {
  if (!draft?.type) return 'Choose an import purpose.'
  const operation = operationFor(draft)
  if (!operation || operation.available === false) return operation?.guidance || 'The selected sheet type is read-only and cannot be validated for import.'
  const layout = draft.options?.layout || 'LONG'
  if (operation.layouts.length && !operation.layouts.includes(layout)) return `Unsupported layout for ${operation.label}: ${layout}`
  const components = draft.components || []
  if (layout === 'WIDE' && (draft.columns?.componentCode || draft.columns?.amount)) return 'WIDE layout uses component columns; remove LONG componentCode and amount mappings.'
  if (components.some(c => Boolean(c.code?.trim()) !== Boolean(c.header))) return 'Complete or remove the unfinished component mapping.'
  if (layout === 'LONG' && components.some(c => c.code?.trim() && c.header)) return 'LONG layout uses componentCode and amount, not wide component columns.'
  for (const group of activeGroups(draft)) {
    if (!group.choices.some(choice => choice.every(token => tokenPresent(draft, token)))) return group.message
  }
  return ''
}

/**
 * Invert the UI's field-oriented model into the backend's
 * { targetField: sourceHeader } shape. Blank mappings are dropped so the
 * server only receives fields the operator actually mapped.
 */
export function buildMappingPayload(draft) {
  const columnMapping = {}

  Object.entries(draft.columns).forEach(([field, header]) => {
    if (header) columnMapping[field] = header
  })

  if (SUPPORTS_WIDE.has(draft.type) && draft.options?.layout === 'WIDE') {
    const components = {}
    ;(draft.components || []).forEach(({ code, header }) => {
      if (code.trim() && header) components[code.trim().toUpperCase()] = header
    })
    if (Object.keys(components).length > 0) columnMapping.componentColumns = components
  }

  const options = { contractVersion: CONTRACT_VERSION }
  Object.entries(draft.options || {}).forEach(([key, value]) => {
    if (value !== '' && value !== null && value !== undefined) options[key] = value
  })

  return { confirmedType: draft.type, columnMapping, options, notes: draft.notes || null }
}

/** Headers already consumed by other mappings, so a column is used at most once. */
export function usedHeadersFor(draft, excludeField, excludeComponentIndex) {
  const used = new Set()

  Object.entries(draft.columns).forEach(([field, header]) => {
    if (field !== excludeField && header) used.add(header)
  })

  ;(draft.components || []).forEach((component, index) => {
    if (index !== excludeComponentIndex && component.header) used.add(component.header)
  })

  return used
}

export function canValidateSheet(draft) {
  return !validationBlocker(draft)
}

export function stepStates({ job, analysis, drafts, workflow }) {
  const mapped = Object.values(drafts).some((draft) => draft.mappingResult)
  const validated = Object.values(drafts).some((draft) => draft.validation)

  return {
    upload: job ? 'done' : 'active',
    analyse: analysis ? 'done' : job ? 'active' : '',
    map: validated ? 'done' : analysis ? 'active' : '',
    assign: workflow ? 'done' : mapped ? 'active' : '',
    submit: workflow?.submittedBy ? 'done' : validated ? 'active' : '',
    approve: workflow?.approvedBy ? 'done' : workflow?.submittedBy ? 'active' : '',
    finalize: workflow?.finalizedBy ? 'done' : workflow?.approvedBy ? 'active' : '',
  }
}

export function applyAutoMap(draft, autoMap) {
  const fields = autoMap?.fields || []
  const components = autoMap?.components || []

  const columns = { ...(draft.columns || {}) }

  fields.forEach((field) => {
    if (field?.sourceHeader && field?.field) {
      columns[field.field] = field.sourceHeader
    }
  })

  const nextComponents = (draft.components || []).map((component) => ({ ...component }))

  components.forEach((component) => {
    if (component?.sourceHeader && component?.componentCode) {
      const code = component.componentCode.toUpperCase()
      const existing = nextComponents.find((item) => item.code?.trim().toUpperCase() === code)
      if (existing) {
        existing.header = component.sourceHeader
      } else {
        nextComponents.push({ code, header: component.sourceHeader })
      }
    }
  })

  // A source column can be mapped only once. In a combined master + components
  // sheet a header like GPF is a salary component, so the component suggestion
  // wins over an identity field that shares the header.
  const componentHeaders = new Set(nextComponents.map((component) => component.header).filter(Boolean))
  Object.keys(columns).forEach((field) => {
    if (componentHeaders.has(columns[field])) delete columns[field]
  })

  const nextType = draft.type || (SHEET_TYPES.some((type) => type.value === autoMap?.importType) ? autoMap.importType : '')

  return {
    ...draft,
    type: nextType,
    columns,
    components: nextComponents,
    autoMapResult: autoMap || null,
    mappingResult: null,
    validation: null,
  }
}

export function profileFromDraft(draft) {
  return {
    columnMapping: {
      fields: { ...(draft.columns || {}) },
      components: (draft.components || [])
        .filter((component) => component.code?.trim() && component.header)
        .map((component) => ({ code: component.code.trim(), header: component.header })),
    },
    options: { ...(draft.options || {}) },
  }
}

export function applyProfile(draft, profile) {
  if (profile.schemaVersion !== CONTRACT_VERSION || profile.importType !== draft.type || !draft.autoMapResult?.structureSignature || profile.structureSignature !== draft.autoMapResult.structureSignature) {
    throw new Error('Saved mapping contract or workbook structure changed. Run Auto-map and review a new profile.')
  }

  const mapping = profile?.columnMapping || {}
  const fields = mapping.fields || {}
  const components = Array.isArray(mapping.components) ? mapping.components : []

  return {
    ...draft,
    columns: { ...(draft.columns || {}), ...fields },
    components: components.length
      ? components.map((component) => ({ code: component.code || '', header: component.header || '' }))
      : draft.components,
    options: { ...(draft.options || {}), ...(profile?.options || {}) },
  }
}

export function visibleMappingFields(draft) {
  return (TARGET_FIELDS[draft.type] || []).filter(([key]) => !(draft.options?.layout === 'WIDE' && ['componentCode', 'amount'].includes(key)))
}

export function contextualMappingDefaults(type, context) {
  if (!context) return {}
  const allowed = new Set((OPTION_FIELDS[type] || []).map(([key]) => key))
  return Object.fromEntries(Object.entries({
    payrollPeriodId: String(context.period.id), effectiveFromDefault: context.period.startDate,
    divisionDefault: context.division.code || context.division.name,
  }).filter(([key, value]) => allowed.has(key) && value))
}

export function changeMappingLayout(draft, layout) {
  return { ...draft, options: { ...draft.options, layout },
    columns: layout === 'WIDE' ? Object.fromEntries(Object.entries(draft.columns || {}).filter(([key]) => !['componentCode', 'amount'].includes(key))) : draft.columns,
    components: layout === 'LONG' ? [{ code: '', header: '' }] : draft.components,
    mappingResult: null, validation: null,
  }
}
