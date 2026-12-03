import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CONTRACT_VERSION,
  fieldRequirement,
  buildMappingPayload,
  usedHeadersFor,
  canValidateSheet,
  stepStates,
  applyAutoMap,
  profileFromDraft,
  applyProfile,
  validationBlocker,
  preparationChecklist,
} from './importMapping.js'

test('buildMappingPayload inverts fields→headers and drops blanks', () => {
  const payload = buildMappingPayload({
    type: 'SALARY_ENTITLEMENTS',
    columns: { employeeCode: 'Emp Code', amount: 'Gross', effectiveFrom: '' },
    options: { layout: 'LONG', dateFormat: '' },
    components: [],
  })

  assert.equal(payload.confirmedType, 'SALARY_ENTITLEMENTS')
  assert.deepEqual(payload.columnMapping, { employeeCode: 'Emp Code', amount: 'Gross' })
  assert.deepEqual(payload.options, { contractVersion: CONTRACT_VERSION, layout: 'LONG' })
  assert.equal(payload.notes, null)
})

test('componentColumns is only emitted for wide-layout types', () => {
  const wide = buildMappingPayload({
    type: 'SALARY_ENTITLEMENTS',
    columns: { employeeCode: 'Code' },
    options: { layout: 'WIDE' },
    components: [{ code: 'basic', header: 'Basic' }, { code: '', header: '' }],
  })
  assert.deepEqual(wide.columnMapping.componentColumns, { BASIC: 'Basic' })

  const narrow = buildMappingPayload({
    type: 'EMPLOYEE_MASTER',
    columns: { employeeCode: 'Code' },
    options: {},
    components: [{ code: 'BASIC', header: 'Basic' }],
  })
  assert.equal('componentColumns' in narrow.columnMapping, false)
})

test('usedHeadersFor excludes the field and component under edit', () => {
  const draft = {
    columns: { employeeCode: 'Code', amount: 'Gross' },
    components: [{ code: 'BASIC', header: 'Basic' }],
  }

  const forAmount = usedHeadersFor(draft, 'amount', -1)
  assert.equal(forAmount.has('Gross'), false)
  assert.equal(forAmount.has('Code'), true)
  assert.equal(forAmount.has('Basic'), true)

  const forComponent = usedHeadersFor(draft, null, 0)
  assert.equal(forComponent.has('Basic'), false)
  assert.equal(forComponent.has('Code'), true)
})

test('validation gating reports missing mappings and accepts complete supported sheet types', () => {
  const base = {
    type: 'SALARY_ENTITLEMENTS',
    options: { layout: 'LONG' },
    columns: {
      hrmsId: 'HRMS ID',
      componentCode: 'Component code',
      amount: 'Amount',
      effectiveFrom: 'Effective from',
    },
  }
  assert.equal(canValidateSheet(base), true)
  assert.equal(canValidateSheet({ ...base, options: { layout: 'WIDE' } }), false)
  assert.equal(validationBlocker({ ...base, type: 'EMPLOYEE_MASTER' }), 'Map Employee name.')
  assert.equal(canValidateSheet({
    type: 'EMPLOYEE_MASTER',
    columns: { employeeCode: 'Employee code', employeeName: 'Employee name', division: 'Division' },
  }), true)

  const revision = {
    type: 'SALARY_REVISIONS',
    columns: { employeeCode: 'Employee code', componentCode: 'Component', amount: 'Amount', effectiveFrom: 'Effective from' },
  }
  assert.equal(canValidateSheet(revision), true)

  const wideCombined = {
    type: 'EMPLOYEE_MASTER_AND_COMPONENTS',
    options: { layout: 'WIDE' },
    columns: { hrmsId: 'HRMS ID', employeeName: 'Employee name', division: 'Division', effectiveFrom: 'Effective from' },
    components: [{ code: 'BASIC_PAY', header: 'Basic pay' }],
  }
  assert.equal(canValidateSheet(wideCombined), true)
  assert.equal(validationBlocker({
    ...wideCombined,
    columns: { hrmsId: 'HRMS ID', employeeName: 'Employee name' },
  }), 'Map Division code or name, or set a default Division.')
  assert.equal(canValidateSheet({
    ...wideCombined,
    components: [],
  }), false)
  assert.equal(validationBlocker({
    ...wideCombined,
    columns: { employeeName: 'Employee name' },
  }), 'Map Division code or name, or set a default Division.')
  assert.equal(canValidateSheet({ ...base, columns: { hrmsId: 'HRMS ID' } }), false)
})

