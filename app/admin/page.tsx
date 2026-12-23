'use client'
import { useState, useEffect } from 'react'
import { supabase } from '../supabase'
import { pageAll } from '../lib/paged-read'
import Papa from 'papaparse'
import * as XLSX from 'xlsx'
import { LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts'
import { useResolvedLogo } from '../lib/logo'
// escapeIlikeValue went with the inline cascade (2026-10-15) — the route
// does its own property-scoped writes server-side.
import { nameMetacharError } from '../lib/supabase-query-escape'
import { validateCompanyExists } from '../lib/company-validate'
import { guardEmail } from '../lib/email-guard'
import PropertyCascadeDialog from '../components/PropertyCascadeDialog'
import CredentialsModal from '../components/CredentialsModal'
import { generateTempPassword } from '../lib/temp-password'
import { formatTimestamp } from '../lib/format-time'
import {
  AUDIT_NOISY_ACTIONS, auditCoverageLine, auditEmptyMessage, auditFloorFor,
  countAuditAction, fetchAuditPage, matchesAuditSearch,
} from '../lib/audit-log-view'

// Permit-tier helpers (Slice 1 Commit 2 Part B).
//
// UNIT CONVENTION: flat scalar pricing columns store dollars (NUMERIC);
// permit_tiers JSONB inner-band rates store cents (integer). Dollars
// surface in UI inputs everywhere; the ×100 / ÷100 conversion happens
// ONLY at the tier-editor boundary (load/save). See migration
// 20260626_platform_settings_3tier_pricing.sql header for the rationale.
interface PermitTier { up_to: number | null; rate_cents: number }

function validatePermitTiers(tiers: PermitTier[]): string | null {
  if (!Array.isArray(tiers) || tiers.length === 0) {
    return 'Permit tiers must have at least 1 band.'
  }
  for (let i = 0; i < tiers.length - 1; i++) {
    if (tiers[i].up_to == null) return `Band ${i + 1}: only the LAST band may have up_to = ∞ (null).`
    if (!(tiers[i].up_to! > 0)) return `Band ${i + 1}: up_to must be > 0.`
    if (i > 0 && tiers[i].up_to! <= tiers[i - 1].up_to!) {
      return `Band ${i + 1}: up_to (${tiers[i].up_to}) must be strictly greater than the previous band's up_to (${tiers[i - 1].up_to}).`
    }
  }
  if (tiers[tiers.length - 1].up_to !== null) {
    return `Last band must have up_to = ∞ (null) to cover unlimited permits.`
  }
  for (let i = 0; i < tiers.length; i++) {
    if (!(tiers[i].rate_cents > 0)) return `Band ${i + 1}: rate must be > $0.`
  }
  return null
}

// Computes the graduated total in cents for a given approved-permit count.
// Walks each band, charging in_band_count × band_rate_cents until the
// count is exhausted. Used by the Monthly Bill Calculator preview.
function computePermitTotalCents(count: number, tiers: PermitTier[]): number {
  if (count <= 0 || !Array.isArray(tiers) || tiers.length === 0) return 0
  let total = 0
  let remaining = count
  let prevUpTo = 0
  for (const tier of tiers) {
    const bandCapacity = tier.up_to === null ? remaining : Math.max(0, tier.up_to - prevUpTo)
    const inBand = Math.min(remaining, bandCapacity)
    if (inBand <= 0) break
    total += inBand * tier.rate_cents
    remaining -= inBand
    prevUpTo = tier.up_to ?? Infinity
    if (remaining <= 0) break
  }
  return total
}

export default function AdminPortal() {
  const resolvedLogo = useResolvedLogo()
  const [adminEmail, setAdminEmail] = useState('')
  const [credentials, setCredentials] = useState<{ email: string; password: string } | null>(null)
  // The property cascade dialog's target, or null when closed.
  const [cascade, setCascade] = useState<{ property: { id: number; name: string }; active: boolean; company: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState('companies')

  const [companies, setCompanies] = useState<any[]>([])
  const [companySearch, setCompanySearch] = useState('')
  const [showAddCompany, setShowAddCompany] = useState(false)
  const [editingCompany, setEditingCompany] = useState<any>(null)
  const [newCompany, setNewCompany] = useState({ name:'', address:'', phone:'', email:'', is_active:true, display_name:'', logo_url:'', support_phone:'', support_email:'', support_website:'', tier_type:'enforcement', tier:'legacy', theme:'gold', tdlr_license_number:'' })

  const [properties, setProperties] = useState<any[]>([])
  const [propertySearch, setPropertySearch] = useState('')
  const [showAddProperty, setShowAddProperty] = useState(false)
  const [editingProperty, setEditingProperty] = useState<any>(null)
  const [newProperty, setNewProperty] = useState({ name:'', company:'', address:'', city:'', state:'TX', zip:'', visitor_capacity:'', pm_name:'', pm_phone:'', pm_email:'', is_active:true })

  const [users, setUsers] = useState<any[]>([])
  const [userSearch, setUserSearch] = useState('')
  const [showAddUser, setShowAddUser] = useState(false)
  const [newUser, setNewUser] = useState({ email:'', password:'', role:'manager', company:'', property:'' })
  // 🟢 2026-08-28 A1-cluster Item 4 — confirm-email UX. See same-day
  // company_admin/page.tsx addition for rationale (A1 typo → burned
  // auth.users row); mirrors confirmPassword pattern.
  const [newUserConfirmEmail, setNewUserConfirmEmail] = useState('')
  const [userMsg, setUserMsg] = useState('')
  const [showBulkUpload, setShowBulkUpload] = useState(false)
  const [bulkRows, setBulkRows] = useState<any[]>([])
  const [bulkResults, setBulkResults] = useState<{email:string,role:string,status:string,error?:string}[]>([])
  const [bulkProcessing, setBulkProcessing] = useState(false)
  const [bulkProgress, setBulkProgress] = useState({ current:0, total:0 })

  const [drivers, setDrivers] = useState<any[]>([])
  const [driverSearch, setDriverSearch] = useState('')
  const [showAddDriver, setShowAddDriver] = useState(false)
  const [editingDriver, setEditingDriver] = useState<any>(null)
  const [newDriver, setNewDriver] = useState({ name:'', email:'', phone:'', company:'', operator_license:'', assigned_properties:[] as string[], is_active:true })
  // 🟢 2026-08-28 A1-cluster Item 4 — confirm-email UX for dedicated Add-Driver.
  const [newDriverConfirmEmail, setNewDriverConfirmEmail] = useState('')
  const [driverMsg, setDriverMsg] = useState('')

  const [facilities, setFacilities] = useState<any[]>([])
  const [facilitySearch, setFacilitySearch] = useState('')
  const [showAddFacility, setShowAddFacility] = useState(false)
  const [editingFacility, setEditingFacility] = useState<any>(null)
  const [newFacility, setNewFacility] = useState({ name:'', address:'', phone:'', email:'', is_active:true, vsf_license_number:'' })

  const [resetPwTarget, setResetPwTarget] = useState<string | null>(null)
  const [resetPwForm, setResetPwForm] = useState({ newPw: '', confirmPw: '' })
  const [resetPwMsg, setResetPwMsg] = useState('')
  const [allAuditLogs, setAllAuditLogs] = useState<any[]>([])
  const [auditDateFilter, setAuditDateFilter] = useState('week')
  const [auditSearch, setAuditSearch] = useState('')
  const [auditLoaded, setAuditLoaded] = useState(false)
  // Dec 23 — bounded, honest audit read. See app/lib/audit-log-view.ts.
  // auditCeiling is PINNED per view so offset paging cannot repeat or
  // skip a row when a new entry lands mid-session.
  const [auditCeiling, setAuditCeiling] = useState<string | null>(null)
  const [auditExhausted, setAuditExhausted] = useState(false)
  const [auditOldest, setAuditOldest] = useState<string | null>(null)
  const [auditError, setAuditError] = useState<string | null>(null)
  const [auditLoadingMore, setAuditLoadingMore] = useState(false)
  // Visitor TOS rows are 51.5% of the newest 200. Hidden by default,
  // behind a switch that says how many it is hiding.
  const [auditShowTos, setAuditShowTos] = useState(false)
  const [auditTosHidden, setAuditTosHidden] = useState<number | null>(null)

  const [platformSettings, setPlatformSettings] = useState<any>({})
  const [platformMsg, setPlatformMsg] = useState('')
  const [pricingMsg, setPricingMsg] = useState('')
  const [logoUploadMsg, setLogoUploadMsg] = useState<Record<string,string>>({})
  // Slice 1 Commit 2 Part B — calc state for new 3-tier model.
  // calcTrack / calcDrivers from the old 6-tier calc are retired
  // (track is now 1:1 with tier; per-driver is dropped under the new
  // model). calcPermitCount is the new graduated-permit input,
  // PM-Only exclusive.
  const [calcTier, setCalcTier] = useState<'pm_only' | 'enforcement_only' | 'legacy'>('pm_only')
  const [calcProperties, setCalcProperties] = useState(5)
  const [calcPermitCount, setCalcPermitCount] = useState(100)

  const [showActiveCompanies, setShowActiveCompanies] = useState(true)
  const [showActiveProperties, setShowActiveProperties] = useState(true)
  const [showActiveUsers, setShowActiveUsers] = useState(true)
  const [showActiveDrivers, setShowActiveDrivers] = useState(true)
  const [showActiveFacilities, setShowActiveFacilities] = useState(true)
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [adminAnalyticsLoaded, setAdminAnalyticsLoaded] = useState(false)
  /** The cross-tenant resident read could not be confirmed complete. */
  const [propertyCountsIncomplete, setPropertyCountsIncomplete] = useState(false)
  const [adminAnalytics, setAdminAnalytics] = useState<any>(null)
  // B217 — double-click submit guards. One state per handler so a
  // concurrent saveProperty doesn't lock the addProperty button (or
  // vice versa). Inline pattern matches driver.submitViolation.
  const [addPropertySubmitting,  setAddPropertySubmitting]  = useState(false)
  const [savePropertySubmitting, setSavePropertySubmitting] = useState(false)

  useEffect(() => { loadAdmin() }, [])
  // Refetch on tab open, on a date-range change, and on the TOS switch —
  // all three change what the SERVER must return, not just what is shown.
  // Not on auditSearch: search filters what is already loaded, and the
  // empty state says so.
  useEffect(() => { if (activeTab === 'auditlog') fetchAuditLogs() }, [activeTab, auditDateFilter, auditShowTos])
  useEffect(() => { if (activeTab === 'analytics' && companies.length > 0) fetchAdminAnalytics() }, [activeTab, companies])

  async function loadAdmin() {
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { window.location.href = '/login'; return }

    const { data: roleData } = await supabase.from('user_roles').select('role').ilike('email', user.email!).single()
    if (!roleData || roleData.role !== 'admin') { window.location.href = '/login'; return }

    setAdminEmail(user.email!)
    await Promise.all([fetchCompanies(), fetchProperties(), fetchUsers(), fetchDrivers(), fetchFacilities(), fetchPlatformSettings()])
    setLoading(false)
  }

  async function auditLog(email: string, action: string, table_name: string, record_id: any, new_values: any) {
    // B155.2 F4 — audit_logs WITH CHECK enforces self-attribution.
    // Every call site passes adminEmail (auth-derived), but guard the
    // helper against any future caller passing empty/undefined.
    if (!email) return
    await supabase.from('audit_logs').insert([{
      user_email: email,
      action,
      table_name,
      record_id: String(record_id),
      new_values,
      created_at: new Date().toISOString()
    }])
  }

  // 🔴 The date range now goes to the SERVER. It used to be applied in
  // the render to whatever the newest 100 rows happened to be, which at
  // 250-520 rows/day meant "This Week" covered about 11 hours.
  async function fetchAuditLogs() {
    setAuditLoaded(false)
    setAuditError(null)
    const ceiling = new Date().toISOString()
    const floor = auditFloorFor(auditDateFilter)
    const exclude = auditShowTos ? [] : AUDIT_NOISY_ACTIONS
    const page = await fetchAuditPage(supabase, { floor, ceiling, offset: 0, excludeActions: exclude })
    setAuditCeiling(ceiling)
    if (page.error) {
      // Third outcome: a read failure is not an empty log.
      setAuditError(page.error)
      setAllAuditLogs([]); setAuditOldest(null); setAuditExhausted(false)
      setAuditLoaded(true)
      return
    }
    setAllAuditLogs(page.rows)
    setAuditExhausted(page.exhausted)
    setAuditOldest(page.rows.length ? page.rows[page.rows.length - 1].created_at : null)
    setAuditTosHidden(auditShowTos ? null : await countAuditAction(supabase, 'VISITOR_TOS_ACCEPTED', floor, ceiling))
    setAuditLoaded(true)
  }

  async function loadOlderAuditLogs() {
    if (!auditCeiling || auditExhausted || auditLoadingMore) return
    setAuditLoadingMore(true)
    setAuditError(null)
    const page = await fetchAuditPage(supabase, {
      floor: auditFloorFor(auditDateFilter),
      ceiling: auditCeiling,
      offset: allAuditLogs.length,
      excludeActions: auditShowTos ? [] : AUDIT_NOISY_ACTIONS,
    })
    if (page.error) { setAuditError(page.error); setAuditLoadingMore(false); return }
    const merged = [...allAuditLogs, ...page.rows]
    setAllAuditLogs(merged)
    setAuditExhausted(page.exhausted)
    setAuditOldest(merged.length ? merged[merged.length - 1].created_at : null)
    setAuditLoadingMore(false)
  }

  async function fetchPlatformSettings() {
    const { data } = await supabase.from('platform_settings').select('*').eq('id', 1).single()
    if (data) setPlatformSettings(data)
  }

  async function fetchAdminAnalytics() {
    setAdminAnalyticsLoaded(false)
    const now = new Date()
    const sixMoAgo = new Date(now.getFullYear(), now.getMonth() - 6, 1)
    const thisMonthStart = new Date(now.getFullYear(), now.getMonth(), 1)
    const mk = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`

    // B175 — analytics counters exclude voided violations. Voided ≠
    // enforced activity; counting them would inflate the operator's
    // enforcement footprint.
    const { data: vData } = await supabase.from('violations').select('property,created_at').is('voided_at', null).gte('created_at', sixMoAgo.toISOString())
    const viols = vData || []
    const thisMonthViolations = viols.filter((v: any) => new Date(v.created_at) >= thisMonthStart).length

    const monthLabels: { label: string; key: string }[] = []
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      // TODO: custom format — chart month-short label; needs formatDate variant with month:short only
      monthLabels.push({ label: d.toLocaleString('en-US', { month: 'short' }), key: mk(d) })
    }
    const byMonth: Record<string, number> = {}
    viols.forEach((v: any) => { const k = mk(new Date(v.created_at)); byMonth[k] = (byMonth[k] || 0) + 1 })
    const monthData = monthLabels.map(m => ({ month: m.label, count: byMonth[m.key] || 0 }))

    const byProp: Record<string, number> = {}
    viols.forEach((v: any) => { const p = v.property || 'Unknown'; byProp[p] = (byProp[p] || 0) + 1 })
    const topProperties = Object.entries(byProp).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count], i) => ({ rank: i + 1, name, count }))

    const tierColors: Record<string, string> = { legacy:'#C9A227', growth:'#1565C0', starter:'#546E7A', essential:'#2E7D32', professional:'#7B1FA2', enterprise:'#E65100' }
    const tierCounts: Record<string, number> = {}
    companies.filter((c: any) => c.is_active).forEach((c: any) => { const t = c.tier || 'legacy'; tierCounts[t] = (tierCounts[t] || 0) + 1 })
    const tierData = Object.entries(tierCounts).map(([name, value]) => ({ name, value, color: tierColors[name] || '#555' }))

    const activeCompanies = companies.filter((c: any) => c.is_active).length
    const totalProps = properties.length
    const totalDrivers = drivers.filter((d: any) => d.is_active !== false).length

    // Permit-Door Piece 3 Item 2 — exempt-plate super-admin report.
    // Informational only: lists each property's exempt-plate count
    // vs. resident count, flags when exempt_count > max(FLOOR, PCT *
    // resident_count). NO enforcement, NO cap, NO manager surface —
    // super-admin eyeballs the flag to spot disproportionate exempts.
    // Door 3 decision (2026-06-28): exempt stays FREE; this report is
    // the soft visibility guardrail, not a meter.
    //
    // Threshold as named constants (Jose: NOT a platform_setting until
    // someone needs to tune). Promote to platform_settings later if
    // signal emerges that the threshold needs frequent adjustment.
    const EXEMPT_PLATES_FLAG_FLOOR = 10
    const EXEMPT_PLATES_FLAG_PCT   = 0.10

    // Per-property aggregation. properties was loaded earlier in the
    // portal lifecycle (fetchProperties). Each row has .name, .id, and
    // .exempt_plates (TEXT[] — confirmed by manager portal write at
    // app/manager/page.tsx:552). exempt_count = array length; null/
    // missing → 0.
    const exemptProps = (properties || []) as any[]

    // Resident denominator: canonical pattern is
    //   residents WHERE is_active=true AND property ILIKE <name>
    // (per Spaces v1 + Door 5b usage). One bulk query, group client-side
    // by lowercase property name to handle minor case drift between
    // properties.name and residents.property.
    // 🔴 LIVE TRUNCATION, MEASURED 2026-12-08: this reads active
    // residents across EVERY tenant — 1,263 rows against the 1,000-row
    // cap — and the per-property counts beside each property name were
    // built from the 1,000 that arrived. Orleans showed 27 against 277.
    // Same defect as the console Footprint panel, a different screen.
    const residentRead = await pageAll<{ property: string | null }>((from, to) =>
      supabase.from('residents')
        .select('property', { count: 'exact' })
        .eq('is_active', true)
        .range(from, to))
    if (residentRead.error || residentRead.incomplete) {
      console.error('[admin property counts] residents not complete —', {
        rows: residentRead.rows.length, expected: residentRead.expected, error: residentRead.error,
      })
      setPropertyCountsIncomplete(true)
    } else {
      setPropertyCountsIncomplete(false)
    }
    const residentRows = residentRead.error || residentRead.incomplete ? null : residentRead.rows
    // null stays null all the way to the render: a count built from a
    // partial read is a specific wrong number next to a property name,
    // and nothing else on that row would contradict it.
    const residentCountByProp: Record<string, number> | null = residentRows === null ? null : {}
    if (residentCountByProp !== null) {
      for (const r of residentRows ?? []) {
        const key = String(r.property ?? '').trim().toLowerCase()
        if (!key) continue
        residentCountByProp[key] = (residentCountByProp[key] || 0) + 1
      }
    }

    // 🔴 THE THRESHOLD IS DERIVED FROM residentCount, SO A SHORT READ
    // RAISES FALSE ALARMS RATHER THAN MISSING REAL ONES. threshold is
    // ceil(PCT × residentCount), so Orleans counted at 27 instead of
    // 277 drops its threshold roughly tenfold and the property gets
    // flagged for having too many exempt plates when it does not. A
    // flag that fires on properties that are fine is how the whole
    // report stops being read.
    const exemptReport = residentCountByProp === null ? null : exemptProps
      .map(p => {
        const exemptCount   = Array.isArray(p.exempt_plates) ? p.exempt_plates.length : 0
        const residentCount = residentCountByProp[String(p.name ?? '').trim().toLowerCase()] ?? 0
        const threshold     = Math.max(EXEMPT_PLATES_FLAG_FLOOR, Math.ceil(EXEMPT_PLATES_FLAG_PCT * residentCount))
        return {
          propertyName:  p.name as string,
          companyName:  (p.company as string) ?? '',
          exemptCount,
          residentCount,
          threshold,
          flagged:       exemptCount > threshold,
        }
      })
      .sort((a, b) => b.exemptCount - a.exemptCount)

    setAdminAnalytics({ monthData, topProperties, tierData, activeCompanies, thisMonthViolations, totalProps, totalDrivers, exemptReport })
    setAdminAnalyticsLoaded(true)
  }

  async function savePlatformSettings() {
    const { error } = await supabase.from('platform_settings').upsert({ id: 1, ...platformSettings, updated_at: new Date().toISOString() })
    if (error) { setPlatformMsg('Error saving settings'); return }
    await auditLog(adminEmail, 'UPDATE_PLATFORM_SETTINGS', 'platform_settings', '1', platformSettings)
    setPlatformMsg('Platform settings saved!')
    setTimeout(() => setPlatformMsg(''), 3000)
  }

  async function savePricing() {
    // Slice 1 Commit 2 Part B: write the new 5 columns. NO fallbacks
    // (the prior 15 `?? <default>` lines were the
    // feedback_admin_page_fallback_defaults_stale pattern — masking
    // a missing column with a stale default. Now NULL surfaces as
    // "unset, fix in DB" instead of silently writing a wrong value).
    //
    // Validate permit_tiers before save — surfaces band errors inline
    // instead of writing a malformed JSONB that the catalog script
    // would later reject.
    const tiersValidationError = validatePermitTiers(
      (platformSettings.permit_tiers ?? []) as PermitTier[],
    )
    if (tiersValidationError) {
      setPricingMsg(`Error: ${tiersValidationError}`)
      return
    }

    const priceFields = {
      // 4 flat NUMERIC (dollars; match existing convention).
      price_pm_only_base:                  platformSettings.price_pm_only_base,
      price_pm_only_per_property:          platformSettings.price_pm_only_per_property,
      price_enforcement_only_base:         platformSettings.price_enforcement_only_base,
      price_enforcement_only_per_property: platformSettings.price_enforcement_only_per_property,
      // JSONB graduated bands (rate_cents inside; documented unit split).
      permit_tiers:                        platformSettings.permit_tiers,
    }
    const { error } = await supabase.from('platform_settings').upsert({ id: 1, ...priceFields, updated_at: new Date().toISOString() })
    if (error) { setPricingMsg(`Error saving pricing: ${error.message}`); return }
    setPlatformSettings((prev: any) => ({ ...prev, ...priceFields }))
    await auditLog(adminEmail, 'UPDATE_PRICING', 'platform_settings', '1', priceFields)
    setPricingMsg('Pricing updated successfully!')
    setTimeout(() => setPricingMsg(''), 3000)
  }

  async function uploadLogo(file: File, pathPrefix: string, slot: string, onSuccess: (url: string) => void) {
    if (file.size > 2 * 1024 * 1024) {
      setLogoUploadMsg(m => ({ ...m, [slot]: 'File exceeds 2MB limit' }))
      return
    }
    setLogoUploadMsg(m => ({ ...m, [slot]: 'Uploading...' }))
    const ext = file.name.split('.').pop() || 'png'
    const filePath = `${pathPrefix}-${Date.now()}.${ext}`
    const { error } = await supabase.storage.from('logos').upload(filePath, file, { upsert: true })
    if (error) {
      setLogoUploadMsg(m => ({ ...m, [slot]: 'Upload failed: ' + error.message }))
      return
    }
    const { data: urlData } = supabase.storage.from('logos').getPublicUrl(filePath)
    onSuccess(urlData.publicUrl)
    setLogoUploadMsg(m => ({ ...m, [slot]: 'Logo uploaded!' }))
    setTimeout(() => setLogoUploadMsg(m => ({ ...m, [slot]: '' })), 3000)
  }

  async function fetchCompanies() {
    const { data } = await supabase.from('companies').select('*').order('name')
    setCompanies(data || [])
  }

  async function addCompany() {
    if (!newCompany.name) { alert('Name is required'); return }
    const nameErr = nameMetacharError(newCompany.name, 'company')
    if (nameErr) { alert(nameErr); return }
    const { data, error } = await supabase.from('companies').insert([newCompany]).select().single()
    if (error) { alert('Error: ' + error.message); return }
    await auditLog(adminEmail, 'ADD_COMPANY', 'companies', data.id, newCompany)
    setShowAddCompany(false)
    setNewCompany({ name:'', address:'', phone:'', email:'', is_active:true, display_name:'', logo_url:'', support_phone:'', support_email:'', support_website:'', tier_type:'enforcement', tier:'legacy', theme:'gold', tdlr_license_number:'' })
    fetchCompanies()
  }

  async function saveCompany() {
    const nameErr = nameMetacharError(editingCompany.name || '', 'company')
    if (nameErr) { alert(nameErr); return }
    const { error } = await supabase.from('companies').update({
      name: editingCompany.name, address: editingCompany.address,
      phone: editingCompany.phone, email: editingCompany.email, is_active: editingCompany.is_active,
      display_name: editingCompany.display_name || null, logo_url: editingCompany.logo_url || null,
      support_phone: editingCompany.support_phone || null, support_email: editingCompany.support_email || null,
      support_website: editingCompany.support_website || null,
      tier_type: editingCompany.tier_type || 'enforcement', tier: editingCompany.tier || 'legacy',
      theme: editingCompany.theme || 'gold',
      tdlr_license_number: editingCompany.tdlr_license_number || null,
    }).eq('id', editingCompany.id)
    if (error) { alert('Error: ' + error.message); return }
    await auditLog(adminEmail, 'EDIT_COMPANY', 'companies', editingCompany.id, editingCompany)
    setEditingCompany(null)
    fetchCompanies()
  }

  // B229 (2026-06-30) — legacy toggleCompany REMOVED. The (de)activate
  // cascade lives in the super_admin_(de)activate_company DEFINER RPCs
  // shipped by B228 Phase 3 (ecba954), accessed from /admin_console's
  // subscriber drawer with type-to-confirm. This removal closes the
  // render-gate hole where the client-side cascade was callable from
  // any admin token outside the UI — the RPCs enforce role server-side.
  //
  // See project-b229-legacy-togglecompany-retirement memo + the Phase 3
  // role-bypass verification (b8566ee) confirming both RPCs reject
  // non-admin callers with 42501 forbidden_not_admin.

  async function fetchProperties() {
    const { data } = await supabase.from('properties').select('*').order('name')
    setProperties(data || [])
  }

  async function addProperty() {
    if (!newProperty.name) { alert('Name is required'); return }
    const nameErr = nameMetacharError(newProperty.name, 'property')
    if (nameErr) { alert(nameErr); return }
    // B217 — guard against double-click duplicate INSERT (Jose UAT repro).
    setAddPropertySubmitting(true)
    try {
      const payload = { ...newProperty, visitor_capacity: parseInt(newProperty.visitor_capacity) || null }
      const { data, error } = await supabase.from('properties').insert([payload]).select().single()
      if (error) {
        // A3 UNIQUE INDEX properties_company_name_ci_unique fires 23505
        // when (lower(trim(company)), lower(trim(name))) collides. Server
        // is the enforcement; this friendly message replaces the raw
        // Postgres text so the operator understands the normalization.
        if (error.code === '23505' && (error.message || '').includes('properties_company_name_ci_unique')) {
          alert(`A property named "${newProperty.name}" already exists at "${newProperty.company}". Names are compared without case or spacing differences.`)
          return
        }
        alert('Error: ' + error.message)
        return
      }
      await auditLog(adminEmail, 'ADD_PROPERTY', 'properties', data.id, payload)
      setShowAddProperty(false)
      setNewProperty({ name:'', company:'', address:'', city:'', state:'TX', zip:'', visitor_capacity:'', pm_name:'', pm_phone:'', pm_email:'', is_active:true })
      fetchProperties()
    } finally {
      setAddPropertySubmitting(false)
    }
  }

  async function saveProperty() {
    const nameErr = nameMetacharError(editingProperty.name || '', 'property')
    if (nameErr) { alert(nameErr); return }
    // B217 — guard against double-click duplicate UPDATE.
    setSavePropertySubmitting(true)
    try {
      const payload = { ...editingProperty, visitor_capacity: parseInt(editingProperty.visitor_capacity) || null }
      const { error } = await supabase.from('properties').update(payload).eq('id', editingProperty.id)
      if (error) { alert('Error: ' + error.message); return }
      await auditLog(adminEmail, 'EDIT_PROPERTY', 'properties', editingProperty.id, payload)
      setEditingProperty(null)
      fetchProperties()
    } finally {
      setSavePropertySubmitting(false)
    }
  }

  // ── Property cascade — through /api/admin/property-active ────────
  // 🔴 WAS ~145 LINES INLINE HERE. It did the right work and reported
  // none of it: one audit row for the whole property, a best-effort
  // swift-handler ban per user whose failure was logged and not
  // surfaced, and a confirm dialog quoting a COUNT produced by the very
  // filter that carried Finding B ("no other property" meant no other
  // property AT ALL, so a manager whose other property was already
  // down kept a login with zero active properties).
  //
  // The route does the same work with per-user results, a ban it reads
  // back, a stamp so reactivation acts only on its own work, and
  // Finding B fixed. The dialog shows the PLAN before anything happens.
  //
  // 🔴 WHAT STAYS HERE, AND WHY: the permit sync. It is a post-condition
  // on a successful reactivation, and the route deliberately does not
  // learn about Stripe. Same reasoning as the CA path's cap check being
  // a pre-condition.
  function toggleProperty(p: any, active: boolean) {
    setCascade({ property: { id: p.id, name: p.name }, active, company: p.company || '' })
  }

  // Fired after the dialog reports success on a REACTIVATION only.
  // Already-approved vehicles (status='active') just re-entered the
  // active count, so without this the permit meter stays stale until
  // renewal-reconcile. Unconditional beyond that — syncOnAdd no-ops
  // safely on non-PM tiers via skipped_no_line_item.
  async function cascadePermitSync(companyName: string, propertyName: string) {
    try {
      const { data: comp } = await supabase
        .from('companies').select('id').ilike('name', companyName).maybeSingle()
      if (!comp?.id) {
        console.warn('[B147-sync-skipped-no-companyid]', { site: 'admin-property-cascade', propertyName, companyName })
        return
      }
      const { data: { session: postSession } } = await supabase.auth.getSession()
      const syncRes = await fetch('/api/billing/sync-on-add', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(postSession?.access_token ? { Authorization: `Bearer ${postSession.access_token}` } : {}),
        },
        body: JSON.stringify({ company_id: Number(comp.id), kind: 'permit' }),
      })
      const json = await syncRes.json().catch(() => ({}))
      console.info('[B147-sync-result]', { site: 'admin-property-cascade', kind: 'permit', companyId: comp.id, result: syncRes.ok && json.ok ? json.action : `failed:${json.reason ?? json.error ?? syncRes.status}` })
    } catch (e) {
      console.warn('[B147-sync-threw]', { site: 'admin-property-cascade', propertyName, error: (e as Error).message })
    }
  }

  // 🔴 PAGED, AND THE PAGING IS COUNT-ASSERTED (2026-12-07). This was
  // one `.select('*').order('email')`, and PostgREST caps a request at
  // 1,000 rows: user_roles is 1,347, so this list silently showed 1,000
  // and omitted 347 users — ordered by email, so it stopped partway
  // through the alphabet with no indication there was more. An admin
  // searching for a user past that point would conclude they do not
  // exist. Same root cause as the Orleans claim incident (186672c).
  //
  // On a short read the list is NOT replaced: a partial user list looks
  // exactly like a complete one, so showing it is worse than keeping
  // what was there and saying so.
  async function fetchUsers() {
    const { count, error: cErr } = await supabase
      .from('user_roles').select('*', { count: 'exact', head: true })
    if (cErr || count === null) {
      console.error('[admin fetchUsers] count failed:', cErr)
      setUserMsg('The user list could not be loaded. Nothing below is reliable — refresh.')
      return
    }
    const PAGE = 500
    const all: Record<string, unknown>[] = []
    for (let from = 0; from < count; from += PAGE) {
      const { data, error } = await supabase
        .from('user_roles').select('*').order('email')
        .range(from, from + PAGE - 1)
      if (error) {
        console.error('[admin fetchUsers] page failed:', { from, error })
        setUserMsg('The user list could not be loaded in full. Nothing below is reliable — refresh.')
        return
      }
      all.push(...(data ?? []))
      if ((data ?? []).length === 0) break
    }
    if (all.length !== count) {
      console.error('[admin fetchUsers] INCOMPLETE —', all.length, 'of', count)
      setUserMsg(`The user list is incomplete (${all.length} of ${count}). Refresh — do not rely on a search coming back empty.`)
      return
    }
    setUsers(all)
  }

  async function addUser() {
    const isResident = newUser.role === 'resident'
    if (!newUser.email) { setUserMsg('Email is required'); return }
    // 🟢 A1-cluster Item 4 — belt-and-braces confirm-email check.
    if (newUser.email.trim().toLowerCase() !== newUserConfirmEmail.trim().toLowerCase()) {
      setUserMsg('Email addresses do not match. Retype the confirmation email.')
      return
    }
    if (!isResident && !newUser.password) { setUserMsg('Password is required for non-resident roles'); return }
    setUserMsg('Creating account...')

    // Resident accounts use an auto-generated temp password shown to admin
    // once via the credentials modal. Other roles use the admin-typed pw.
    const passwordToUse = isResident ? generateTempPassword() : newUser.password
    const targetEmail = newUser.email.trim().toLowerCase()

    // ── C3 (2026-09-18) — company existence gate, same rationale as
    // addDriver: reject before the auth user exists, not after.
    const usrCompany = await validateCompanyExists(supabase, newUser.company)
    if (!usrCompany.ok) { setUserMsg(usrCompany.message); return }

    const fnBase = process.env.NEXT_PUBLIC_SUPABASE_FUNCTIONS_URL
    const { data: { session } } = await supabase.auth.getSession()
    const url = (fnBase ?? '') + '/swift-handler'
    // 🔴 2026-09-21 — swift-handler create_user MINTS AN auth.users ROW and
    // was not in the 2026-09-11 tourniquet's ingress list. Five callers,
    // none guarded. This adds the shared gate (blocked characters AND the
    // dead-TLD typo rule) before the mint.
    //
    // ⚠ CLIENT-SIDE ONLY. swift-handler is a Supabase edge function and
    // does not live in this repo, so the real server-side gate for these
    // five paths is still absent. These callers are all
    // authenticated-operator surfaces, not public, which is why this is
    // acceptable as an interim — but do not read it as closed.
    const eg_ = guardEmail(newUser.email)
    if (!eg_.ok) { setUserMsg(eg_.message); return }

    const reqBody = JSON.stringify({ action: 'create_user', email: newUser.email, password: passwordToUse })
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token}` },
        body: reqBody
      })
      const text = await res.text()
      const err = (() => { try { return JSON.parse(text) } catch { return {} } })()
      if (!res.ok) { setUserMsg('Auth error: ' + (err.error || err.message || res.statusText)); return }
    } catch (e: any) { setUserMsg('Error: ' + e.message); return }

    const propertyArray = newUser.property
      ? newUser.property.split('|').map(p => p.trim()).filter(Boolean)
      : []

    // For residents, wrap the post-auth steps in try/catch and roll back
    // on failure (deactivate the orphan auth user, delete the residents
    // row if it landed). Don't show the credentials modal on failure.
    if (isResident) {
      let residentInserted = false
      try {
        const { error: roleError } = await supabase.rpc('insert_user_role', {
          p_email: targetEmail,
          p_role: 'resident',
          p_company: usrCompany.canonical,
          p_property: propertyArray.length > 0 ? propertyArray : []
        })
        if (roleError) throw new Error('user_role INSERT failed: ' + roleError.message)

        const { error: rErr } = await supabase.from('residents').insert([{
          email: targetEmail,
          name: newUser.email.trim(),
          property: propertyArray[0] || null,
          company: usrCompany.canonical,
          unit: '',
          is_active: true
        }])
        if (rErr) throw new Error('residents INSERT failed: ' + rErr.message)
        residentInserted = true

        const { error: flagErr } = await supabase.rpc('set_must_change_password', {
          p_email: targetEmail,
          p_value: true,
        })
        if (flagErr) throw new Error('must_change_password set failed: ' + flagErr.message)
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e)
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token}` },
          body: JSON.stringify({ action: 'deactivate_user', email: targetEmail }),
        }).catch(() => {})
        if (residentInserted) {
          await supabase.from('residents').delete().ilike('email', targetEmail)
          // B150 — vehicle-lifecycle cascade on rollback delete. Gate-check
          // counts active residents remaining at the tuple; cascade only
          // fires when 0 (roommate-safe). For admin-created residents,
          // unit is hardcoded '' (line 420) so this is usually a no-op,
          // but applying for spec consistency + future-proofing if the
          // form gains a unit input.
          const cascadeUnit = ''
          const cascadeProperty = propertyArray[0] || null
          if (cascadeUnit !== null && cascadeUnit !== undefined && cascadeProperty) {
            const { count: othersStillActive } = await supabase
              .from('residents')
              .select('id', { count: 'exact', head: true })
              .ilike('unit', cascadeUnit)
              .ilike('property', cascadeProperty)
              .eq('is_active', true)
            if (othersStillActive === 0) {
              // 🔴 THE FULL DEACTIVATION STAMP (2026-12-20 ruling) --
              // see trimDepartedResidentVehicles for the reasoning.
              // is_active alone left status='active' on an inactive
              // vehicle with no stamp naming the path. No backfill.
              const { data: archived } = await supabase
                .from('vehicles')
                .update({
                  is_active: false,
                  status: 'deactivated',
                  deactivation_reason: 'resident_removed',
                  deactivated_by: adminEmail?.toLowerCase() ?? null,
                  deactivated_at: new Date().toISOString(),
                })
                .ilike('unit', cascadeUnit)
                .ilike('property', cascadeProperty)
                .eq('is_active', true)
                .select('id, plate')
              if (archived && archived.length > 0) {
                await auditLog(adminEmail, 'CASCADE_DEACTIVATE_VEHICLES', 'vehicles', null, {
                  reason: 'B150_lifecycle_cascade', source: 'ADD_RESIDENT_ROLLBACK',
                  unit: cascadeUnit, property: cascadeProperty,
                  vehicle_count: archived.length, plates: archived.map(v => v.plate),
                })
              }
            }
          }
        }
        setUserMsg('Could not complete resident setup: ' + msg + '. Login account deactivated.')
        return
      }

      await auditLog(adminEmail, 'RESIDENT_CREATED_WITH_AUTH', 'residents', targetEmail, {
        email: targetEmail, created_by_role: 'admin', created_by_email: adminEmail,
      })
      setUserMsg('Resident created successfully!')
      setNewUser({ email:'', password:'', role:'manager', company:'', property:'' }); setNewUserConfirmEmail('')
      fetchUsers()
      setCredentials({ email: targetEmail, password: passwordToUse })
      return
    }

    // Non-resident path — original behavior preserved.
    const { error: roleError } = await supabase
      .rpc('insert_user_role', {
        p_email: newUser.email.trim(),
        p_role: newUser.role,
        p_company: usrCompany.canonical,
        p_property: propertyArray.length > 0 ? propertyArray : []
      })
    if (roleError) { setUserMsg('Auth created but role insert failed: ' + roleError.message); return }
    if (newUser.role === 'driver') {
      await supabase.from('drivers').insert([{
        email: newUser.email.trim(),
        name: newUser.email.trim(),
        company: usrCompany.canonical,
        assigned_properties: propertyArray,
        is_active: true
      }])
    }
    await auditLog(adminEmail, 'ADD_USER', 'user_roles', newUser.email, { email: newUser.email, role: newUser.role })
    setUserMsg('User created successfully!')
    setNewUser({ email:'', password:'', role:'manager', company:'', property:'' }); setNewUserConfirmEmail('')
    fetchUsers()
  }

  function downloadTemplate() {
    const csv = [
      'email,role,company,property,name',
      'example@email.com,manager,A1 Wrecker LLC,Miramar,John Smith',
      'example2@email.com,driver,A1 Wrecker LLC,Villa Barcelona,Jane Doe',
    ].join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'bulk_user_template.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  async function handleBulkFile(file: File) {
    setBulkRows([]); setBulkResults([])
    if (file.name.match(/\.xlsx?$/i)) {
      const buffer = await file.arrayBuffer()
      const wb = XLSX.read(buffer, { type: 'array' })
      const csv = XLSX.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]])
      const result = Papa.parse<any>(csv, { header: true, skipEmptyLines: true })
      setBulkRows(result.data)
    } else {
      Papa.parse<any>(file, {
        header: true,
        skipEmptyLines: true,
        complete: (result) => setBulkRows(result.data),
      })
    }
  }

  async function processBulkUsers() {
    setBulkProcessing(true); setBulkResults([])
    const fnBase = process.env.NEXT_PUBLIC_SUPABASE_FUNCTIONS_URL || ''
    const { data: { session } } = await supabase.auth.getSession()

    for (let i = 0; i < bulkRows.length; i++) {
      const row = bulkRows[i]
      const email   = (row.email    || '').trim().toLowerCase()
      const role    = (row.role     || 'manager').trim().toLowerCase()
      const company = (row.company  || '').trim()
      const property = (row.property || '').trim()
      const name    = (row.name     || email).trim()

      setBulkProgress({ current: i + 1, total: bulkRows.length })

      if (!email) {
        setBulkResults(prev => [...prev, { email:'(blank)', role, status:'error', error:'Missing email' }])
        continue
      }

      const tempPassword = email.split('@')[0] + '!A1'

      try {
        const res = await fetch(fnBase + '/swift-handler', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token}` },
          body: JSON.stringify({ action: 'create_user', email, password: tempPassword }),
        })
        const json = await res.json().catch(() => ({}))
        if (!res.ok) {
          setBulkResults(prev => [...prev, { email, role, status:'error', error: json.error || json.message || res.statusText }])
          continue
        }

        const propertyArray = property ? [property] : []
        const { error: roleErr } = await supabase.rpc('insert_user_role', {
          p_email: email, p_role: role, p_company: company || null, p_property: propertyArray,
        })
        if (roleErr) {
          setBulkResults(prev => [...prev, { email, role, status:'error', error: 'Role insert failed: ' + roleErr.message }])
          continue
        }

        if (role === 'resident') {
          await supabase.from('residents').insert([{ email, name, property: property || null, company: company || null, unit: '', is_active: true }])
        }
        if (role === 'driver') {
          await supabase.from('drivers').insert([{ email, name, company: company || null, assigned_properties: propertyArray, is_active: true }])
        }

        await auditLog(adminEmail, 'BULK_ADD_USER', 'user_roles', email, { email, role, company, property })
        setBulkResults(prev => [...prev, { email, role, status:'success' }])
      } catch (e: any) {
        setBulkResults(prev => [...prev, { email, role, status:'error', error: e.message }])
      }
    }

    setBulkProcessing(false)
    fetchUsers()
  }

  function downloadResults() {
    const csv = Papa.unparse(bulkResults.map(r => ({
      email: r.email, role: r.role, status: r.status,
      temp_password: r.status === 'success' ? r.email.split('@')[0] + '!A1' : '',
      error: r.error || '',
    })))
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'bulk_upload_results.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  async function resetUserPassword() {
    if (!resetPwTarget) return
    if (resetPwForm.newPw.length < 8) { setResetPwMsg('Password must be at least 8 characters.'); return }
    if (resetPwForm.newPw !== resetPwForm.confirmPw) { setResetPwMsg('Passwords do not match.'); return }
    const fnBase = process.env.NEXT_PUBLIC_SUPABASE_FUNCTIONS_URL || ''
    const { data: { session } } = await supabase.auth.getSession()
    const res = await fetch(fnBase + '/swift-handler', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token}` },
      body: JSON.stringify({ action: 'reset_password', email: resetPwTarget, new_password: resetPwForm.newPw }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { setResetPwMsg(json.error || json.message || 'Failed to reset password.'); return }
    setResetPwMsg('Password reset successfully.')
    setTimeout(() => { setResetPwTarget(null); setResetPwForm({ newPw:'', confirmPw:'' }); setResetPwMsg('') }, 2000)
  }

  async function fetchDrivers() {
    const { data } = await supabase.from('drivers').select('*').order('name')
    setDrivers(data || [])
  }

  async function addDriver() {
    if (!newDriver.name || !newDriver.email) { setDriverMsg('Name and email are required'); return }
    // 🟢 A1-cluster Item 4 — belt-and-braces confirm-email check.
    if (newDriver.email.trim().toLowerCase() !== newDriverConfirmEmail.trim().toLowerCase()) {
      setDriverMsg('Email addresses do not match. Retype the confirmation email.')
      return
    }
    // ── C3 (2026-09-18) — company existence gate ────────────────────
    // Runs BEFORE the swift-handler auth create on purpose. The auth
    // user cannot be rolled back from here, so a company that fails
    // validation after that call leaves an orphaned auth account behind.
    // Reject first, mint nothing.
    const drvCompany = await validateCompanyExists(supabase, newDriver.company)
    if (!drvCompany.ok) { setDriverMsg(drvCompany.message); return }

    // 🔴 2026-09-21 — swift-handler create_user MINTS AN auth.users ROW and
    // was not in the 2026-09-11 tourniquet's ingress list. Five callers,
    // none guarded. This adds the shared gate (blocked characters AND the
    // dead-TLD typo rule) before the mint.
    //
    // ⚠ CLIENT-SIDE ONLY. swift-handler is a Supabase edge function and
    // does not live in this repo, so the real server-side gate for these
    // five paths is still absent. These callers are all
    // authenticated-operator surfaces, not public, which is why this is
    // acceptable as an interim — but do not read it as closed.
    const eg_ = guardEmail(newDriver.email)
    if (!eg_.ok) { setDriverMsg(eg_.message); return }

    setDriverMsg('Creating driver...')
    const fnBase = process.env.NEXT_PUBLIC_SUPABASE_FUNCTIONS_URL
    const { data: { session } } = await supabase.auth.getSession()
    const tempPass = Math.random().toString(36).slice(-8) + 'A1!'
    try {
      const res = await fetch(fnBase + '/swift-handler', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token}` },
        body: JSON.stringify({ action: 'create_user', email: newDriver.email, password: tempPass })
      })
      const err = await res.json().catch(() => ({}))
      if (!res.ok) { setDriverMsg('Auth error: ' + (err.error || err.message || res.statusText)); return }
    } catch (e: any) { setDriverMsg('Error: ' + e.message); return }
    // Canonical spelling as STORED in `companies`, not as supplied, so the
    // drivers row and the user_roles row below cannot drift into two scopes.
    const { data, error } = await supabase.from('drivers').insert([{ ...newDriver, company: drvCompany.canonical }]).select().single()
    if (error) { setDriverMsg('Error: ' + error.message); return }
    // 🔴 This result used to be discarded. A driver with a `drivers` row and
    // no `user_roles` row gets a blank portal, and the operator was shown
    // "Driver created!" either way. The driver row is already committed at
    // this point, so we report the split state rather than claiming success.
    const { error: roleErr } = await supabase.from('user_roles').insert([{ email: newDriver.email, role: 'driver', company: drvCompany.canonical }])
    if (roleErr) {
      setDriverMsg(`Driver record created, but the login role failed to save: ${roleErr.message}. The driver CANNOT sign in yet — fix the role row before handing out the password.`)
      fetchDrivers()
      return
    }
    await auditLog(adminEmail, 'ADD_DRIVER', 'drivers', data.id, newDriver)
    setDriverMsg(`Driver created! Temp password: ${tempPass}`)
    setNewDriver({ name:'', email:'', phone:'', company:'', operator_license:'', assigned_properties:[], is_active:true })
    setNewDriverConfirmEmail('')
    setShowAddDriver(false)
    fetchDrivers()
  }

  async function saveDriver() {
    const { error } = await supabase.from('drivers').update({
      name: editingDriver.name, phone: editingDriver.phone, company: editingDriver.company,
      operator_license: editingDriver.operator_license,
      assigned_properties: editingDriver.assigned_properties || [],
      is_active: editingDriver.is_active
    }).eq('id', editingDriver.id)
    if (error) { alert('Error: ' + error.message); return }
    await auditLog(adminEmail, 'EDIT_DRIVER', 'drivers', editingDriver.id, editingDriver)
    setEditingDriver(null)
    fetchDrivers()
  }

  async function toggleDriver(d: any, active: boolean) {
    await supabase.from('drivers').update({ is_active: active }).eq('id', d.id)
    await auditLog(adminEmail, active ? 'ACTIVATE_DRIVER' : 'DEACTIVATE_DRIVER', 'drivers', d.id, { is_active: active })
    fetchDrivers()
  }

  async function fetchFacilities() {
    const { data } = await supabase.from('storage_facilities').select('*').order('name')
    setFacilities(data || [])
  }

  async function addFacility() {
    if (!newFacility.name) { alert('Name is required'); return }
    const { data, error } = await supabase.from('storage_facilities').insert([newFacility]).select().single()
    if (error) { alert('Error: ' + error.message); return }
    await auditLog(adminEmail, 'ADD_FACILITY', 'storage_facilities', data.id, newFacility)
    setShowAddFacility(false)
    setNewFacility({ name:'', address:'', phone:'', email:'', is_active:true, vsf_license_number:'' })
    fetchFacilities()
  }

  async function saveFacility() {
    const { error } = await supabase.from('storage_facilities').update({
      name: editingFacility.name, address: editingFacility.address,
      phone: editingFacility.phone, email: editingFacility.email, is_active: editingFacility.is_active,
      vsf_license_number: editingFacility.vsf_license_number || null,
    }).eq('id', editingFacility.id)
    if (error) { alert('Error: ' + error.message); return }
    await auditLog(adminEmail, 'EDIT_FACILITY', 'storage_facilities', editingFacility.id, editingFacility)
    setEditingFacility(null)
    fetchFacilities()
  }

  async function toggleFacility(f: any, active: boolean) {
    await supabase.from('storage_facilities').update({ is_active: active }).eq('id', f.id)
    await auditLog(adminEmail, active ? 'ACTIVATE_FACILITY' : 'DEACTIVATE_FACILITY', 'storage_facilities', f.id, { is_active: active })
    fetchFacilities()
  }

  const fC = () => { const q = companySearch.toLowerCase(); let l = companySearch ? companies.filter(c => c.name?.toLowerCase().includes(q) || c.email?.toLowerCase().includes(q)) : companies; return showActiveCompanies ? l.filter(c => c.is_active) : l }
  const fP = () => { const q = propertySearch.toLowerCase(); let l = propertySearch ? properties.filter(p => p.name?.toLowerCase().includes(q) || p.company?.toLowerCase().includes(q) || p.city?.toLowerCase().includes(q)) : properties; return showActiveProperties ? l.filter(p => p.is_active) : l }
  const fU = () => { const q = userSearch.toLowerCase(); let l = userSearch ? users.filter(u => u.email?.toLowerCase().includes(q) || u.role?.toLowerCase().includes(q) || u.company?.toLowerCase().includes(q)) : users; return showActiveUsers ? l.filter(u => u.is_active !== false) : l }
  function toggleGroup(role: string) {
    setCollapsedGroups(prev => { const next = new Set(prev); if (next.has(role)) next.delete(role); else next.add(role); return next })
  }
  const fD = () => { const q = driverSearch.toLowerCase(); let l = driverSearch ? drivers.filter(d => d.name?.toLowerCase().includes(q) || d.email?.toLowerCase().includes(q) || d.company?.toLowerCase().includes(q)) : drivers; return showActiveDrivers ? l.filter(d => d.is_active) : l }
  const fF = () => { const q = facilitySearch.toLowerCase(); let l = facilitySearch ? facilities.filter(f => f.name?.toLowerCase().includes(q) || f.address?.toLowerCase().includes(q)) : facilities; return showActiveFacilities ? l.filter(f => f.is_active) : l }

  const tabSt = (t: string): React.CSSProperties => ({
    flex:1, padding:'8px 2px', border:'none', borderRadius:'6px',
    cursor:'pointer', fontWeight:'bold', fontSize:'10px',
    background: activeTab === t ? '#C9A227' : '#1e2535',
    color: activeTab === t ? '#0f1117' : '#888', fontFamily:'Arial'
  })
  const inp: React.CSSProperties = {
    display:'block', width:'100%', marginTop:'6px', marginBottom:'10px',
    padding:'9px 10px', background:'#1e2535', border:'1px solid #3a4055',
    borderRadius:'6px', color:'white', fontSize:'12px', boxSizing:'border-box', outline:'none'
  }
  const bGold: React.CSSProperties = { padding:'10px 14px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }
  const bGray: React.CSSProperties = { padding:'10px 14px', background:'#1e2535', color:'#aaa', fontSize:'13px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }
  const bRed: React.CSSProperties = { padding:'6px 10px', background:'#3a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }
  const bGrn: React.CSSProperties = { padding:'6px 10px', background:'#1a3a1a', color:'#4caf50', border:'1px solid #2e7d32', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }
  const lbl: React.CSSProperties = { color:'#aaa', fontSize:'10px', textTransform:'uppercase' as const }
  const badge = (active: boolean) => ({ background: active ? '#1a3a1a' : '#3a1a1a', color: active ? '#4caf50' : '#f44336', padding:'3px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' as const })
  const editBtn: React.CSSProperties = { flex:1, padding:'6px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial' }
  const card: React.CSSProperties = { background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'8px' }
  const addCard: React.CSSProperties = { background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'12px' }
  const editCard: React.CSSProperties = { background:'#161b26', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }
  const pInp: React.CSSProperties = { ...inp, marginTop:0, marginBottom:0, padding:'4px 6px', fontSize:'11px', width:'100%' }
  const logoUploadBtn: React.CSSProperties = { background:'#1a1f2e', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'8px', padding:'8px 14px', fontSize:'12px', cursor:'pointer', whiteSpace:'nowrap' as const, flexShrink:0, fontFamily:'Arial' }
  const logoField = (value: string, onChange: (url: string) => void, pathPrefix: string, slot: string) => (
    <div>
      <label style={lbl}>Logo URL — paste a URL or upload an image file</label>
      <div style={{ display:'flex', gap:'6px', alignItems:'center', marginTop:'6px', marginBottom:'4px' }}>
        <input value={value} onChange={e => onChange(e.target.value)} placeholder="https://..." style={{ ...inp, marginTop:0, marginBottom:0, flex:1 }} />
        <label style={logoUploadBtn}>
          ↑ Upload Logo
          <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" style={{ display:'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) uploadLogo(f, pathPrefix, slot, onChange); e.target.value = '' }} />
        </label>
      </div>
      {logoUploadMsg[slot] && <p style={{ color: logoUploadMsg[slot].includes('fail') || logoUploadMsg[slot].includes('exceed') ? '#f44336' : logoUploadMsg[slot] === 'Uploading...' ? '#C9A227' : '#4caf50', fontSize:'11px', margin:'2px 0 4px' }}>{logoUploadMsg[slot]}</p>}
      {value && <img src={value} alt="Logo preview" style={{ maxHeight:'60px', objectFit:'contain', display:'block', marginTop:'6px', marginBottom:'12px', borderRadius:'4px', border:'1px solid #2a2f3d' }} />}
      {!value && <div style={{ marginBottom:'12px' }} />}
    </div>
  )
  // Slice 1 Commit 2 Part B — repointed to the 2 new self-serve tiers.
  // Legacy is intentionally absent (negotiated per-deal; no "from $X/mo"
  // chip — the proposal carries the price). Companies whose tier still
  // carries an OLD value ('starter'/'growth'/etc.) get a null chip
  // during the transition; commit 5 remaps companies.tier to the new
  // 3-value enum.
  const tierBaseMap: Record<string, string> = {
    'property_management:pm_only':       'price_pm_only_base',
    'enforcement:enforcement_only':      'price_enforcement_only_base',
  }
  const getCompanyPrice = (c: any) => {
    const key = `${c.tier_type || 'enforcement'}:${c.tier || 'legacy'}`
    const field = tierBaseMap[key]
    if (!field) return null
    const val = platformSettings[field]
    return val != null ? `from $${Number(val).toFixed(0)}/mo` : null
  }

  if (loading) return (
    <main style={{ minHeight:'100vh', background:'#0f1117', display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'Arial' }}>
      <p style={{ color:'#888' }}>Loading...</p>
    </main>
  )

  return (
    <main style={{ minHeight:'100vh', background:'#0f1117', fontFamily:'Arial, sans-serif', padding:'20px' }}>
      <div style={{ maxWidth:'700px', margin:'0 auto' }}>

        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'20px' }}>
          <div style={{ display:'flex', alignItems:'center', gap:'12px' }}>
            <img src={resolvedLogo} alt="ShieldMyLot" style={{ width:'44px', height:'44px', borderRadius:'8px', border:'1px solid #C9A227', objectFit:'contain' }} onError={e => { (e.target as HTMLImageElement).style.display = 'none' }} />
            <div>
              <h1 style={{ color:'#C9A227', fontSize:'22px', fontWeight:'bold', margin:'0' }}>ShieldMyLot</h1>
              <p style={{ color:'#888', fontSize:'12px', margin:'4px 0 0' }}>Super Admin · {adminEmail}</p>
            </div>
          </div>
          <button onClick={async () => { await supabase.auth.signOut(); window.location.href = '/login' }}
            style={{ padding:'6px 12px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'11px' }}>
            Sign Out
          </button>
        </div>

        <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'16px' }}>
          {[['companies','Companies'],['properties','Properties'],['users','Users & Roles'],['drivers','Drivers'],['facilities','Facilities'],['auditlog','Audit Log'],['platform','Platform'],['analytics','Analytics']].map(([k,l]) => (
            <button key={k} style={tabSt(k)} onClick={() => setActiveTab(k)}>{l}</button>
          ))}
        </div>

        {/* ── COMPANIES ── */}
        {activeTab === 'companies' && (
          <div>
            <div style={{ display:'flex', gap:'8px', marginBottom:'12px', alignItems:'center' }}>
              <input value={companySearch} onChange={e => setCompanySearch(e.target.value)} placeholder="Search companies..." style={{ ...inp, flex:1, marginTop:0, marginBottom:0 }} />
              <button onClick={() => setShowActiveCompanies(s => !s)} style={{ padding:'4px 10px', background: showActiveCompanies ? '#1a1f2e' : '#111', color: showActiveCompanies ? '#C9A227' : '#555', border:`1px solid ${showActiveCompanies ? '#C9A227' : '#333'}`, borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial', whiteSpace:'nowrap' as const }}>{showActiveCompanies ? '● Active Only' : '○ Show All'}</button>
            </div>
            <button onClick={() => { setShowAddCompany(!showAddCompany); setEditingCompany(null) }} style={{ ...bGold, width:'100%', marginBottom:'12px' }}>+ Add Company</button>

            {showAddCompany && !editingCompany && (
              <div style={addCard}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Company</p>
                <label style={lbl}>Name *</label><input value={newCompany.name} onChange={e => setNewCompany({...newCompany, name: e.target.value})} style={inp} />
                <label style={lbl}>Display Name</label><input value={newCompany.display_name} onChange={e => setNewCompany({...newCompany, display_name: e.target.value})} placeholder="Shown to users in app" style={inp} />
                {logoField(newCompany.logo_url, url => setNewCompany({...newCompany, logo_url: url}), `companies/${(newCompany.name || 'company').toLowerCase().replace(/\s+/g,'-')}-logo`, 'new_company')}
                <label style={lbl}>Address</label><input value={newCompany.address} onChange={e => setNewCompany({...newCompany, address: e.target.value})} style={inp} />
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div><label style={lbl}>Phone</label><input value={newCompany.phone} onChange={e => setNewCompany({...newCompany, phone: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Email</label><input value={newCompany.email} onChange={e => setNewCompany({...newCompany, email: e.target.value})} style={inp} /></div>
                </div>
                <label style={lbl}>Support Phone</label><input value={newCompany.support_phone} onChange={e => setNewCompany({...newCompany, support_phone: e.target.value})} placeholder="346-428-7864" style={inp} />
                <label style={lbl}>Support Email</label><input value={newCompany.support_email} onChange={e => setNewCompany({...newCompany, support_email: e.target.value})} placeholder="support@company.com" style={inp} />
                <label style={lbl}>Support Website</label><input value={newCompany.support_website} onChange={e => setNewCompany({...newCompany, support_website: e.target.value})} placeholder="company.com" style={inp} />
                <label style={lbl}>TDLR License Number (optional)</label>
                <input value={newCompany.tdlr_license_number} onChange={e => setNewCompany({...newCompany, tdlr_license_number: e.target.value})} placeholder="Texas tow-company license #" style={inp} />
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div>
                    <label style={lbl}>Account Type</label>
                    <select value={newCompany.tier_type} onChange={e => setNewCompany({...newCompany, tier_type: e.target.value, tier: e.target.value === 'enforcement' ? 'legacy' : 'essential'})} style={inp}>
                      <option value="enforcement">Enforcement</option>
                      <option value="property_management">Property Management</option>
                    </select>
                  </div>
                  <div>
                    <label style={lbl}>Service Tier</label>
                    <select value={newCompany.tier} onChange={e => setNewCompany({...newCompany, tier: e.target.value})} style={inp}>
                      {newCompany.tier_type === 'enforcement'
                        ? <><option value="starter">Starter</option><option value="growth">Growth</option><option value="legacy">Legacy</option></>
                        : <><option value="essential">Essential</option><option value="professional">Professional</option><option value="enterprise">Enterprise</option></>
                      }
                    </select>
                  </div>
                </div>
                <div>
                  <label style={{ ...lbl, display:'flex', alignItems:'center', gap:'8px' }}>
                    Color Theme
                    <span style={{ width:'14px', height:'14px', borderRadius:'50%', background:({'gold':'#C9A227','blue':'#1565C0','green':'#2E7D32','grey':'#546E7A','red':'#B71C1C'} as Record<string,string>)[newCompany.theme] || '#C9A227', display:'inline-block', border:'1px solid rgba(255,255,255,0.2)', flexShrink:0 }} />
                  </label>
                  <select value={newCompany.theme} onChange={e => setNewCompany({...newCompany, theme: e.target.value})} style={inp}>
                    <option value="gold">Gold (Default)</option>
                    <option value="blue">Ocean Blue</option>
                    <option value="green">Forest Green</option>
                    <option value="grey">Steel Grey</option>
                    <option value="red">Crimson</option>
                  </select>
                </div>
                <label style={lbl}>Active</label>
                <select value={newCompany.is_active ? 'true' : 'false'} onChange={e => setNewCompany({...newCompany, is_active: e.target.value === 'true'})} style={inp}>
                  <option value="true">Yes</option><option value="false">No</option>
                </select>
                <div style={{ display:'flex', gap:'8px' }}>
                  <button onClick={addCompany} style={{ ...bGold, flex:1 }}>Add Company</button>
                  <button onClick={() => setShowAddCompany(false)} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {editingCompany && (
              <div style={editCard}>
                <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Editing — {editingCompany.name}</p>
                <label style={lbl}>Name *</label><input value={editingCompany.name} onChange={e => setEditingCompany({...editingCompany, name: e.target.value})} style={inp} />
                <label style={lbl}>Display Name</label><input value={editingCompany.display_name || ''} onChange={e => setEditingCompany({...editingCompany, display_name: e.target.value})} placeholder="Shown to users in app" style={inp} />
                {logoField(editingCompany.logo_url || '', url => setEditingCompany({...editingCompany, logo_url: url}), `companies/${(editingCompany.name || 'company').toLowerCase().replace(/\s+/g,'-')}-logo`, 'edit_company')}
                <label style={lbl}>Address</label><input value={editingCompany.address || ''} onChange={e => setEditingCompany({...editingCompany, address: e.target.value})} style={inp} />
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div><label style={lbl}>Phone</label><input value={editingCompany.phone || ''} onChange={e => setEditingCompany({...editingCompany, phone: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Email</label><input value={editingCompany.email || ''} onChange={e => setEditingCompany({...editingCompany, email: e.target.value})} style={inp} /></div>
                </div>
                <label style={lbl}>Support Phone</label><input value={editingCompany.support_phone || ''} onChange={e => setEditingCompany({...editingCompany, support_phone: e.target.value})} placeholder="346-428-7864" style={inp} />
                <label style={lbl}>Support Email</label><input value={editingCompany.support_email || ''} onChange={e => setEditingCompany({...editingCompany, support_email: e.target.value})} placeholder="support@company.com" style={inp} />
                <label style={lbl}>Support Website</label><input value={editingCompany.support_website || ''} onChange={e => setEditingCompany({...editingCompany, support_website: e.target.value})} placeholder="company.com" style={inp} />
                <label style={lbl}>TDLR License Number (optional)</label>
                <input value={editingCompany.tdlr_license_number || ''} onChange={e => setEditingCompany({...editingCompany, tdlr_license_number: e.target.value})} placeholder="Texas tow-company license #" style={inp} />
                {/* B165 — tier dropdowns are DISABLED when this company has a
                    live Stripe subscription. The admin path UPDATEs companies.tier
                    directly with no Stripe-side cascade, so using it on a live
                    subscriber would put the customer on a new tier in our DB
                    while their Stripe billing continues at the OLD rate (silent
                    until next renewal). Customer-facing forced-upgrade modal
                    (B165 changeTier flow) is the correct path for live
                    subscribers. Dropdowns remain editable for unattached
                    companies (admin-onboarded, A1 today, proposal-code customers
                    between issue and redeem) where DB-only edits are safe. */}
                {(() => {
                  const isLiveSubscriber = editingCompany.stripe_subscription_id != null
                  return (
                    <>
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                        <div>
                          <label style={lbl}>Account Type</label>
                          <select value={editingCompany.tier_type || 'enforcement'} disabled={isLiveSubscriber} onChange={e => setEditingCompany({...editingCompany, tier_type: e.target.value, tier: e.target.value === 'enforcement' ? 'legacy' : 'essential'})} style={{ ...inp, opacity: isLiveSubscriber ? 0.5 : 1, cursor: isLiveSubscriber ? 'not-allowed' : 'pointer' }}>
                            <option value="enforcement">Enforcement</option>
                            <option value="property_management">Property Management</option>
                          </select>
                        </div>
                        <div>
                          <label style={lbl}>Service Tier</label>
                          <select value={editingCompany.tier || 'legacy'} disabled={isLiveSubscriber} onChange={e => setEditingCompany({...editingCompany, tier: e.target.value})} style={{ ...inp, opacity: isLiveSubscriber ? 0.5 : 1, cursor: isLiveSubscriber ? 'not-allowed' : 'pointer' }}>
                            {(editingCompany.tier_type || 'enforcement') === 'enforcement'
                              ? <><option value="starter">Starter</option><option value="growth">Growth</option><option value="legacy">Legacy</option></>
                              : <><option value="essential">Essential</option><option value="professional">Professional</option><option value="enterprise">Enterprise</option></>
                            }
                          </select>
                        </div>
                      </div>
                      {isLiveSubscriber && (
                        <p style={{ color: '#fbbf24', fontSize: 11, margin: '6px 0 0', lineHeight: 1.5 }}>
                          ⓘ Live Stripe subscriber — tier change must go through the customer-facing upgrade flow so it cascades to billing. This dropdown is editable only for unattached companies (no <code>stripe_subscription_id</code>).
                        </p>
                      )}
                    </>
                  )
                })()}
                <div>
                  <label style={{ ...lbl, display:'flex', alignItems:'center', gap:'8px' }}>
                    Color Theme
                    <span style={{ width:'14px', height:'14px', borderRadius:'50%', background:({'gold':'#C9A227','blue':'#1565C0','green':'#2E7D32','grey':'#546E7A','red':'#B71C1C'} as Record<string,string>)[editingCompany.theme || 'gold'] || '#C9A227', display:'inline-block', border:'1px solid rgba(255,255,255,0.2)', flexShrink:0 }} />
                  </label>
                  <select value={editingCompany.theme || 'gold'} onChange={e => setEditingCompany({...editingCompany, theme: e.target.value})} style={inp}>
                    <option value="gold">Gold (Default)</option>
                    <option value="blue">Ocean Blue</option>
                    <option value="green">Forest Green</option>
                    <option value="grey">Steel Grey</option>
                    <option value="red">Crimson</option>
                  </select>
                </div>
                <label style={lbl}>Active</label>
                <select value={editingCompany.is_active ? 'true' : 'false'} onChange={e => setEditingCompany({...editingCompany, is_active: e.target.value === 'true'})} style={inp}>
                  <option value="true">Yes</option><option value="false">No</option>
                </select>
                <div style={{ display:'flex', gap:'8px' }}>
                  <button onClick={saveCompany} style={{ ...bGold, flex:1 }}>Save Changes</button>
                  <button onClick={() => setEditingCompany(null)} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {fC().map((c, i) => (
              <div key={i} style={{...card, opacity: !showActiveCompanies && !c.is_active ? 0.5 : 1}}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'8px' }}>
                  <div>
                    <p style={{ color:'white', fontSize:'14px', fontWeight:'bold', margin:'0' }}>{c.name}</p>
                    <p style={{ color:'#aaa', fontSize:'11px', margin:'3px 0 0' }}>{[c.email, c.phone].filter(Boolean).join(' · ') || '—'}</p>
                    {(c.tier || c.tier_type) && (
                      <div style={{ display:'flex', gap:'4px', marginTop:'4px', flexWrap:'wrap' as const, alignItems:'center' }}>
                        {c.tier_type && <span style={{ fontSize:'9px', padding:'1px 6px', borderRadius:'10px', background: c.tier_type === 'enforcement' ? '#1a1230' : '#0e1a2a', color: c.tier_type === 'enforcement' ? '#b39ddb' : '#4fc3f7', border:`1px solid ${c.tier_type === 'enforcement' ? '#7c4dff' : '#0288d1'}`, textTransform:'uppercase' as const, letterSpacing:'0.05em', fontWeight:'bold' }}>{c.tier_type === 'enforcement' ? 'Enforcement' : 'Property Mgmt'}</span>}
                        {c.tier && <span style={{ fontSize:'9px', padding:'1px 6px', borderRadius:'10px', background:'#1a1f0e', color:'#C9A227', border:'1px solid #C9A227', textTransform:'uppercase' as const, letterSpacing:'0.05em', fontWeight:'bold' }}>{c.tier}</span>}
                        {getCompanyPrice(c) && <span style={{ color:'#555', fontSize:'11px' }}>{getCompanyPrice(c)}</span>}
                      </div>
                    )}
                  </div>
                  <span style={badge(c.is_active)}>{c.is_active ? 'Active' : 'Inactive'}</span>
                </div>
                {c.address && <p style={{ color:'#555', fontSize:'11px', margin:'0 0 10px' }}>{c.address}</p>}
                <div style={{ display:'flex', gap:'6px' }}>
                  <button onClick={() => { setEditingCompany({...c}); setShowAddCompany(false) }} style={editBtn}>Edit</button>
                  {/* B229 — Activate/Deactivate buttons REMOVED. Cascade
                      lives in /admin_console → subscriber drawer, gated
                      by the super_admin_(de)activate_company DEFINER
                      RPC with type-to-confirm. Access-only, audited,
                      role-enforced server-side. */}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── PROPERTIES ── */}
        {activeTab === 'properties' && (
          <div>
            <div style={{ display:'flex', gap:'8px', marginBottom:'12px', alignItems:'center' }}>
              <input value={propertySearch} onChange={e => setPropertySearch(e.target.value)} placeholder="Search properties..." style={{ ...inp, flex:1, marginTop:0, marginBottom:0 }} />
              <button onClick={() => setShowActiveProperties(s => !s)} style={{ padding:'4px 10px', background: showActiveProperties ? '#1a1f2e' : '#111', color: showActiveProperties ? '#C9A227' : '#555', border:`1px solid ${showActiveProperties ? '#C9A227' : '#333'}`, borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial', whiteSpace:'nowrap' as const }}>{showActiveProperties ? '● Active Only' : '○ Show All'}</button>
            </div>
            <button onClick={() => { setShowAddProperty(!showAddProperty); setEditingProperty(null) }} style={{ ...bGold, width:'100%', marginBottom:'12px' }}>+ Add Property</button>

            {showAddProperty && !editingProperty && (
              <div style={addCard}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Property</p>
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>Property Name *</label><input value={newProperty.name} onChange={e => setNewProperty({...newProperty, name: e.target.value})} style={inp} /></div>
                  <div style={{ gridColumn:'span 2' }}>
                    <label style={lbl}>Company</label>
                    <select value={newProperty.company} onChange={e => setNewProperty({...newProperty, company: e.target.value})} style={inp}>
                      <option value=''>None</option>
                      {companies.map((c,i) => <option key={i} value={c.name}>{c.name}</option>)}
                    </select>
                  </div>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>Address</label><input value={newProperty.address} onChange={e => setNewProperty({...newProperty, address: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>City</label><input value={newProperty.city} onChange={e => setNewProperty({...newProperty, city: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>State</label><input value={newProperty.state} onChange={e => setNewProperty({...newProperty, state: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Zip</label><input value={newProperty.zip} onChange={e => setNewProperty({...newProperty, zip: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Visitor Capacity</label><input type="number" value={newProperty.visitor_capacity} onChange={e => setNewProperty({...newProperty, visitor_capacity: e.target.value})} style={inp} /></div>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>PM Name</label><input value={newProperty.pm_name} onChange={e => setNewProperty({...newProperty, pm_name: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>PM Phone</label><input value={newProperty.pm_phone} onChange={e => setNewProperty({...newProperty, pm_phone: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>PM Email</label><input value={newProperty.pm_email} onChange={e => setNewProperty({...newProperty, pm_email: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Active</label><select value={newProperty.is_active ? 'true' : 'false'} onChange={e => setNewProperty({...newProperty, is_active: e.target.value === 'true'})} style={inp}><option value="true">Yes</option><option value="false">No</option></select></div>
                </div>
                <div style={{ display:'flex', gap:'8px' }}>
                  <button onClick={addProperty} disabled={addPropertySubmitting} style={{ ...bGold, flex:1, opacity: addPropertySubmitting ? 0.6 : 1, cursor: addPropertySubmitting ? 'not-allowed' : 'pointer' }}>{addPropertySubmitting ? 'Adding…' : 'Add Property'}</button>
                  <button onClick={() => setShowAddProperty(false)} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {editingProperty && (
              <div style={editCard}>
                <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Editing — {editingProperty.name}</p>
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>Property Name *</label><input value={editingProperty.name || ''} onChange={e => setEditingProperty({...editingProperty, name: e.target.value})} style={inp} /></div>
                  <div style={{ gridColumn:'span 2' }}>
                    <label style={lbl}>Company</label>
                    <select value={editingProperty.company || ''} onChange={e => setEditingProperty({...editingProperty, company: e.target.value})} style={inp}>
                      <option value=''>None</option>
                      {companies.map((c,i) => <option key={i} value={c.name}>{c.name}</option>)}
                    </select>
                  </div>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>Address</label><input value={editingProperty.address || ''} onChange={e => setEditingProperty({...editingProperty, address: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>City</label><input value={editingProperty.city || ''} onChange={e => setEditingProperty({...editingProperty, city: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>State</label><input value={editingProperty.state || ''} onChange={e => setEditingProperty({...editingProperty, state: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Zip</label><input value={editingProperty.zip || ''} onChange={e => setEditingProperty({...editingProperty, zip: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Visitor Capacity</label><input type="number" value={editingProperty.visitor_capacity || ''} onChange={e => setEditingProperty({...editingProperty, visitor_capacity: e.target.value})} style={inp} /></div>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>PM Name</label><input value={editingProperty.pm_name || ''} onChange={e => setEditingProperty({...editingProperty, pm_name: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>PM Phone</label><input value={editingProperty.pm_phone || ''} onChange={e => setEditingProperty({...editingProperty, pm_phone: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>PM Email</label><input value={editingProperty.pm_email || ''} onChange={e => setEditingProperty({...editingProperty, pm_email: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Active</label><select value={editingProperty.is_active ? 'true' : 'false'} onChange={e => setEditingProperty({...editingProperty, is_active: e.target.value === 'true'})} style={inp}><option value="true">Yes</option><option value="false">No</option></select></div>
                </div>
                <div style={{ display:'flex', gap:'8px' }}>
                  <button onClick={saveProperty} disabled={savePropertySubmitting} style={{ ...bGold, flex:1, opacity: savePropertySubmitting ? 0.6 : 1, cursor: savePropertySubmitting ? 'not-allowed' : 'pointer' }}>{savePropertySubmitting ? 'Saving…' : 'Save Changes'}</button>
                  <button onClick={() => setEditingProperty(null)} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {fP().map((p, i) => (
              <div key={i} style={{...card, opacity: !showActiveProperties && !p.is_active ? 0.5 : 1}}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'6px' }}>
                  <div>
                    <p style={{ color:'white', fontSize:'14px', fontWeight:'bold', margin:'0' }}>{p.name}</p>
                    <p style={{ color:'#C9A227', fontSize:'11px', margin:'3px 0 0' }}>{p.company || 'No company'}</p>
                  </div>
                  <span style={badge(p.is_active)}>{p.is_active ? 'Active' : 'Inactive'}</span>
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:'6px', fontSize:'11px', marginBottom:'10px' }}>
                  <div><span style={{ color:'#555' }}>Address</span><br/><span style={{ color:'#aaa' }}>{[p.address, p.city, p.state].filter(Boolean).join(', ') || '—'}</span></div>
                  <div><span style={{ color:'#555' }}>Visitor cap.</span><br/><span style={{ color:'#aaa' }}>{p.visitor_capacity || '—'}</span></div>
                  <div><span style={{ color:'#555' }}>PM</span><br/><span style={{ color:'#aaa' }}>{p.pm_name || '—'}</span></div>
                </div>
                <div style={{ display:'flex', gap:'6px' }}>
                  {p.is_active
                    ? <button onClick={() => toggleProperty(p, false)} style={{ ...bRed, flex:1 }}>Deactivate</button>
                    : <button onClick={() => toggleProperty(p, true)} style={{ ...bGrn, flex:1 }}>Activate</button>}
                  <button onClick={() => { setEditingProperty({...p}); setShowAddProperty(false) }} style={{ ...editBtn, flex:1 }}>Edit</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── USERS & ROLES ── */}
        {activeTab === 'users' && (
          <div>
            <div style={{ display:'flex', gap:'8px', marginBottom:'12px', alignItems:'center' }}>
              <input value={userSearch} onChange={e => setUserSearch(e.target.value)} placeholder="Search email, role, company..." style={{ ...inp, flex:1, marginTop:0, marginBottom:0 }} />
              <button onClick={() => setShowActiveUsers(s => !s)} style={{ padding:'4px 10px', background: showActiveUsers ? '#1a1f2e' : '#111', color: showActiveUsers ? '#C9A227' : '#555', border:`1px solid ${showActiveUsers ? '#C9A227' : '#333'}`, borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial', whiteSpace:'nowrap' as const }}>{showActiveUsers ? '● Active Only' : '○ Show All'}</button>
            </div>
            <button onClick={() => { setShowAddUser(!showAddUser); setUserMsg('') }} style={{ ...bGold, width:'100%', marginBottom:'12px' }}>+ Add User</button>

            {showAddUser && (
              <div style={addCard}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New User Account</p>
                <label style={lbl}>Email *</label>
                <input type="email" value={newUser.email} onChange={e => setNewUser({...newUser, email: e.target.value})} placeholder="user@example.com" style={inp} />
                <label style={lbl}>Confirm email *</label>
                <input type="email" value={newUserConfirmEmail} onChange={e => setNewUserConfirmEmail(e.target.value)} placeholder="Retype the email exactly" style={inp} autoComplete="off" />
                {newUser.email.trim().length > 0 && newUserConfirmEmail.trim().length > 0
                  && newUser.email.trim().toLowerCase() !== newUserConfirmEmail.trim().toLowerCase() && (
                  <p style={{ color:'#f44336', fontSize:'11px', margin:'-6px 0 8px' }}>Emails do not match.</p>
                )}
                {newUser.role !== 'resident' && (<>
                  <label style={lbl}>Password *</label>
                  <input type="password" value={newUser.password} onChange={e => setNewUser({...newUser, password: e.target.value})} placeholder="Min 8 characters" style={inp} />
                </>)}
                <label style={lbl}>Role</label>
                <select value={newUser.role} onChange={e => setNewUser({...newUser, role: e.target.value})} style={inp}>
                  {/* B45 (2026-05-19): leasing_agent added. Super-admin discretion —
                      no tier gating; admin can provision any role regardless of customer tier. */}
                  {['admin','company_admin','manager','leasing_agent','driver','resident'].map(r => <option key={r} value={r}>{r}</option>)}
                </select>
                {newUser.role === 'resident' && (
                  <p style={{ color:'#fbbf24', fontSize:'11px', margin:'-6px 0 12px' }}>
                    A temp password will be auto-generated and shown once after submit.
                  </p>
                )}
                <label style={lbl}>Company</label>
                <select value={newUser.company} onChange={e => setNewUser({...newUser, company: e.target.value})} style={inp}>
                  <option value=''>None</option>
                  {companies.map((c,i) => <option key={i} value={c.name}>{c.name}</option>)}
                </select>
                <label style={lbl}>Property (pipe-separated for multiple)</label>
                <input value={newUser.property} onChange={e => setNewUser({...newUser, property: e.target.value})} placeholder="Property A|Property B" style={inp} />
                {userMsg && (
                  <div style={{ background: userMsg.includes('success') ? '#1a3a1a' : '#3a1a1a', border:`1px solid ${userMsg.includes('success') ? '#2e7d32' : '#b71c1c'}`, borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}>
                    <p style={{ color: userMsg.includes('success') ? '#4caf50' : '#f44336', fontSize:'12px', margin:'0' }}>{userMsg}</p>
                  </div>
                )}
                <div style={{ display:'flex', gap:'8px' }}>
                  {(() => {
                    // 🟢 A1-cluster Item 4 — submit-gate includes email match.
                    const emailsMatch = newUser.email.trim().length > 0
                      && newUser.email.trim().toLowerCase() === newUserConfirmEmail.trim().toLowerCase()
                    return (
                      <button onClick={addUser} disabled={!emailsMatch}
                        title={!emailsMatch ? 'Retype the confirmation email to match' : undefined}
                        style={{ ...bGold, flex:1, cursor: emailsMatch ? 'pointer' : 'not-allowed', opacity: emailsMatch ? 1 : 0.6 }}>
                        Create User
                      </button>
                    )
                  })()}
                  <button onClick={() => { setShowAddUser(false); setUserMsg('') }} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {/* ── BULK UPLOAD ── */}
            <button
              onClick={() => { setShowBulkUpload(!showBulkUpload); setBulkRows([]); setBulkResults([]) }}
              style={{ ...bGray, width:'100%', marginBottom:'12px', color:'#C9A227', border:'1px solid #C9A227' }}
            >
              {showBulkUpload ? '▲ Hide Bulk Upload' : '↑ Bulk Upload Users'}
            </button>

            {showBulkUpload && (
              <div style={{ ...addCard, marginBottom:'16px' }}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 4px' }}>Bulk Upload Users</p>
                <p style={{ color:'#555', fontSize:'11px', margin:'0 0 14px', lineHeight:'1.6' }}>
                  Download the template, fill it in, then upload to create multiple users at once.
                </p>

                <button onClick={downloadTemplate} style={{ ...bGray, fontSize:'12px', marginBottom:'14px' }}>↓ Download Template</button>

                <label style={lbl}>Upload CSV or Excel (.xlsx)</label>
                <input
                  type="file" accept=".csv,.xlsx,.xls"
                  onChange={e => { const f = e.target.files?.[0]; if (f) handleBulkFile(f) }}
                  style={{ display:'block', width:'100%', marginTop:'6px', marginBottom:'12px', color:'#aaa', fontSize:'12px', boxSizing:'border-box' }}
                />

                {/* Preview table */}
                {bulkRows.length > 0 && !bulkProcessing && bulkResults.length === 0 && (
                  <>
                    <p style={{ color:'#aaa', fontSize:'12px', margin:'0 0 8px' }}>
                      {bulkRows.length} row{bulkRows.length !== 1 ? 's' : ''} found — preview:
                    </p>
                    <div style={{ overflowX:'auto', marginBottom:'12px', background:'#0f1117', borderRadius:'6px', border:'1px solid #2a2f3d' }}>
                      <table style={{ width:'100%', borderCollapse:'collapse', fontSize:'11px' }}>
                        <thead>
                          <tr style={{ borderBottom:'1px solid #2a2f3d' }}>
                            {['email','role','company','property','name'].map(h => (
                              <th key={h} style={{ color:'#C9A227', textAlign:'left', padding:'6px 8px', textTransform:'uppercase', fontSize:'10px', whiteSpace:'nowrap' }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {bulkRows.slice(0, 10).map((row, i) => (
                            <tr key={i} style={{ borderBottom:'1px solid #1e2535' }}>
                              {['email','role','company','property','name'].map(h => (
                                <td key={h} style={{ color:'#aaa', padding:'5px 8px', maxWidth:'140px', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{row[h] || '—'}</td>
                              ))}
                            </tr>
                          ))}
                          {bulkRows.length > 10 && (
                            <tr>
                              <td colSpan={5} style={{ color:'#555', padding:'5px 8px', fontSize:'10px' }}>
                                …and {bulkRows.length - 10} more
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                    <button onClick={processBulkUsers} style={{ ...bGold, width:'100%' }}>
                      Create All {bulkRows.length} Users
                    </button>
                  </>
                )}

                {/* Progress bar */}
                {bulkProcessing && (
                  <div style={{ background:'#0f1117', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'16px', textAlign:'center' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 10px' }}>
                      Processing {bulkProgress.current} of {bulkProgress.total}…
                    </p>
                    <div style={{ background:'#1e2535', borderRadius:'4px', height:'6px', overflow:'hidden' }}>
                      <div style={{
                        width: `${Math.round((bulkProgress.current / bulkProgress.total) * 100)}%`,
                        height:'100%', background:'#C9A227', borderRadius:'4px', transition:'width 0.2s'
                      }} />
                    </div>
                  </div>
                )}

                {/* Results */}
                {bulkResults.length > 0 && !bulkProcessing && (
                  <>
                    <div style={{ display:'flex', gap:'8px', marginBottom:'10px' }}>
                      <div style={{ flex:1, background:'#1a3a1a', border:'1px solid #2e7d32', borderRadius:'8px', padding:'10px', textAlign:'center' }}>
                        <p style={{ color:'#4caf50', fontWeight:'bold', fontSize:'18px', margin:'0' }}>{bulkResults.filter(r => r.status === 'success').length}</p>
                        <p style={{ color:'#4caf50', fontSize:'11px', margin:'2px 0 0' }}>Created</p>
                      </div>
                      <div style={{ flex:1, background: bulkResults.some(r => r.status === 'error') ? '#3a1a1a' : '#1e2535', border:`1px solid ${bulkResults.some(r => r.status === 'error') ? '#b71c1c' : '#2a2f3d'}`, borderRadius:'8px', padding:'10px', textAlign:'center' }}>
                        <p style={{ color: bulkResults.some(r => r.status === 'error') ? '#f44336' : '#555', fontWeight:'bold', fontSize:'18px', margin:'0' }}>{bulkResults.filter(r => r.status === 'error').length}</p>
                        <p style={{ color: bulkResults.some(r => r.status === 'error') ? '#f44336' : '#555', fontSize:'11px', margin:'2px 0 0' }}>Failed</p>
                      </div>
                    </div>

                    <div style={{ overflowX:'auto', marginBottom:'10px', background:'#0f1117', borderRadius:'6px', border:'1px solid #2a2f3d', maxHeight:'260px', overflowY:'auto' }}>
                      <table style={{ width:'100%', borderCollapse:'collapse', fontSize:'11px' }}>
                        <thead>
                          <tr style={{ borderBottom:'1px solid #2a2f3d' }}>
                            {['Email','Role','Status','Note'].map(h => (
                              <th key={h} style={{ color:'#C9A227', textAlign:'left', padding:'6px 8px', textTransform:'uppercase', fontSize:'10px', whiteSpace:'nowrap', position:'sticky', top:0, background:'#0f1117' }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {bulkResults.map((r, i) => (
                            <tr key={i} style={{ borderBottom:'1px solid #1e2535' }}>
                              <td style={{ color:'#aaa', padding:'5px 8px', maxWidth:'180px', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{r.email}</td>
                              <td style={{ color:'#aaa', padding:'5px 8px', whiteSpace:'nowrap' }}>{r.role}</td>
                              <td style={{ padding:'5px 8px', whiteSpace:'nowrap' }}>
                                <span style={{ color: r.status === 'success' ? '#4caf50' : '#f44336', fontWeight:'bold' }}>
                                  {r.status === 'success' ? '✓' : '✗'} {r.status}
                                </span>
                              </td>
                              <td style={{ color:'#555', padding:'5px 8px', fontSize:'10px' }}>
                                {r.error || (r.status === 'success' ? `Temp pw: ${r.email.split('@')[0]}!A1` : '')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div style={{ display:'flex', gap:'8px' }}>
                      <button onClick={downloadResults} style={{ ...bGray, flex:1, fontSize:'12px' }}>↓ Download Results</button>
                      <button onClick={() => { setBulkRows([]); setBulkResults([]); setBulkProgress({ current:0, total:0 }) }} style={{ ...bGray, flex:1, fontSize:'12px' }}>Start Over</button>
                    </div>
                  </>
                )}
              </div>
            )}

            {([
              ['admin', 'Admins'],
              ['company_admin', 'Company Admins'],
              ['manager', 'Property Managers'],
              ['leasing_agent', 'Leasing Agents'],
              ['driver', 'Drivers'],
              ['resident', 'Residents'],
            ] as [string, string][]).map(([role, label]) => {
              const groupUsers = fU().filter(u => u.role === role)
              if (groupUsers.length === 0) return null
              const collapsed = collapsedGroups.has(role)
              return (
                <div key={role} style={{ marginBottom:'8px' }}>
                  <div onClick={() => toggleGroup(role)} style={{ background:'#1a1f2e', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'10px 14px', marginBottom:'6px', cursor:'pointer', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                    <div style={{ display:'flex', alignItems:'center', gap:'10px' }}>
                      <span style={{ color:'#aaa', fontSize:'12px' }}>{collapsed ? '▶' : '▼'}</span>
                      <span style={{ color:'#C9A227', fontWeight:'bold', fontSize:'12px' }}>{label}</span>
                    </div>
                    <span style={{ background:'#C9A227', color:'#0f1117', borderRadius:'10px', fontSize:'10px', padding:'2px 8px', fontWeight:'bold' }}>{groupUsers.length}</span>
                  </div>
                  {!collapsed && groupUsers.map((u, i) => (
                    <div key={i} style={{ ...card, marginBottom:'6px' }}>
                      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start' }}>
                        <div>
                          <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:'0' }}>{u.email}</p>
                          <p style={{ color:'#aaa', fontSize:'11px', margin:'3px 0 0' }}>{u.company || 'No company'}</p>
                        </div>
                        <span style={{ background:'#1e2535', color:'#C9A227', padding:'3px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold', border:'1px solid #C9A227' }}>{u.role}</span>
                      </div>
                      {u.property && <p style={{ color:'#555', fontSize:'11px', margin:'6px 0 0' }}>Properties: {u.property}</p>}
                      <div style={{ marginTop:'8px' }}>
                        <button onClick={() => { setResetPwTarget(resetPwTarget === u.email ? null : u.email); setResetPwForm({ newPw:'', confirmPw:'' }); setResetPwMsg('') }}
                          style={{ padding:'4px 10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                          {resetPwTarget === u.email ? 'Cancel' : 'Reset Password'}
                        </button>
                      </div>
                      {resetPwTarget === u.email && (
                        <div style={{ marginTop:'10px', borderTop:'1px solid #2a2f3d', paddingTop:'10px' }}>
                          <input type="password" value={resetPwForm.newPw} onChange={e => setResetPwForm(f => ({...f, newPw: e.target.value}))}
                            placeholder="New password (min 8 chars)" style={{ ...inp, marginBottom:'8px' }} />
                          <input type="password" value={resetPwForm.confirmPw} onChange={e => setResetPwForm(f => ({...f, confirmPw: e.target.value}))}
                            placeholder="Confirm new password" style={{ ...inp, marginBottom:'8px' }} />
                          {resetPwMsg && (
                            <p style={{ color: resetPwMsg.includes('success') ? '#4caf50' : '#f44336', fontSize:'12px', margin:'0 0 8px' }}>{resetPwMsg}</p>
                          )}
                          <button onClick={resetUserPassword}
                            style={{ width:'100%', padding:'8px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'12px', border:'none', borderRadius:'6px', cursor:'pointer', fontFamily:'Arial' }}>
                            Save New Password
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )
            })}
          </div>
        )}

        {/* ── DRIVERS ── */}
        {activeTab === 'drivers' && (
          <div>
            <div style={{ display:'flex', gap:'8px', marginBottom:'12px', alignItems:'center' }}>
              <input value={driverSearch} onChange={e => setDriverSearch(e.target.value)} placeholder="Search name, email, company..." style={{ ...inp, flex:1, marginTop:0, marginBottom:0 }} />
              <button onClick={() => setShowActiveDrivers(s => !s)} style={{ padding:'4px 10px', background: showActiveDrivers ? '#1a1f2e' : '#111', color: showActiveDrivers ? '#C9A227' : '#555', border:`1px solid ${showActiveDrivers ? '#C9A227' : '#333'}`, borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial', whiteSpace:'nowrap' as const }}>{showActiveDrivers ? '● Active Only' : '○ Show All'}</button>
            </div>
            <button onClick={() => { setShowAddDriver(!showAddDriver); setEditingDriver(null); setDriverMsg('') }} style={{ ...bGold, width:'100%', marginBottom:'12px' }}>+ Add Driver</button>

            {showAddDriver && !editingDriver && (
              <div style={addCard}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Driver</p>
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>Full Name *</label><input value={newDriver.name} onChange={e => setNewDriver({...newDriver, name: e.target.value})} style={inp} /></div>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>Email *</label><input value={newDriver.email} onChange={e => setNewDriver({...newDriver, email: e.target.value})} style={inp} /></div>
                  <div style={{ gridColumn:'span 2' }}>
                    <label style={lbl}>Confirm email *</label>
                    <input type="email" value={newDriverConfirmEmail} onChange={e => setNewDriverConfirmEmail(e.target.value)} placeholder="Retype the email exactly" style={inp} autoComplete="off" />
                    {newDriver.email.trim().length > 0 && newDriverConfirmEmail.trim().length > 0
                      && newDriver.email.trim().toLowerCase() !== newDriverConfirmEmail.trim().toLowerCase() && (
                      <p style={{ color:'#f44336', fontSize:'11px', margin:'-6px 0 8px' }}>Emails do not match.</p>
                    )}
                  </div>
                  <div><label style={lbl}>Phone</label><input value={newDriver.phone} onChange={e => setNewDriver({...newDriver, phone: e.target.value})} style={inp} /></div>
                  <div>
                    <label style={lbl}>Company</label>
                    <select value={newDriver.company} onChange={e => setNewDriver({...newDriver, company: e.target.value})} style={inp}>
                      <option value=''>None</option>
                      {companies.map((c,i) => <option key={i} value={c.name}>{c.name}</option>)}
                    </select>
                  </div>
                  <div><label style={lbl}>Operator License</label><input value={newDriver.operator_license} onChange={e => setNewDriver({...newDriver, operator_license: e.target.value})} style={inp} /></div>
                  <div style={{ gridColumn:'span 2' }}>
                    <label style={lbl}>Assigned Properties</label>
                    {(() => {
                      const dProps = newDriver.company ? properties.filter((p: any) => p.company === newDriver.company) : []
                      return (
                        <div style={{ marginTop:'6px', marginBottom:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px' }}>
                          {!newDriver.company ? (
                            <p style={{ color:'#555', fontSize:'12px', margin:'0' }}>Select a company first to see available properties.</p>
                          ) : dProps.length === 0 ? (
                            <p style={{ color:'#555', fontSize:'12px', margin:'0' }}>No properties found for this company.</p>
                          ) : (
                            <>
                              <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'4px' }}>
                                <input type="checkbox"
                                  checked={newDriver.assigned_properties.length === dProps.length}
                                  onChange={e => setNewDriver({...newDriver, assigned_properties: e.target.checked ? dProps.map((p: any) => p.name) : []})}
                                  style={{ accentColor:'#C9A227', cursor:'pointer' }}
                                />
                                <span style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold' }}>Select All</span>
                              </label>
                              {dProps.map((p: any, i: number) => (
                                <label key={i} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer' }}>
                                  <input type="checkbox"
                                    checked={newDriver.assigned_properties.includes(p.name)}
                                    onChange={e => {
                                      if (e.target.checked) setNewDriver({...newDriver, assigned_properties: [...newDriver.assigned_properties, p.name]})
                                      else setNewDriver({...newDriver, assigned_properties: newDriver.assigned_properties.filter((n: string) => n !== p.name)})
                                    }}
                                    style={{ accentColor:'#C9A227', cursor:'pointer' }}
                                  />
                                  <span style={{ color:'#aaa', fontSize:'12px' }}>{p.name}</span>
                                </label>
                              ))}
                            </>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                </div>
                {driverMsg && (
                  <div style={{ background: driverMsg.includes('created') ? '#1a3a1a' : '#3a1a1a', border:`1px solid ${driverMsg.includes('created') ? '#2e7d32' : '#b71c1c'}`, borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}>
                    <p style={{ color: driverMsg.includes('created') ? '#4caf50' : '#f44336', fontSize:'12px', margin:'0', wordBreak:'break-all' }}>{driverMsg}</p>
                  </div>
                )}
                <div style={{ display:'flex', gap:'8px' }}>
                  {(() => {
                    // 🟢 A1-cluster Item 4 — submit-gate includes email match.
                    const emailsMatch = newDriver.email.trim().length > 0
                      && newDriver.email.trim().toLowerCase() === newDriverConfirmEmail.trim().toLowerCase()
                    return (
                      <button onClick={addDriver} disabled={!emailsMatch}
                        title={!emailsMatch ? 'Retype the confirmation email to match' : undefined}
                        style={{ ...bGold, flex:1, cursor: emailsMatch ? 'pointer' : 'not-allowed', opacity: emailsMatch ? 1 : 0.6 }}>
                        Add Driver
                      </button>
                    )
                  })()}
                  <button onClick={() => { setShowAddDriver(false); setDriverMsg('') }} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {editingDriver && (
              <div style={editCard}>
                <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Editing — {editingDriver.name}</p>
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div style={{ gridColumn:'span 2' }}><label style={lbl}>Full Name</label><input value={editingDriver.name || ''} onChange={e => setEditingDriver({...editingDriver, name: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Phone</label><input value={editingDriver.phone || ''} onChange={e => setEditingDriver({...editingDriver, phone: e.target.value})} style={inp} /></div>
                  <div>
                    <label style={lbl}>Company</label>
                    <select value={editingDriver.company || ''} onChange={e => setEditingDriver({...editingDriver, company: e.target.value})} style={inp}>
                      <option value=''>None</option>
                      {companies.map((c,i) => <option key={i} value={c.name}>{c.name}</option>)}
                    </select>
                  </div>
                  <div><label style={lbl}>Operator License</label><input value={editingDriver.operator_license || ''} onChange={e => setEditingDriver({...editingDriver, operator_license: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Active</label><select value={editingDriver.is_active ? 'true' : 'false'} onChange={e => setEditingDriver({...editingDriver, is_active: e.target.value === 'true'})} style={inp}><option value="true">Yes</option><option value="false">No</option></select></div>
                  <div style={{ gridColumn:'span 2' }}>
                    <label style={lbl}>Assigned Properties</label>
                    {(() => {
                      const eProps = editingDriver.company ? properties.filter((p: any) => p.company === editingDriver.company) : []
                      return (
                        <div style={{ marginTop:'6px', marginBottom:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px' }}>
                          {!editingDriver.company ? (
                            <p style={{ color:'#555', fontSize:'12px', margin:'0' }}>Select a company first to see available properties.</p>
                          ) : eProps.length === 0 ? (
                            <p style={{ color:'#555', fontSize:'12px', margin:'0' }}>No properties found for this company.</p>
                          ) : (
                            <>
                              <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'4px' }}>
                                <input type="checkbox"
                                  checked={(editingDriver.assigned_properties || []).length === eProps.length}
                                  onChange={e => setEditingDriver({...editingDriver, assigned_properties: e.target.checked ? eProps.map((p: any) => p.name) : []})}
                                  style={{ accentColor:'#C9A227', cursor:'pointer' }}
                                />
                                <span style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold' }}>Select All</span>
                              </label>
                              {eProps.map((p: any, i: number) => (
                                <label key={i} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer' }}>
                                  <input type="checkbox"
                                    checked={(editingDriver.assigned_properties || []).includes(p.name)}
                                    onChange={e => {
                                      const cur: string[] = editingDriver.assigned_properties || []
                                      if (e.target.checked) setEditingDriver({...editingDriver, assigned_properties: [...cur, p.name]})
                                      else setEditingDriver({...editingDriver, assigned_properties: cur.filter((n: string) => n !== p.name)})
                                    }}
                                    style={{ accentColor:'#C9A227', cursor:'pointer' }}
                                  />
                                  <span style={{ color:'#aaa', fontSize:'12px' }}>{p.name}</span>
                                </label>
                              ))}
                            </>
                          )}
                        </div>
                      )
                    })()}
                  </div>
                </div>
                <div style={{ display:'flex', gap:'8px' }}>
                  <button onClick={saveDriver} style={{ ...bGold, flex:1 }}>Save Changes</button>
                  <button onClick={() => setEditingDriver(null)} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {fD().map((d, i) => (
              <div key={i} style={{...card, opacity: !showActiveDrivers && !d.is_active ? 0.5 : 1}}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'8px' }}>
                  <div>
                    <p style={{ color:'white', fontSize:'14px', fontWeight:'bold', margin:'0' }}>{d.name}</p>
                    <p style={{ color:'#aaa', fontSize:'11px', margin:'3px 0 0' }}>{d.email}</p>
                  </div>
                  <span style={badge(d.is_active)}>{d.is_active ? 'Active' : 'Inactive'}</span>
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'repeat(2,1fr)', gap:'6px', fontSize:'11px', marginBottom:'10px' }}>
                  <div><span style={{ color:'#555' }}>Company</span><br/><span style={{ color:'#aaa' }}>{d.company || '—'}</span></div>
                  <div><span style={{ color:'#555' }}>License</span><br/><span style={{ color:'#aaa' }}>{d.operator_license || '—'}</span></div>
                  {d.assigned_properties?.length > 0 && <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555' }}>Properties</span><br/><span style={{ color:'#aaa' }}>{Array.isArray(d.assigned_properties) ? d.assigned_properties.join(', ') : d.assigned_properties}</span></div>}
                </div>
                <div style={{ display:'flex', gap:'6px' }}>
                  <button onClick={() => { setEditingDriver({...d, assigned_properties: Array.isArray(d.assigned_properties) ? d.assigned_properties : (d.assigned_properties || '').split('|').map((p: string) => p.trim()).filter(Boolean)}); setShowAddDriver(false) }} style={editBtn}>Edit</button>
                  {d.is_active ? <button onClick={() => toggleDriver(d, false)} style={bRed}>Deactivate</button>
                               : <button onClick={() => toggleDriver(d, true)} style={bGrn}>Activate</button>}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── STORAGE FACILITIES ── */}
        {activeTab === 'facilities' && (
          <div>
            <div style={{ display:'flex', gap:'8px', marginBottom:'12px', alignItems:'center' }}>
              <input value={facilitySearch} onChange={e => setFacilitySearch(e.target.value)} placeholder="Search facilities..." style={{ ...inp, flex:1, marginTop:0, marginBottom:0 }} />
              <button onClick={() => setShowActiveFacilities(s => !s)} style={{ padding:'4px 10px', background: showActiveFacilities ? '#1a1f2e' : '#111', color: showActiveFacilities ? '#C9A227' : '#555', border:`1px solid ${showActiveFacilities ? '#C9A227' : '#333'}`, borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial', whiteSpace:'nowrap' as const }}>{showActiveFacilities ? '● Active Only' : '○ Show All'}</button>
            </div>
            <button onClick={() => { setShowAddFacility(!showAddFacility); setEditingFacility(null) }} style={{ ...bGold, width:'100%', marginBottom:'12px' }}>+ Add Storage Facility</button>

            {showAddFacility && !editingFacility && (
              <div style={addCard}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Storage Facility</p>
                <label style={lbl}>Name *</label><input value={newFacility.name} onChange={e => setNewFacility({...newFacility, name: e.target.value})} style={inp} />
                <label style={lbl}>Address</label><input value={newFacility.address} onChange={e => setNewFacility({...newFacility, address: e.target.value})} style={inp} />
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div><label style={lbl}>Phone</label><input value={newFacility.phone} onChange={e => setNewFacility({...newFacility, phone: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Email</label><input value={newFacility.email} onChange={e => setNewFacility({...newFacility, email: e.target.value})} style={inp} /></div>
                </div>
                <label style={lbl}>VSF License Number (optional)</label>
                <input value={newFacility.vsf_license_number} onChange={e => setNewFacility({...newFacility, vsf_license_number: e.target.value})} placeholder="Vehicle Storage Facility license #" style={inp} />
                <label style={lbl}>Active</label>
                <select value={newFacility.is_active ? 'true' : 'false'} onChange={e => setNewFacility({...newFacility, is_active: e.target.value === 'true'})} style={inp}>
                  <option value="true">Yes</option><option value="false">No</option>
                </select>
                <div style={{ display:'flex', gap:'8px' }}>
                  <button onClick={addFacility} style={{ ...bGold, flex:1 }}>Add Facility</button>
                  <button onClick={() => setShowAddFacility(false)} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {editingFacility && (
              <div style={editCard}>
                <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Editing — {editingFacility.name}</p>
                <label style={lbl}>Name *</label><input value={editingFacility.name || ''} onChange={e => setEditingFacility({...editingFacility, name: e.target.value})} style={inp} />
                <label style={lbl}>Address</label><input value={editingFacility.address || ''} onChange={e => setEditingFacility({...editingFacility, address: e.target.value})} style={inp} />
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
                  <div><label style={lbl}>Phone</label><input value={editingFacility.phone || ''} onChange={e => setEditingFacility({...editingFacility, phone: e.target.value})} style={inp} /></div>
                  <div><label style={lbl}>Email</label><input value={editingFacility.email || ''} onChange={e => setEditingFacility({...editingFacility, email: e.target.value})} style={inp} /></div>
                </div>
                <label style={lbl}>VSF License Number (optional)</label>
                <input value={editingFacility.vsf_license_number || ''} onChange={e => setEditingFacility({...editingFacility, vsf_license_number: e.target.value})} placeholder="Vehicle Storage Facility license #" style={inp} />
                <label style={lbl}>Active</label>
                <select value={editingFacility.is_active ? 'true' : 'false'} onChange={e => setEditingFacility({...editingFacility, is_active: e.target.value === 'true'})} style={inp}>
                  <option value="true">Yes</option><option value="false">No</option>
                </select>
                <div style={{ display:'flex', gap:'8px' }}>
                  <button onClick={saveFacility} style={{ ...bGold, flex:1 }}>Save Changes</button>
                  <button onClick={() => setEditingFacility(null)} style={bGray}>Cancel</button>
                </div>
              </div>
            )}

            {fF().map((f, i) => (
              <div key={i} style={{...card, opacity: !showActiveFacilities && !f.is_active ? 0.5 : 1}}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'8px' }}>
                  <div>
                    <p style={{ color:'white', fontSize:'14px', fontWeight:'bold', margin:'0' }}>{f.name}</p>
                    <p style={{ color:'#aaa', fontSize:'11px', margin:'3px 0 0' }}>{[f.phone, f.email].filter(Boolean).join(' · ') || '—'}</p>
                  </div>
                  <span style={badge(f.is_active)}>{f.is_active ? 'Active' : 'Inactive'}</span>
                </div>
                {f.address && <p style={{ color:'#555', fontSize:'11px', margin:'0 0 10px' }}>{f.address}</p>}
                <div style={{ display:'flex', gap:'6px' }}>
                  <button onClick={() => { setEditingFacility({...f}); setShowAddFacility(false) }} style={editBtn}>Edit</button>
                  {f.is_active ? <button onClick={() => toggleFacility(f, false)} style={bRed}>Deactivate</button>
                               : <button onClick={() => toggleFacility(f, true)} style={bGrn}>Activate</button>}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* ── AUDIT LOG ── */}
        {activeTab === 'auditlog' && (() => {
          // 🔴 The date range is applied by the SERVER now (see
          // fetchAuditLogs). This filter is the search box ONLY, and the
          // search box can only ever see rows already loaded — which is
          // why auditEmptyMessage says so instead of claiming "no results".
          const filtered = allAuditLogs.filter(log => matchesAuditSearch(log, auditSearch))
          const coverage = auditCoverageLine(auditDateFilter, auditExhausted, auditOldest, allAuditLogs.length)
          return (
            <div>
              <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'10px' }}>
                {[{k:'today',l:'Today'},{k:'week',l:'This Week'},{k:'month',l:'Month'},{k:'all',l:'All'}].map(f => (
                  <button key={f.k} onClick={() => setAuditDateFilter(f.k)}
                    style={{ flex:1, padding:'7px', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', background: auditDateFilter === f.k ? '#C9A227' : 'transparent', color: auditDateFilter === f.k ? '#0f1117' : '#888', fontFamily:'Arial' }}>
                    {f.l}
                  </button>
                ))}
              </div>
              <input value={auditSearch} onChange={e => setAuditSearch(e.target.value)} placeholder="Search email, action, table, record id, values, notes..." style={{ ...inp, marginBottom:'10px' }} />

              {/* Visitor TOS switch. Excluded in the query, counted out loud. */}
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px', marginBottom:'10px', padding:'8px 10px', background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'8px' }}>
                <span style={{ color:'#888', fontSize:'10px' }}>
                  {auditShowTos
                    ? 'Visitor TOS acceptances are shown.'
                    : auditTosHidden === null
                      ? 'Visitor TOS acceptances are hidden (count unavailable).'
                      : `${auditTosHidden} visitor TOS acceptance${auditTosHidden === 1 ? '' : 's'} hidden in this range.`}
                </span>
                <button onClick={() => setAuditShowTos(v => !v)}
                  style={{ padding:'5px 10px', border:'1px solid #2a2f3d', borderRadius:'6px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', background:'transparent', color:'#C9A227', fontFamily:'Arial', flexShrink:0 }}>
                  {auditShowTos ? 'Hide' : 'Show'}
                </button>
              </div>

              {auditLoaded && !auditError && coverage && (
                <p style={{ color:'#555', fontSize:'10px', margin:'0 0 10px' }}>{coverage}</p>
              )}

              {!auditLoaded ? (
                <p style={{ color:'#555', fontSize:'13px', textAlign:'center', margin:'32px 0' }}>Loading...</p>
              ) : auditError ? (
                /* 🔴 Failed-to-load is its own state. A read error rendered
                   as emptiness is how "could not read" becomes "nothing
                   happened". */
                <div style={{ ...card, border:'1px solid #b71c1c', background:'#3a1a1a' }}>
                  <p style={{ color:'#f44336', fontSize:'12px', margin:'0 0 8px', textAlign:'center' }}>Could not load the audit log.</p>
                  <p style={{ color:'#aaa', fontSize:'10px', margin:'0 0 10px', textAlign:'center', fontFamily:'Courier New', wordBreak:'break-all' }}>{auditError}</p>
                  <p style={{ textAlign:'center', margin:'0' }}>
                    <button onClick={() => fetchAuditLogs()} style={{ padding:'6px 14px', border:'1px solid #b71c1c', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', background:'transparent', color:'#f44336', fontFamily:'Arial' }}>Try again</button>
                  </p>
                </div>
              ) : filtered.length === 0 ? (
                <div style={card}><p style={{ color:'#555', fontSize:'13px', margin:'0', textAlign:'center' }}>{auditEmptyMessage({ tab: auditDateFilter, search: auditSearch, exhausted: auditExhausted, fetchedCount: allAuditLogs.length, oldestFetched: auditOldest })}</p></div>
              ) : filtered.map((log, i) => {
                const vals = log.new_values ? Object.entries(log.new_values as Record<string,unknown>).map(([k,v]) => `${k}: ${v}`).join(' · ') : ''
                return (
                  <div key={i} style={card}>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'6px' }}>
                      <span style={{ background:'#1e1800', color:'#C9A227', padding:'2px 8px', borderRadius:'8px', fontSize:'10px', fontWeight:'bold', letterSpacing:'0.04em' }}>{log.action}</span>
                      <span style={{ color:'#888', fontSize:'10px' }}>{formatTimestamp(log.created_at)}</span>
                    </div>
                    <p style={{ color:'#aaa', fontSize:'11px', margin:'0 0 2px' }}>{log.user_email} <span style={{ color:'#cccccc' }}>· {log.table_name}</span></p>
                    {log.record_id && <p style={{ color:'#555', fontSize:'10px', margin:'0 0 2px', fontFamily:'Courier New' }}>id: {log.record_id}</p>}
                    {vals && <p style={{ color:'#888', fontSize:'11px', margin:'0', fontFamily:'Courier New', wordBreak:'break-all' }}>{vals}</p>}
                  </div>
                )
              })}

              {auditLoaded && !auditError && !auditExhausted && allAuditLogs.length > 0 && (
                <button onClick={() => loadOlderAuditLogs()} disabled={auditLoadingMore}
                  style={{ width:'100%', padding:'10px', border:'1px solid #2a2f3d', borderRadius:'8px', cursor: auditLoadingMore ? 'default' : 'pointer', fontSize:'11px', fontWeight:'bold', background:'#161b26', color: auditLoadingMore ? '#555' : '#C9A227', fontFamily:'Arial', marginTop:'4px' }}>
                  {auditLoadingMore ? 'Loading older entries...' : 'Load older entries'}
                </button>
              )}
            </div>
          )
        })()}

        {/* ── PLATFORM SETTINGS ── */}
        {activeTab === 'platform' && (
          <div>
            <p style={{ color:'#555', fontSize:'11px', margin:'0 0 16px', lineHeight:'1.6' }}>
              Global defaults applied to all companies unless overridden per company.
            </p>

            {platformMsg && (
              <div style={{ background: platformMsg.includes('Error') ? '#3a1a1a' : '#1a3a1a', border:`1px solid ${platformMsg.includes('Error') ? '#b71c1c' : '#2e7d32'}`, borderRadius:'8px', padding:'10px 14px', marginBottom:'14px' }}>
                <p style={{ color: platformMsg.includes('Error') ? '#f44336' : '#4caf50', fontSize:'12px', margin:'0' }}>{platformMsg}</p>
              </div>
            )}

            {/* Section A — Default Branding */}
            <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
              <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'12px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 4px' }}>Default Branding</p>
              <p style={{ color:'#555', fontSize:'11px', margin:'0 0 14px' }}>These defaults apply to all new companies unless overridden per company.</p>

              {logoField(platformSettings.default_logo_url || '', url => setPlatformSettings({...platformSettings, default_logo_url: url}), 'platform/logo', 'platform')}

              <div>
                <label style={{ ...lbl, display:'flex', alignItems:'center', gap:'8px' }}>
                  Default Color Theme
                  <span style={{ width:'14px', height:'14px', borderRadius:'50%', background:({'gold':'#C9A227','blue':'#1565C0','green':'#2E7D32','grey':'#546E7A','red':'#B71C1C'} as Record<string,string>)[platformSettings.default_theme || 'gold'] || '#C9A227', display:'inline-block', border:'1px solid rgba(255,255,255,0.2)', flexShrink:0 }} />
                </label>
                <select value={platformSettings.default_theme || 'gold'} onChange={e => setPlatformSettings({...platformSettings, default_theme: e.target.value})} style={inp}>
                  <option value="gold">Gold (Default)</option>
                  <option value="blue">Ocean Blue</option>
                  <option value="green">Forest Green</option>
                  <option value="grey">Steel Grey</option>
                  <option value="red">Crimson</option>
                </select>
              </div>

              <button onClick={savePlatformSettings} style={{ ...bGold, width:'100%', marginTop:'4px' }}>Save Branding Defaults</button>
            </div>

            {/* Section B — Default Support Info */}
            <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
              <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'12px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 4px' }}>Default Support Info</p>
              <p style={{ color:'#555', fontSize:'11px', margin:'0 0 14px' }}>Shown to residents and visitors when contacting support.</p>

              <label style={lbl}>Default Support Phone</label>
              <input value={platformSettings.default_support_phone || ''} onChange={e => setPlatformSettings({...platformSettings, default_support_phone: e.target.value})} placeholder="346-428-7864" style={inp} />

              <label style={lbl}>Default Support Email</label>
              <input value={platformSettings.default_support_email || ''} onChange={e => setPlatformSettings({...platformSettings, default_support_email: e.target.value})} placeholder="support@a1wreckerllc.net" style={inp} />

              <label style={lbl}>Default Support Website</label>
              <input value={platformSettings.default_support_website || ''} onChange={e => setPlatformSettings({...platformSettings, default_support_website: e.target.value})} placeholder="a1wreckerllc.net" style={inp} />

              <button onClick={savePlatformSettings} style={{ ...bGold, width:'100%', marginTop:'4px' }}>Save Support Defaults</button>
            </div>

            {/* Section C — Base Subscription Pricing (Slice 1 Commit 2 Part B)
                3 sections: PM-Only · Enforcement-Only · Legacy (negotiated note).
                Flat columns store dollars; permit_tiers stores rate_cents inside the
                JSONB. The dollars↔cents conversion happens at the tier-editor inputs
                only (loaded as ÷100 / saved as ×100). */}
            <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
              <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'12px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 4px' }}>Base Subscription Pricing</p>
              <p style={{ color:'#555', fontSize:'11px', margin:'0 0 14px' }}>3-tier model: base fee + per-property; PM-Only adds graduated per-permit metering. Changes apply to new signups.</p>

              {/* PM-Only card (base + per_property + graduated permit-tier editor) */}
              <div style={{ background:'#1e2535', borderRadius:'8px', padding:'12px', marginBottom:'12px' }}>
                <p style={{ color:'#4fc3f7', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 12px' }}>PM-Only · self-serve</p>
                <div style={{ display:'grid', gridTemplateColumns:'120px 1fr', gap:'8px', alignItems:'center', marginBottom:'6px' }}>
                  <span style={{ color:'#aaa', fontSize:'11px' }}>Base / mo</span>
                  <div style={{ display:'flex', alignItems:'center', gap:'4px' }}>
                    <span style={{ color:'#555', fontSize:'10px' }}>$</span>
                    <input type="number" step="0.01" min="0"
                      value={platformSettings.price_pm_only_base ?? ''}
                      onChange={e => setPlatformSettings((p: any) => ({...p, price_pm_only_base: e.target.value === '' ? null : parseFloat(e.target.value)}))}
                      style={pInp} />
                  </div>
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'120px 1fr', gap:'8px', alignItems:'center', marginBottom:'12px' }}>
                  <span style={{ color:'#aaa', fontSize:'11px' }}>Per Property / mo</span>
                  <div style={{ display:'flex', alignItems:'center', gap:'4px' }}>
                    <span style={{ color:'#555', fontSize:'10px' }}>$</span>
                    <input type="number" step="0.01" min="0"
                      value={platformSettings.price_pm_only_per_property ?? ''}
                      onChange={e => setPlatformSettings((p: any) => ({...p, price_pm_only_per_property: e.target.value === '' ? null : parseFloat(e.target.value)}))}
                      style={pInp} />
                  </div>
                </div>

                {/* Graduated permit-tier editor */}
                <p style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'10px 0 6px', fontWeight:'bold' }}>Graduated Permit Tiers</p>
                <div style={{ display:'grid', gridTemplateColumns:'100px 1fr 60px', gap:'4px', marginBottom:'4px' }}>
                  <p style={{ color:'#666', fontSize:'9px', textAlign:'left', margin:0, textTransform:'uppercase', letterSpacing:'0.05em' }}>Up to</p>
                  <p style={{ color:'#666', fontSize:'9px', textAlign:'left', margin:0, textTransform:'uppercase', letterSpacing:'0.05em' }}>$ / Permit</p>
                  <div />
                </div>
                {((platformSettings.permit_tiers ?? []) as PermitTier[]).map((band, idx, arr) => {
                  const isLast = idx === arr.length - 1
                  const rateDollars = (band.rate_cents / 100).toFixed(2)
                  return (
                    <div key={idx} style={{ display:'grid', gridTemplateColumns:'100px 1fr 60px', gap:'4px', alignItems:'center', marginBottom:'4px' }}>
                      {isLast ? (
                        <span style={{ color:'#888', fontSize:'13px', fontStyle:'italic', paddingLeft:'4px' }}>∞</span>
                      ) : (
                        <input type="number" min="1" step="1"
                          value={band.up_to ?? ''}
                          onChange={e => {
                            const v = e.target.value === '' ? null : parseInt(e.target.value, 10)
                            setPlatformSettings((p: any) => {
                              const next = [...(p.permit_tiers ?? [])]
                              next[idx] = { ...next[idx], up_to: v }
                              return {...p, permit_tiers: next}
                            })
                          }}
                          style={pInp} />
                      )}
                      <div style={{ display:'flex', alignItems:'center', gap:'4px' }}>
                        <span style={{ color:'#555', fontSize:'10px' }}>$</span>
                        <input type="number" min="0" step="0.01"
                          value={rateDollars}
                          onChange={e => {
                            const dollars = parseFloat(e.target.value)
                            const cents = Number.isFinite(dollars) ? Math.round(dollars * 100) : 0
                            setPlatformSettings((p: any) => {
                              const next = [...(p.permit_tiers ?? [])]
                              next[idx] = { ...next[idx], rate_cents: cents }
                              return {...p, permit_tiers: next}
                            })
                          }}
                          style={pInp} />
                      </div>
                      {!isLast && arr.length > 1 ? (
                        <button type="button"
                          onClick={() => setPlatformSettings((p: any) => ({...p, permit_tiers: (p.permit_tiers ?? []).filter((_: any, i: number) => i !== idx)}))}
                          style={{ background:'#3a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'4px', padding:'4px 6px', cursor:'pointer', fontSize:'10px' }}>
                          Remove
                        </button>
                      ) : <div />}
                    </div>
                  )
                })}
                <button type="button"
                  onClick={() => setPlatformSettings((p: any) => {
                    const cur = (p.permit_tiers ?? []) as PermitTier[]
                    // Insert a new bounded band BEFORE the trailing ∞ band.
                    // If no bands exist yet, seed with [{up_to:50,rate_cents:200}, {up_to:null,rate_cents:100}].
                    if (cur.length === 0) {
                      return {...p, permit_tiers: [{up_to: 50, rate_cents: 200}, {up_to: null, rate_cents: 100}]}
                    }
                    const last = cur[cur.length - 1]
                    if (last.up_to === null) {
                      const prevBounded = cur.slice(0, -1)
                      const lastBoundedUpTo = prevBounded.length > 0 ? (prevBounded[prevBounded.length - 1].up_to ?? 0) : 0
                      const newBand: PermitTier = { up_to: lastBoundedUpTo + 50, rate_cents: last.rate_cents }
                      return {...p, permit_tiers: [...prevBounded, newBand, last]}
                    }
                    // No trailing ∞ band (malformed) — append both
                    return {...p, permit_tiers: [...cur, {up_to: null, rate_cents: 100}]}
                  })}
                  style={{ background:'#1e2535', color:'#4fc3f7', border:'1px solid #4fc3f7', borderRadius:'6px', padding:'6px 12px', cursor:'pointer', fontSize:'11px', marginTop:'8px' }}>
                  + Add Band
                </button>
                <p style={{ color:'#555', fontSize:'9px', margin:'8px 0 0', fontStyle:'italic' }}>Bands fill bottom-up (first band counts permits 1–N; ∞ band catches all permits above the last bounded up_to).</p>
              </div>

              {/* Enforcement-Only card (base + per_property) */}
              <div style={{ background:'#1e2535', borderRadius:'8px', padding:'12px', marginBottom:'12px' }}>
                <p style={{ color:'#b39ddb', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 12px' }}>Enforcement-Only · self-serve</p>
                <div style={{ display:'grid', gridTemplateColumns:'120px 1fr', gap:'8px', alignItems:'center', marginBottom:'6px' }}>
                  <span style={{ color:'#aaa', fontSize:'11px' }}>Base / mo</span>
                  <div style={{ display:'flex', alignItems:'center', gap:'4px' }}>
                    <span style={{ color:'#555', fontSize:'10px' }}>$</span>
                    <input type="number" step="0.01" min="0"
                      value={platformSettings.price_enforcement_only_base ?? ''}
                      onChange={e => setPlatformSettings((p: any) => ({...p, price_enforcement_only_base: e.target.value === '' ? null : parseFloat(e.target.value)}))}
                      style={pInp} />
                  </div>
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'120px 1fr', gap:'8px', alignItems:'center' }}>
                  <span style={{ color:'#aaa', fontSize:'11px' }}>Per Property / mo</span>
                  <div style={{ display:'flex', alignItems:'center', gap:'4px' }}>
                    <span style={{ color:'#555', fontSize:'10px' }}>$</span>
                    <input type="number" step="0.01" min="0"
                      value={platformSettings.price_enforcement_only_per_property ?? ''}
                      onChange={e => setPlatformSettings((p: any) => ({...p, price_enforcement_only_per_property: e.target.value === '' ? null : parseFloat(e.target.value)}))}
                      style={pInp} />
                  </div>
                </div>
                <p style={{ color:'#555', fontSize:'9px', margin:'10px 0 0', fontStyle:'italic' }}>No per-permit metering — Enforcement-Only does not issue PM permits.</p>
              </div>

              {/* Legacy card (negotiated; no inputs) */}
              <div style={{ background:'#1e2535', borderRadius:'8px', padding:'12px' }}>
                <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 8px' }}>Legacy · negotiated</p>
                <p style={{ color:'#888', fontSize:'11px', margin:'0', lineHeight:'1.55' }}>
                  Negotiated per-deal via the pricing calculator → proposal code; no standard price.
                </p>
              </div>
            </div>

            {/* Monthly Bill Calculator — 3-tier model.
                PM-Only: base + per_property × N + graduated permit total (via computePermitTotalCents).
                Enforcement-Only: base + per_property × N.
                Legacy: "Negotiated" placard. */}
            {(() => {
              const fmt = (n: number) => `$${n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`
              const tiers = (platformSettings.permit_tiers ?? []) as PermitTier[]

              let base = 0, perProp = 0, permitTotalCents = 0, isLegacy = false
              if (calcTier === 'pm_only') {
                base = Number(platformSettings.price_pm_only_base ?? 0)
                perProp = Number(platformSettings.price_pm_only_per_property ?? 0)
                permitTotalCents = computePermitTotalCents(calcPermitCount, tiers)
              } else if (calcTier === 'enforcement_only') {
                base = Number(platformSettings.price_enforcement_only_base ?? 0)
                perProp = Number(platformSettings.price_enforcement_only_per_property ?? 0)
              } else {
                isLegacy = true
              }
              const propTotal = perProp * calcProperties
              const permitTotalDollars = permitTotalCents / 100
              const monthly = base + propTotal + permitTotalDollars
              const annual = monthly * 10

              return (
                <div style={{ background:'#161b26', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                  <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'12px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 4px' }}>Monthly Bill Calculator</p>
                  <p style={{ color:'#555', fontSize:'11px', margin:'0 0 14px' }}>Estimate what a client should be charged based on their tier and usage.</p>
                  <div style={{ display:'grid', gridTemplateColumns: calcTier === 'pm_only' ? '1fr 1fr 1fr' : '1fr 1fr', gap:'8px', marginBottom:'12px' }}>
                    <div>
                      <label style={lbl}>Tier</label>
                      <select value={calcTier}
                        onChange={e => setCalcTier(e.target.value as 'pm_only' | 'enforcement_only' | 'legacy')}
                        style={{ ...inp, marginTop:0, marginBottom:0 }}>
                        <option value="pm_only">PM-Only</option>
                        <option value="enforcement_only">Enforcement-Only</option>
                        <option value="legacy">Legacy (negotiated)</option>
                      </select>
                    </div>
                    {!isLegacy && (
                      <div>
                        <label style={lbl}>Properties</label>
                        <input type="number" min="1" value={calcProperties}
                          onChange={e => setCalcProperties(Math.max(1, parseInt(e.target.value) || 1))}
                          style={{ ...inp, marginTop:0, marginBottom:0 }} />
                      </div>
                    )}
                    {calcTier === 'pm_only' && (
                      <div>
                        <label style={lbl}>Permits</label>
                        <input type="number" min="0" value={calcPermitCount}
                          onChange={e => setCalcPermitCount(Math.max(0, parseInt(e.target.value) || 0))}
                          style={{ ...inp, marginTop:0, marginBottom:0 }} />
                      </div>
                    )}
                  </div>
                  {isLegacy ? (
                    <div style={{ background:'#0f1117', borderRadius:'8px', padding:'14px', textAlign:'center' }}>
                      <p style={{ color:'#C9A227', fontSize:'13px', margin:'0 0 4px', fontWeight:'bold' }}>Negotiated per-deal</p>
                      <p style={{ color:'#888', fontSize:'11px', margin:'0' }}>Use the pricing calculator → proposal code path. No standard price applies.</p>
                    </div>
                  ) : (
                    <div style={{ background:'#0f1117', borderRadius:'8px', padding:'12px', fontFamily:'Courier New' }}>
                      <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'4px' }}>
                        <span style={{ color:'#888', fontSize:'12px' }}>Base fee</span>
                        <span style={{ color:'#ccc', fontSize:'12px' }}>{fmt(base)}</span>
                      </div>
                      <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'4px' }}>
                        <span style={{ color:'#888', fontSize:'12px' }}>Properties ({calcProperties})</span>
                        <span style={{ color:'#ccc', fontSize:'12px' }}>{fmt(propTotal)}</span>
                      </div>
                      {calcTier === 'pm_only' && (
                        <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'4px' }}>
                          <span style={{ color:'#888', fontSize:'12px' }}>Permits ({calcPermitCount}, graduated)</span>
                          <span style={{ color:'#ccc', fontSize:'12px' }}>{fmt(permitTotalDollars)}</span>
                        </div>
                      )}
                      <div style={{ borderTop:'1px solid #2a2f3d', margin:'8px 0' }} />
                      <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'4px' }}>
                        <span style={{ color:'#C9A227', fontSize:'13px', fontWeight:'bold' }}>Monthly total</span>
                        <span style={{ color:'#C9A227', fontSize:'13px', fontWeight:'bold' }}>{fmt(monthly)}</span>
                      </div>
                      <div style={{ display:'flex', justifyContent:'space-between' }}>
                        <span style={{ color:'#888', fontSize:'11px' }}>Annual total <span style={{ color:'#555' }}>(2 months free)</span></span>
                        <span style={{ color:'#aaa', fontSize:'11px' }}>{fmt(annual)}</span>
                      </div>
                    </div>
                  )}
                </div>
              )
            })()}

            {/* Save block */}
            <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
              {pricingMsg && (
                <div style={{ background: pricingMsg.includes('Error') ? '#3a1a1a' : '#1a3a1a', border:`1px solid ${pricingMsg.includes('Error') ? '#b71c1c' : '#2e7d32'}`, borderRadius:'8px', padding:'10px 14px', marginBottom:'10px' }}>
                  <p style={{ color: pricingMsg.includes('Error') ? '#f44336' : '#4caf50', fontSize:'12px', margin:'0' }}>{pricingMsg}</p>
                </div>
              )}
              <button onClick={savePricing} style={{ ...bGold, width:'100%' }}>Save All Pricing</button>
            </div>

            {platformSettings.updated_at && (
              <p style={{ color:'#555', fontSize:'10px', textAlign:'center', margin:'8px 0 0' }}>Last updated: {formatTimestamp(platformSettings.updated_at)}</p>
            )}
          </div>
        )}

        {/* ── ANALYTICS ── */}
        {activeTab === 'analytics' && (
          <div>
            {!adminAnalyticsLoaded ? (
              <p style={{ color:'#555', textAlign:'center', padding:'40px' }}>Loading analytics...</p>
            ) : !adminAnalytics ? null : (
              <>
                {/* Metric cards */}
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'14px' }}>
                  {[
                    { label:'Active Companies', val:adminAnalytics.activeCompanies, sub:'on platform', subColor:'#555' },
                    { label:'This Month Violations', val:adminAnalytics.thisMonthViolations, sub:'platform-wide', subColor:'#555' },
                    { label:'Total Properties', val:adminAnalytics.totalProps, sub:'across all companies', subColor:'#555' },
                    { label:'Total Drivers', val:adminAnalytics.totalDrivers, sub:'active on platform', subColor:'#555' },
                  ].map((c, i) => (
                    <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px' }}>
                      <p style={{ color:'#aaa', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 4px' }}>{c.label}</p>
                      <p style={{ color:'white', fontSize:'26px', fontWeight:'bold', margin:'0', fontFamily:'Arial' }}>{c.val}</p>
                      <p style={{ color:c.subColor, fontSize:'11px', margin:'4px 0 0' }}>{c.sub}</p>
                    </div>
                  ))}
                </div>

                {/* Companies by tier donut */}
                {adminAnalytics.tierData.length > 0 && (
                  <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'14px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 12px' }}>Companies by Service Tier</p>
                    <div style={{ display:'flex', alignItems:'center', gap:'16px' }}>
                      <ResponsiveContainer width={160} height={160}>
                        <PieChart>
                          <Pie data={adminAnalytics.tierData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={45} outerRadius={72} paddingAngle={2}>
                            {adminAnalytics.tierData.map((entry: any, i: number) => (
                              <Cell key={i} fill={entry.color} />
                            ))}
                          </Pie>
                          <Tooltip contentStyle={{ background:'#1e2535', border:'1px solid #2a2f3d', borderRadius:'8px', fontSize:'11px' }} itemStyle={{ color:'#aaa' }} />
                        </PieChart>
                      </ResponsiveContainer>
                      <div style={{ flex:1 }}>
                        {adminAnalytics.tierData.map((t: any, i: number) => (
                          <div key={i} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'5px 0', borderBottom:'1px solid #1e2535' }}>
                            <div style={{ display:'flex', alignItems:'center', gap:'8px' }}>
                              <div style={{ width:'10px', height:'10px', borderRadius:'50%', background:t.color, flexShrink:0 }} />
                              <span style={{ color:'#aaa', fontSize:'12px', textTransform:'capitalize' }}>{t.name}</span>
                            </div>
                            <span style={{ color:'white', fontSize:'13px', fontWeight:'bold' }}>{t.value}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Platform violations trend */}
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'14px' }}>
                  <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 12px' }}>Platform Violations Trend (6 Months)</p>
                  <ResponsiveContainer width="100%" height={170}>
                    <LineChart data={adminAnalytics.monthData} margin={{ top:4, right:4, left:-20, bottom:0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                      <XAxis dataKey="month" tick={{ fill:'#888', fontSize:10 }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fill:'#888', fontSize:10 }} axisLine={false} tickLine={false} allowDecimals={false} />
                      <Tooltip contentStyle={{ background:'#1e2535', border:'1px solid #2a2f3d', borderRadius:'8px', fontSize:'11px' }} labelStyle={{ color:'#aaa' }} itemStyle={{ color:'#C9A227' }} />
                      <Line type="monotone" dataKey="count" stroke="#C9A227" strokeWidth={2} dot={{ fill:'#C9A227', strokeWidth:0, r:3 }} activeDot={{ r:5 }} name="Violations" />
                    </LineChart>
                  </ResponsiveContainer>
                </div>

                {/* Top 5 properties leaderboard */}
                {adminAnalytics.topProperties.length > 0 && (
                  <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 12px' }}>Top 5 Most Active Properties</p>
                    {adminAnalytics.topProperties.map((p: any) => {
                      const medalColor = p.rank === 1 ? '#C9A227' : p.rank === 2 ? '#9E9E9E' : p.rank === 3 ? '#795548' : '#2a2f3d'
                      const maxCount = adminAnalytics.topProperties[0]?.count || 1
                      return (
                        <div key={p.rank} style={{ display:'flex', alignItems:'center', gap:'10px', padding:'8px 0', borderBottom:'1px solid #1e2535' }}>
                          <div style={{ width:'24px', height:'24px', borderRadius:'50%', background:medalColor, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                            <span style={{ color: p.rank <= 3 ? '#0f1117' : '#888', fontSize:'11px', fontWeight:'bold' }}>{p.rank}</span>
                          </div>
                          <div style={{ flex:1, minWidth:0 }}>
                            <p style={{ color:'#aaa', fontSize:'12px', margin:'0 0 3px', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{p.name}</p>
                            <div style={{ height:'4px', background:'#1e2535', borderRadius:'2px' }}>
                              <div style={{ height:'4px', background: p.rank === 1 ? '#C9A227' : '#546E7A', borderRadius:'2px', width:`${Math.round((p.count / maxCount) * 100)}%` }} />
                            </div>
                          </div>
                          <span style={{ color:'white', fontSize:'13px', fontWeight:'bold', flexShrink:0 }}>{p.count}</span>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* Permit-Door Piece 3 Item 2 — exempt-plate visibility report.
                    Per Door 3 decision (Permit-Door Audit 2026-06-28): exempt
                    plates stay FREE; this is the soft super-admin guardrail
                    so disproportionate exempt counts get noticed without
                    adding manager friction. Flag = exempt_count > max(10,
                    ceil(0.10 * residents)). Informational only. */}
                {propertyCountsIncomplete && (
                  <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginTop:'14px' }}>
                    <p style={{ color:'#d08770', fontSize:'11px', margin:0, lineHeight:1.5 }}>
                      Exempt-plate visibility is unavailable: the resident counts it compares against could not be read in full.
                      The section is hidden rather than shown with thresholds derived from partial counts, which would flag properties that are fine.
                    </p>
                  </div>
                )}
                {adminAnalytics.exemptReport && adminAnalytics.exemptReport.length > 0 && (
                  <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginTop:'14px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 4px' }}>
                      Exempt-Plate Visibility
                    </p>
                    <p style={{ color:'#666', fontSize:'10px', margin:'0 0 12px' }}>
                      Informational only — review-flag fires when exempt_count &gt; max(10, 10% of residents). No enforcement.
                    </p>
                    {(() => {
                      const flaggedCount = adminAnalytics.exemptReport.filter((r: any) => r.flagged).length
                      const totalExempts = adminAnalytics.exemptReport.reduce((s: number, r: any) => s + r.exemptCount, 0)
                      return (
                        <p style={{ color:'#888', fontSize:'11px', margin:'0 0 10px' }}>
                          <strong style={{ color: flaggedCount > 0 ? '#C9A227' : '#4caf50' }}>{flaggedCount}</strong> flagged of {adminAnalytics.exemptReport.length} properties · {totalExempts} total exempt plates
                        </p>
                      )
                    })()}
                    <div style={{ display:'grid', gridTemplateColumns:'2fr 1fr 1fr 1fr 0.6fr', gap:'8px', padding:'6px 8px', background:'#0f1117', borderRadius:'6px', marginBottom:'4px' }}>
                      <span style={{ color:'#666', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em' }}>Property</span>
                      <span style={{ color:'#666', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right' }}>Exempts</span>
                      <span style={{ color:'#666', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right' }}>Residents</span>
                      <span style={{ color:'#666', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right' }}>Threshold</span>
                      <span style={{ color:'#666', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'center' }}>Flag</span>
                    </div>
                    {adminAnalytics.exemptReport.map((r: any, i: number) => (
                      <div key={i} style={{
                        display:'grid', gridTemplateColumns:'2fr 1fr 1fr 1fr 0.6fr', gap:'8px',
                        padding:'8px', borderBottom:'1px solid #1e2535',
                        background: r.flagged ? '#3a2a08' : 'transparent',
                        borderRadius: r.flagged ? '4px' : 0,
                      }}>
                        <div style={{ minWidth:0 }}>
                          <p style={{ color:'#aaa', fontSize:'12px', margin:0, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{r.propertyName}</p>
                          {r.companyName && <p style={{ color:'#555', fontSize:'10px', margin:'2px 0 0', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{r.companyName}</p>}
                        </div>
                        <span style={{ color: r.flagged ? '#fbbf24' : 'white', fontSize:'13px', fontWeight: r.flagged ? 'bold' : 'normal', textAlign:'right', fontFamily:'Arial' }}>{r.exemptCount}</span>
                        <span style={{ color:'#888', fontSize:'13px', textAlign:'right', fontFamily:'Arial' }}>{r.residentCount}</span>
                        <span style={{ color:'#666', fontSize:'12px', textAlign:'right', fontFamily:'Arial' }}>{r.threshold}</span>
                        <span style={{ textAlign:'center' }}>
                          {r.flagged
                            ? <span title="exempt_count exceeds threshold — review for abuse" style={{ background:'#3a2a08', color:'#fbbf24', padding:'2px 6px', borderRadius:'8px', fontSize:'10px', fontWeight:'bold', border:'1px solid #C9A227' }}>REVIEW</span>
                            : <span style={{ color:'#444', fontSize:'12px' }}>—</span>}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

      </div>
      {/* 🔴 key on the property id AND the direction: the dialog loads
          its plan in a mount effect, so reusing one instance across two
          different targets would show the first one's plan for the
          second one's property — the PhysicalPassSwitches defect, in a
          dialog where it would be acted on. */}
      {cascade && (
        <PropertyCascadeDialog
          key={`${cascade.property.id}:${cascade.active}`}
          property={cascade.property}
          active={cascade.active}
          onClose={async ({ changed, ok }) => {
            const target = cascade
            setCascade(null)
            if (changed) {
              // Post-condition, reactivation only — see cascadePermitSync.
              if (target.active && ok) await cascadePermitSync(target.company, target.property.name)
              await fetchProperties()
            }
          }}
        />
      )}

      {credentials && (
        <CredentialsModal email={credentials.email} password={credentials.password} onClose={() => setCredentials(null)} />
      )}
    </main>
  )
}
