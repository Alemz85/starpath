'use client'

import { useState, useEffect, useId, useRef } from 'react'
import { CheckCircle2, Loader2, Plus, X, ChevronUp, ChevronDown } from 'lucide-react'
import { ipc } from '@/lib/ipc'
import { Tip } from '@/components/ui/tooltip'
import { StableLabel } from '../StableLabel'

interface ProfileForm {
  full_name: string
  email: string
  phone: string
  location: string
  linkedin: string
  comp_target: string
  comp_currency: string
  target_cities: string[]
}

const INPUT_CLASS =
  'w-full px-3 h-9 bg-bg-base border border-border-default focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15 rounded-md text-[13px] text-text-1 placeholder:text-text-4 transition-[border-color,box-shadow] aria-[invalid=true]:border-danger'

// A plain email shape check: one at-sign, a dotted domain. The form only asks
// for name and email, so this is the one inline validation it needs.
const looksLikeEmail = (v: string) => {
  const t = v.trim()
  const at = t.indexOf('@')
  if (at < 1 || at !== t.lastIndexOf('@') || /\s/.test(t)) return false
  const domain = t.slice(at + 1)
  const dot = domain.lastIndexOf('.')
  return dot > 0 && dot < domain.length - 1
}

// Defined at module level: a component declared inside the step's render
// is a new type on every keystroke, which remounts the input and drops focus.
function Field({
  label, value, onChange, placeholder, type = 'text', required = false, hint,
  autoComplete, spellCheck, error, inputRef,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder: string
  type?: string
  required?: boolean
  hint?: string
  autoComplete?: string
  spellCheck?: boolean
  error?: string | null
  inputRef?: React.Ref<HTMLInputElement>
}) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="flex items-baseline gap-1.5 mb-1.5">
        <span className="text-[12px] text-text-2 font-medium">{label}</span>
        {required && <span className="text-[10px] text-accent font-mono">required</span>}
        {hint && !required && <span className="text-[10.5px] text-text-4">· {hint}</span>}
      </label>
      <input
        ref={inputRef}
        id={id}
        type={type}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        spellCheck={spellCheck}
        required={required}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        className={INPUT_CLASS}
      />
      {error && (
        <p id={`${id}-error`} className="mt-1.5 text-label text-danger">{error}</p>
      )}
    </div>
  )
}

