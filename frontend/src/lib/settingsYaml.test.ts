import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from 'js-yaml'
import {
  addCompany, applyListEdit, applyPortalsEdits, mergeListEdits, parseCompanies, readPortalsForm, readYamlList,
  applyDreamEdit, readDreamCompanies, writeYamlList,
  LANG_BLOCKLIST, NEGATIVE_KEYWORDS, PREFERRED_CITIES, PRIMARY_ROLES,
} from '@/lib/settingsYaml'

type Any = Record<string, any>
const y = (s: string) => load(s) as Any

const PORTALS = `# Portals
search_templates:
  roles_default: '("Analyst")'

title_filter:
  positive:
    - "Analyst"
    - Consultant   # broad

    # programmes
    - 'Graduate'
  negative:
    # seniority
    - "Senior"
    - "Head of"

    # functions
    - "Nurse"
    - "Strategy Manager"
    - "Senior"

    # added by hand
    - "Women's Shoes"
  seniority_boost:
    - "Junior"

lang_blocklist:
  - "fluent Danish"

  # Nordic
  - "fluent Finnish"

search_queries:
  - name: Contoso
    query: 'site:contoso.test'
    enabled: false

tracked_companies:

  # -- first group --
  - name: Contoso
    careers_url: https://contoso.test/careers
    api: https://contoso.test/api
    notes: "Lyon"
    enabled: true

  # -- second group --
  - name: "Nimbus Robotics"
    careers_url: https://nimbus.test

company_domains:
  contoso: contoso.test
`

test('a save with nothing changed leaves portals.yml byte for byte', () => {
  const form = readPortalsForm(PORTALS)
  assert.equal(form.negative.length, 6, 'items after a blank line and a comment are read too')
  assert.deepEqual(form.positive, ['Analyst', 'Consultant', 'Graduate'])
  assert.equal(form.negative[5], "Women's Shoes")
  assert.equal(applyPortalsEdits(PORTALS, form, form), PORTALS)
})

test('a removed keyword is gone across groups, its duplicates included; the rest stays', () => {
  const form = readPortalsForm(PORTALS)
  const drop = new Set(['Senior', 'Strategy Manager'])
  const out = applyPortalsEdits(PORTALS, form, {
    ...form, negative: [...form.negative.filter(k => !drop.has(k)), 'Dentist "locum"'],
  })
  const want = y(PORTALS)
  want.title_filter.negative = ['Head of', 'Nurse', "Women's Shoes", 'Dentist "locum"']
  assert.deepEqual(y(out), want)
  for (const c of ['# seniority', '# functions', '# added by hand']) assert.ok(out.includes(c), c)
})

test('every keyword can be removed one at a time, and the language list saves the same way', () => {
  const form = readPortalsForm(PORTALS)
  for (const k of new Set(form.negative)) {
    const out = applyPortalsEdits(PORTALS, form, { ...form, negative: form.negative.filter(x => x !== k) })
    assert.ok(!y(out).title_filter.negative.includes(k), k)
    assert.deepEqual(y(out).title_filter.positive, form.positive)
  }
  const lang = applyPortalsEdits(PORTALS, form, { ...form, lang: ['fluent Danish', 'fluent Czech'] })
  assert.deepEqual(y(lang).lang_blocklist, ['fluent Danish', 'fluent Czech'])
  assert.deepEqual(y(lang).search_queries, y(PORTALS).search_queries)
})

test('the last key in the file, empty lists and flow lists', () => {
  const last = 'title_filter:\n  positive: ["Analyst", Lead]\n  negative:\n    - "Senior"\n\n    - "Nurse"'
  assert.deepEqual(readPortalsForm(last).positive, ['Analyst', 'Lead'])
  assert.deepEqual(y(writeYamlList(last, NEGATIVE_KEYWORDS, ['Nurse', 'Chef'])).title_filter.negative, ['Nurse', 'Chef'])
  const none = writeYamlList(last, NEGATIVE_KEYWORDS, [])
  assert.deepEqual(y(none).title_filter.negative, [])
  assert.deepEqual(y(writeYamlList(none, NEGATIVE_KEYWORDS, ['Chef'])).title_filter, { positive: ['Analyst', 'Lead'], negative: ['Chef'] })
  assert.deepEqual(y(writeYamlList('a: 1\n', LANG_BLOCKLIST, ['x'])), { a: 1, lang_blocklist: ['x'] })
})

test('companies: toggle and remove touch one entry, never the sections around it', () => {
  const form = readPortalsForm(PORTALS)
  assert.deepEqual(form.companies.map(c => [c.name, c.enabled, c.scan_method]), [['Contoso', true, 'api'], ['Nimbus Robotics', true, 'unknown']])
  const off = applyPortalsEdits(PORTALS, form, { ...form, companies: form.companies.map(c => ({ ...c, enabled: false })) })
  const want = y(PORTALS)
  want.tracked_companies.forEach((c: Any) => { c.enabled = false })
  assert.deepEqual(y(off), want)
  const removed = applyPortalsEdits(PORTALS, form, { ...form, companies: form.companies.slice(0, 1) })
  const want2 = y(PORTALS)
  want2.tracked_companies.pop()
  assert.deepEqual(y(removed), want2, 'the last company goes, the section after it stays')
})