test('stepStates marks upload active before a job exists', () => {
  const states = stepStates({ job: null, analysis: null, drafts: {}, workflow: null })
  assert.equal(states.upload, 'active')
  assert.equal(states.analyse, '')
})

test('applyAutoMap fills columns, merges component suggestions, and applies suggested type when unset', () => {
  const draft = {
    type: '',
    columns: {},
    components: [{ code: 'BASIC', header: '' }],
    options: {},
    mappingResult: { saved: true },
    validation: { validRows: 1 },
  }
  const autoMap = {
    importType: 'SALARY_ENTITLEMENTS',
    structureSignature: 'a'.repeat(64),
    fields: [
      { field: 'employeeCode', sourceHeader: 'Emp Code', confidence: 'REVIEW' },
      { field: 'amount', sourceHeader: null, confidence: 'UNMATCHED' },
    ],
    components: [{ componentCode: 'BASIC', sourceHeader: 'Basic Pay' }],
  }

  const result = applyAutoMap(draft, autoMap)

  assert.equal(result.type, 'SALARY_ENTITLEMENTS')
  assert.deepEqual(result.columns, { employeeCode: 'Emp Code' })
  assert.deepEqual(result.components, [{ code: 'BASIC', header: 'Basic Pay' }])
  assert.equal(result.mappingResult, null)
  assert.equal(result.validation, null)
  assert.equal(result.autoMapResult.structureSignature, 'a'.repeat(64))
})

test('applyAutoMap never maps one source header to both a field and a component', () => {
  const draft = { columns: {}, components: [], options: {} }
  const autoMap = {
    importType: 'EMPLOYEE_MASTER_AND_COMPONENTS',
    fields: [
      { field: 'hrmsId', sourceHeader: 'HRMS_ID', confidence: 'REVIEW' },
      { field: 'gpf', sourceHeader: 'GPF', confidence: 'REVIEW' },
    ],
    components: [{ componentCode: 'GPF', sourceHeader: 'GPF' }],
  }

  const result = applyAutoMap(draft, autoMap)

  assert.deepEqual(result.columns, { hrmsId: 'HRMS_ID' })
  assert.deepEqual(result.components, [{ code: 'GPF', header: 'GPF' }])
})

test('profileFromDraft drops blank components and round-trips through applyProfile', () => {
  const draft = {
    columns: { employeeCode: 'Emp Code' },
    components: [{ code: 'BASIC', header: 'Basic' }, { code: '', header: 'Ignored' }],
    options: { layout: 'LONG' },
  }

  const profile = profileFromDraft(draft)
  assert.deepEqual(profile.columnMapping.fields, { employeeCode: 'Emp Code' })
  assert.deepEqual(profile.columnMapping.components, [{ code: 'BASIC', header: 'Basic' }])
  assert.deepEqual(profile.options, { layout: 'LONG' })

  Object.assign(profile, { schemaVersion: CONTRACT_VERSION, importType: 'SALARY_ENTITLEMENTS', structureSignature: 'current' })
  const restored = applyProfile({ type: 'SALARY_ENTITLEMENTS', autoMapResult: { structureSignature: 'current' }, columns: {}, components: [{ code: '', header: '' }], options: {} }, profile)
  assert.equal(restored.columns.employeeCode, 'Emp Code')
  assert.deepEqual(restored.components, [{ code: 'BASIC', header: 'Basic' }])
  assert.equal(restored.options.layout, 'LONG')
})