export function StepProfile({ onComplete }: { onComplete: () => void }) {
  const [form, setForm] = useState<ProfileForm>({
    full_name: '', email: '', phone: '', location: '', linkedin: '',
    comp_target: '', comp_currency: 'EUR',
    target_cities: [],
  })
  const [cityInput, setCityInput] = useState('')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  // The email error shows once the field has been left (or Save tried), never
  // while the person is still typing it.
  const [emailTouched, setEmailTouched] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const cityId = useId()

  // Pre-fill from existing profile.yml if it exists
  useEffect(() => {
    ipc.readFile('user/profile.yml').then(raw => {
      if (!raw) return
      const extract = (key: string) => raw.match(new RegExp(`${key}:\\s*["']?([^"'\\n]+)["']?`))?.[1]?.trim()
      // Pull preferred_cities[] under the location: block.
      const citiesBlock = raw.match(/preferred_cities:\s*\n([\s\S]*?)(?=\n\w|\n#|$)/)?.[1] ?? ''
      const cities = [...citiesBlock.matchAll(/^\s*-\s+["']?([^"'\n]+)["']?/gm)]
        .map(m => m[1].trim()).filter(Boolean)
      setForm(f => ({
        ...f,
        full_name:     extract('full_name') ?? f.full_name,
        email:         extract('email')     ?? f.email,
        phone:         extract('phone')     ?? f.phone,
        location:      extract('location')  ?? f.location,
        linkedin:      extract('linkedin')  ?? f.linkedin,
        target_cities: cities.length ? cities : f.target_cities,
      }))
    }).catch(() => { /* no profile yet: start empty */ })
  }, [])

  const addCity = () => {
    const v = cityInput.trim()
    if (v && !form.target_cities.some(c => c.toLowerCase() === v.toLowerCase())) {
      setForm(f => ({ ...f, target_cities: [...f.target_cities, v] }))
    }
    setCityInput('')
  }
  const removeCity = (c: string) =>
    setForm(f => ({ ...f, target_cities: f.target_cities.filter(x => x !== c) }))
  const moveCity = (c: string, dir: -1 | 1) =>
    setForm(f => {
      const i = f.target_cities.indexOf(c)
      if (i === -1) return f
      const j = i + dir
      if (j < 0 || j >= f.target_cities.length) return f
      const next = [...f.target_cities]
      ;[next[i], next[j]] = [next[j], next[i]]
      return { ...f, target_cities: next }
    })

  const set = (key: Exclude<keyof ProfileForm, 'target_cities'>) => (v: string) =>
    setForm(f => ({ ...f, [key]: v }))

  const canSave = !!(form.full_name.trim() && form.email.trim())
  const emailError = form.email.trim() && !looksLikeEmail(form.email)
    ? 'Enter an email like name@example.com.'
    : null

  const handleSave = async () => {
    if (!canSave || saving || saved) return
    if (emailError) {
      setEmailTouched(true)
      emailRef.current?.focus()
      return
    }
    setSaving(true)
    setSaveError(null)

    try {
      let raw = await ipc.readFile('user/profile.yml')
      if (!raw || raw.trim().length < 20) {
        raw = `candidate:\n  full_name: ""\n  email: ""\n  phone: ""\n  location: ""\n  linkedin: ""\n\ncomp:\n  target_range: ""\n  currency: "EUR"\n\ntargeting:\n  roles: []\n  seniority: "Mid"\n  remote: "preferred"\n`
      }

      const patch = (yaml: string, key: string, val: string) =>
        yaml.replace(new RegExp(`(  ${key}:\\s*)["']?[^"'\\n]*["']?`), `$1"${val}"`)

      let updated = raw
      updated = patch(updated, 'full_name', form.full_name)
      updated = patch(updated, 'email',     form.email)
      if (form.phone)    updated = patch(updated, 'phone',    form.phone)
      if (form.location) updated = patch(updated, 'location', form.location)
      if (form.linkedin) updated = patch(updated, 'linkedin', form.linkedin)
      if (form.comp_target) {
        updated = updated.replace(
          /(target_range:\s*)["']?[^"'\n]*["']?/,
          `$1"${form.comp_target}"`
        )
        updated = updated.replace(
          /(currency:\s*)["']?[^"'\n]*["']?/,
          `$1"${form.comp_currency}"`
        )
      }
      // Target locations → location.preferred_cities. The block may not
      // exist yet on a fresh profile; insert under location: if missing,
      // append a new location: block if even that's missing.
      if (form.target_cities.length > 0) {
        const block = form.target_cities.map(c => `    - "${c}"`).join('\n') + '\n'
        const blockRe = /(  preferred_cities:\s*\n)([\s\S]*?)(?=\n\w|\n#|$)/
        if (updated.match(blockRe)) {
          updated = updated.replace(blockRe, `$1${block}`)
        } else if (updated.match(/^location:\s*\n/m)) {
          updated = updated.replace(/(^location:\s*\n(?:  [^\n]+\n)+)/m, m0 => `${m0.trimEnd()}\n  preferred_cities:\n${block}`)
        } else {
          updated += `\nlocation:\n  preferred_cities:\n${block}`
        }
      }

      await ipc.writeFile('user/profile.yml', updated)
      setSaving(false)
      setSaved(true)
      setTimeout(onComplete, 600)
    } catch (err) {
      setSaving(false)
      const detail = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : ''
      setSaveError(`Your profile could not be saved${detail ? ` (${detail})` : ''}. Check the folder is writable, then try again.`)
    }
  }

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!form.full_name.trim()) { nameRef.current?.focus(); return }
    if (!form.email.trim()) { emailRef.current?.focus(); return }
    void handleSave()
  }

  return (
    // A form, so Enter in any field saves (the city field keeps Enter for
    // adding a city).
    <form className="space-y-7" onSubmit={onSubmit} noValidate>
      <div>
        <h2 className="text-[26px] font-semibold text-text-1 leading-tight mb-3 text-balance">
          Tell us about you
        </h2>
        <p className="text-[14px] text-text-3 leading-relaxed text-pretty">
          The basics used across evaluations, generated CVs, and outreach drafts.
          Only name and email are required to move on — the rest you can fill in
          later from Settings.
        </p>
      </div>

      <div>
        <p className="text-[10px] uppercase tracking-[0.12em] text-text-4 font-semibold mb-3">
          Identity
        </p>
        <div className="grid grid-cols-2 gap-3.5">
          <Field label="Full name" value={form.full_name} onChange={set('full_name')}
            placeholder="Jane Smith…" autoComplete="name" spellCheck={false} required inputRef={nameRef} />
          <div onBlur={() => { if (form.email.trim()) setEmailTouched(true) }}>
            <Field label="Email" value={form.email} onChange={set('email')}
              placeholder="you@example.com…" type="email" autoComplete="email" spellCheck={false} required
              inputRef={emailRef} error={emailTouched ? emailError : null} />
          </div>
          <Field label="Phone" value={form.phone} onChange={set('phone')}
            placeholder="+1 555 123 4567…" type="tel" autoComplete="tel" hint="optional" />
          <Field label="Location" value={form.location} onChange={set('location')}
            placeholder="City, Country…" autoComplete="address-level2" hint="optional" />
          <div className="col-span-2">
            <Field label="LinkedIn URL" value={form.linkedin} onChange={set('linkedin')}
              placeholder="linkedin.com/in/yourname…" type="url" autoComplete="url" spellCheck={false} hint="optional" />
          </div>
        </div>
      </div>

      <div>
        <p className="text-[10px] uppercase tracking-[0.12em] text-text-4 font-semibold mb-3">
          Compensation target
        </p>
        <div className="grid grid-cols-[1fr_120px] gap-3.5">
          <Field label="Target range" value={form.comp_target} onChange={set('comp_target')}
            placeholder="€45K–60K…" autoComplete="off" spellCheck={false} hint="rough number is fine" />
          <Field label="Currency" value={form.comp_currency} onChange={set('comp_currency')}
            placeholder="EUR" autoComplete="off" spellCheck={false} />
        </div>
      </div>

      <div>
        <label htmlFor={cityId} className="block text-[10px] uppercase tracking-[0.12em] text-text-4 font-semibold mb-3">
          Target locations <span className="tracking-normal text-text-4 normal-case">· cities you&apos;d actually relocate to, in priority order</span>
        </label>
        <div className="flex flex-wrap gap-2 mb-3 min-h-[34px]">
          {form.target_cities.length === 0 ? (
            <span className="text-[12px] text-text-4 italic self-center">No target locations yet.</span>
          ) : (
            form.target_cities.map((c, i) => (
              <span key={c} className="inline-flex items-center gap-1 pl-2.5 pr-0.5 py-1 rounded-lg bg-info/10 border border-info/30 text-info text-[12px] font-medium min-w-0 max-w-full">
                <span className="font-mono text-info/60 text-[10px] mr-0.5">#{i + 1}</span>
                <span className="truncate" title={c}>{c}</span>
                {/* The glyphs stay small; the ::after widens each hit area to
                    the chip's full height without changing the chip. */}
                <Tip label="Move up">
                  <button
                    type="button"
                    onClick={() => moveCity(c, -1)}
                    disabled={i === 0}
                    aria-label={`Move ${c} up`}
                    className="relative shrink-0 opacity-50 hover:opacity-100 focus-visible:opacity-100 disabled:opacity-15 disabled:cursor-not-allowed transition-opacity p-0.5 after:absolute after:inset-x-0 after:-inset-y-1.5"
                  >
                    <ChevronUp size={11} aria-hidden />
                  </button>
                </Tip>
                <Tip label="Move down">
                  <button
                    type="button"
                    onClick={() => moveCity(c, 1)}
                    disabled={i === form.target_cities.length - 1}
                    aria-label={`Move ${c} down`}
                    className="relative shrink-0 opacity-50 hover:opacity-100 focus-visible:opacity-100 disabled:opacity-15 disabled:cursor-not-allowed transition-opacity p-0.5 after:absolute after:inset-x-0 after:-inset-y-1.5"
                  >
                    <ChevronDown size={11} aria-hidden />
                  </button>
                </Tip>
                <Tip label="Remove">
                  <button
                    type="button"
                    onClick={() => removeCity(c)}
                    aria-label={`Remove ${c}`}
                    className="relative shrink-0 opacity-50 hover:opacity-100 focus-visible:opacity-100 transition-opacity p-0.5 after:absolute after:inset-x-0 after:-inset-y-1.5"
                  >
                    <X size={10} aria-hidden />
                  </button>
                </Tip>
              </span>
            ))
          )}
        </div>
        <div className="flex gap-2">
          <input
            id={cityId}
            value={cityInput}
            onChange={e => setCityInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addCity() }
              // Backspace in the empty box takes back the last city, like the
              // Database search box does with its chips.
              else if (e.key === 'Backspace' && !cityInput && form.target_cities.length > 0) {
                removeCity(form.target_cities[form.target_cities.length - 1])
              }
            }}
            placeholder="Add a city (e.g. Lyon, Vienna, Berlin) and press Enter…"
            autoComplete="off"
            className="flex-1 min-w-0 px-3 h-9 bg-bg-base border border-border-default focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/15 rounded-md text-[13px] text-text-1 placeholder:text-text-4 transition-[border-color,box-shadow]"
          />
          <button
            type="button"
            onClick={addCity}
            disabled={!cityInput.trim()}
            className="flex items-center gap-1 px-3 h-9 bg-accent/15 border border-accent/30 text-accent-text text-[12px] rounded-md enabled:hover:bg-accent/25 disabled:opacity-40 transition-colors"
          >
            <Plus size={11} aria-hidden />
            Add
          </button>
        </div>
      </div>

      <div className="flex items-center justify-end gap-3 pt-1">
        {saveError ? (
          <p className="text-[12px] text-danger text-pretty min-w-0" role="alert">{saveError}</p>
        ) : !canSave && (
          <p className="text-[12px] text-text-4">Add your name and email to continue</p>
        )}
        <button
          type="submit"
          disabled={!canSave || saving || saved}
          aria-busy={saving || undefined}
          className="shrink-0 inline-flex items-center gap-2 px-5 py-2.5 bg-accent enabled:hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed enabled:active:scale-[0.97] text-white rounded-pill transition-[background-color,box-shadow,transform,opacity] font-medium text-[14px] shadow-pill enabled:hover:shadow-pill-hover"
        >
          {saving && <Loader2 size={14} className="animate-spin" aria-hidden />}
          {saved && <CheckCircle2 size={15} aria-hidden />}
          <StableLabel label={saved ? 'Saved' : saving ? 'Saving…' : 'Save profile'} reserve="Save profile" />
        </button>
      </div>
    </form>
  )
}