test('a company added since the page loaded survives a keyword save', () => {
  const form = readPortalsForm(PORTALS)
  const onDisk = addCompany(PORTALS, 'Fabrikam: Labs', 'https://fabrikam.test/jobs').replace('scan_method: websearch', 'api: https://fabrikam.test/api')
  assert.deepEqual(y(onDisk).company_domains, y(PORTALS).company_domains)
  const out = applyPortalsEdits(onDisk, form, { ...form, positive: [...form.positive, 'Trainee'] })
  assert.equal(parseCompanies(out)[2].name, 'Fabrikam: Labs')
  assert.equal(parseCompanies(out)[2].scan_method, 'api')
  assert.deepEqual(y(out).title_filter.positive, ['Analyst', 'Consultant', 'Graduate', 'Trainee'])
})

for (const pad of ['  ', '    ']) {
  test(`dream companies keep their details at ${pad.length}-space items`, () => {
    const text = [
      'target_roles:', '  primary:', '    - "Analyst"', 'calibration:', '  dream_companies:',
      `${pad}- name: Contoso`, `${pad}  functions: strategy, data`, `${pad}  priority: high`, `${pad}  note: "from: a friend"`,
      `${pad}- name: "Nimbus Robotics"`, `${pad}  priority: medium`,
      '', 'location:', '  preferred_cities:', '    - Lyon', '    - Porto', '    - Ghent', '  city: Lyon', '',
    ].join('\n')
    const names = readDreamCompanies(text)
    assert.deepEqual(names, ['Contoso', 'Nimbus Robotics'])
    assert.equal(applyDreamEdit(text, names, names), text)
    const out = applyDreamEdit(text, names, ['Contoso', 'Fabrikam'])
    const want = y(text)
    want.calibration.dream_companies[1] = 'Fabrikam'
    assert.deepEqual(y(out), want)
    assert.deepEqual(y(writeYamlList(text, PREFERRED_CITIES, ['Ghent', 'Lyon'])).location, { preferred_cities: ['Ghent', 'Lyon'], city: 'Lyon' })
  })
}

test('dream companies: Settings edits the list the scorer reads, moving one that sits in the old place', () => {
  const old = 'target_roles:\n  dream_companies:\n    - name: Contoso\n      note: why\ncalibration:\n  brand_affinity_companies: ["Tailspin Toys"]\n'
  assert.deepEqual(readDreamCompanies(old), ['Contoso'])
  const out = applyDreamEdit(old, ['Contoso'], ['Contoso', 'Fabrikam'])
  assert.deepEqual(y(out).calibration, { dream_companies: ['Contoso', 'Fabrikam'], brand_affinity_companies: ['Tailspin Toys'] })
  assert.deepEqual(readDreamCompanies(out), ['Contoso', 'Fabrikam'], 'the old list no longer counts')
  const inline = 'calibration:\n  dream_companies: ["Contoso"]\ntarget_roles:\n  dream_companies:\n    - name: Litware\n'
  assert.deepEqual(readDreamCompanies(inline), ['Contoso'])
  assert.deepEqual(y(applyDreamEdit(inline, ['Contoso'], [])).calibration.dream_companies, [])
})

test('two Settings sections saved in turn both land', () => {
  const loaded = 'target_roles:\n  primary:\n    - "Analyst"\nlocation:\n  preferred_cities:\n    - "Lyon"\n'
  const cities = applyListEdit(loaded, PREFERRED_CITIES, ['Lyon'], ['Lyon', 'Porto'])
  const both = applyListEdit(cities, PRIMARY_ROLES, ['Analyst'], ['Analyst', 'Consultant'])
  assert.deepEqual(y(both), { target_roles: { primary: ['Analyst', 'Consultant'] }, location: { preferred_cities: ['Lyon', 'Porto'] } })
})

test('mergeListEdits keeps what appeared on disk, and what the user removed stays removed', () => {
  assert.deepEqual(mergeListEdits(['a', 'b'], ['a', 'c'], ['a', 'b', 'd']), ['a', 'c', 'd'])
  assert.deepEqual(mergeListEdits(['a', 'b'], ['b', 'a'], ['a', 'b']), ['b', 'a'])
  assert.deepEqual(mergeListEdits(['a', 'b'], ['a', 'b'], ['b']), ['b'])
  assert.deepEqual(mergeListEdits(['a', 'b', 'c'], ['a', 'b'], ['a', 'c']), ['a'])
})