test('WIDE alternatives, defaults and empty component rows follow the shared contract', () => {
  const wide = { type: 'SALARY_ENTITLEMENTS', columns: { hrmsId: 'HRMS' }, options: { layout: 'WIDE', effectiveFromDefault: '2026-10-01' }, components: [{code:'',header:''},{code:'BASIC',header:'Basic'}] }
  assert.equal(validationBlocker(wide), '')
  assert.equal(fieldRequirement(wide, 'hrmsId'), 'One required alternative')
  assert.equal(fieldRequirement(wide, 'employeeCode'), 'Alternative supplied')
  assert.equal(fieldRequirement(wide, 'componentCode'), 'Optional')
  assert.equal(fieldRequirement(wide, 'category'), 'Optional')
  assert.equal(fieldRequirement(wide, 'effectiveFrom'), 'Alternative supplied')
  const registration = { type: 'EMPLOYEE_MASTER', columns: {employeeName:'Name'}, options:{divisionDefault:'IT-D1'} }
  assert.equal(validationBlocker(registration), '')
  assert.equal(fieldRequirement(registration,'hrmsId'), 'Optional')
  assert.equal(fieldRequirement(registration,'division'), 'Alternative supplied')
  assert.match(validationBlocker({...wide, components:[{code:'BASIC',header:''}]}), /unfinished/)
})
test('saved mappings cannot cross a contract, structure or operation change', () => {
  const draft = {type:'SALARY_ENTITLEMENTS',autoMapResult:{structureSignature:'current'}}
  const profile = {schemaVersion:CONTRACT_VERSION,importType:draft.type,structureSignature:'current',columnMapping:{}}
  assert.doesNotThrow(() => applyProfile(draft,profile))
  for (const changed of [{schemaVersion:1},{structureSignature:'old'},{importType:'EMPLOYEE_MASTER'}]) assert.throws(() => applyProfile(draft,{...profile,...changed}), /changed/)
})

test('preparation describes workbook content and respects the chosen layout', () => {
  const wide = preparationChecklist('EMPLOYEE_MASTER_AND_COMPONENTS', 'WIDE')
  assert.ok(wide.some(text => text.includes('Employee name')))
  assert.ok(wide.some(text => text.includes('default Division')))
  assert.ok(wide.some(text => text.includes('T-####')))
  assert.ok(wide.some(text => text.includes('component column')))
  assert.ok(wide.every(text => !text.startsWith('Map ')))
  const long = preparationChecklist('EMPLOYEE_MASTER_AND_COMPONENTS', 'LONG')
  assert.ok(long.some(text => text.includes('component code and amount')))
  assert.ok(long.every(text => !text.includes('component column')))
  assert.ok(preparationChecklist('EMPLOYEE_MASTER').every(text => !text.includes('component')))
})

test('context defaults respect supported options and WIDE hides LONG fields', async () => {
  const { contextualMappingDefaults, visibleMappingFields } = await import('./importMapping.js')
  const context = { period: { id: 9, startDate: '2026-12-01' }, division: { code: 'D-01', name: 'Division 1' } }
  assert.deepEqual(contextualMappingDefaults('SALARY_ENTITLEMENTS', context), { effectiveFromDefault: '2026-12-01' })
  assert.deepEqual(contextualMappingDefaults('EMPLOYEES_AND_MONTHLY_PAYROLL', context), { payrollPeriodId: '9', divisionDefault: 'D-01' })
  assert.deepEqual(contextualMappingDefaults('EMPLOYEE_MASTER', context), { divisionDefault: 'D-01' })
  assert.ok(!visibleMappingFields({ type: 'SALARY_ENTITLEMENTS', options: { layout: 'WIDE' } }).some(([key]) => ['componentCode', 'amount'].includes(key)))
  assert.ok(visibleMappingFields({ type: 'SALARY_ENTITLEMENTS', options: { layout: 'LONG' } }).some(([key]) => key === 'amount'))
})

test('switching layouts clears incompatible hidden mappings without losing identity or defaults', async () => {
  const { changeMappingLayout } = await import('./importMapping.js')
  const draft = { columns: { hrmsId: 'ID', amount: 'Amount', componentCode: 'Code' }, options: { effectiveFromDefault: '2026-12-01' }, components: [{ code: 'BASIC', header: 'Basic' }], mappingResult: {}, validation: {} }
  const wide = changeMappingLayout(draft, 'WIDE')
  assert.deepEqual(wide.columns, { hrmsId: 'ID' })
  assert.equal(wide.options.effectiveFromDefault, '2026-12-01')
  assert.deepEqual(changeMappingLayout(wide, 'LONG').components, [{ code: '', header: '' }])
  assert.equal(wide.validation, null)
  assert.equal(draft.columns.amount, 'Amount')
})
