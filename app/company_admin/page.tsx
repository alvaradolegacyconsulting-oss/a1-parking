'use client'
import React, { useState, useEffect, useRef } from 'react'
import { supabase } from '../supabase'
import { getThemeColor } from '../lib/theme'
import {
  auditCoverageLine, auditEmptyMessage, auditFloorFor, fetchAuditPage, matchesAuditSearch,
} from '../lib/audit-log-view'
import { QRCodeCanvas } from 'qrcode.react'
import { assignPropertyToDrivers } from '../lib/driver-property-assign'
import CaPlateActivityTab from '../components/CaPlateActivityTab'
import SupportContact from '../components/SupportContact'
import { QRLinkAffordance } from '../components/QRLinkAffordance'
import { pageAll } from '../lib/paged-read'
import { printQRSign, buildQRCardHtml } from '../lib/qr-print'
import { showClaimFlyer, claimFlyerUrl } from '../lib/claim-flyer'
import { promptDeactivatePropertyConfirm } from '../lib/deactivate-property-guard'
import { PLATE_STATUS_META, type PlateStatus } from '../lib/plate-status'
import { pickVerdict, inactiveVehicleHistoryType } from '../lib/plate-verdict'
// AP-MANAGE-CLIENT (2026-07-23): standing authorization per-property manager.
// CA has no Visitor Pass Quota Exemptions section here (that's manager-
// only) — this component's header + empty-state copy carry the whole
// boundary distinguishing standing authorization from tow protection.
import AuthorizedPlatesManager from '../components/AuthorizedPlatesManager'
import { escapeIlikeValue, nameMetacharError } from '../lib/supabase-query-escape'
import { guardEmail } from '../lib/email-guard'
import { scrollAndFocusEditPanel } from '../lib/scroll-focus-edit'
import { useResolvedLogo, getCachedLogoUrl, getPlatformLogoUrl } from '../lib/logo'
import { getCompanyContext, getLimit, isUnderLimit, getUpgradePrompt, hasFeature, getCachedCompanyId, getEffectivePropertyLimit, limitIsUnlimited } from '../lib/tier'
import { formatTimestamp, formatDate, formatDateLong, formatTime, formatDateTimeShort, observedRecordedFull } from '../lib/format-time'
import ObservedTimeCorrectionDialog from '../components/ObservedTimeCorrectionDialog'
import ViolationPhotoGrid from '../components/ViolationPhotoGrid'
import PhotoHideDialog from '../components/PhotoHideDialog'
import AddViolationPhotoButton from '../components/AddViolationPhotoButton'
import { TowReferenceDialog, TowReferenceBlock } from '../components/TowReferenceDialog'
import { canSetTowReference, hasTowReference } from '../lib/tow-reference'
import { VIOLATION_PHOTO_SELECT, VIOLATION_VIDEO_SELECT, type PhotoRow, isPhotoVisible, isPhotoHidden, addedLaterLabel, hiddenLabel, photoErrorCopy } from '../lib/violation-photos'
import { readCompanyGateRow, unverifiedHref } from '../lib/account-state-read'
import { propertyCapMessage } from '../lib/property-cap-message'

// 2026-08-08 — three-state severity palette for the explicit-severity
// banners (driverActionResult / userActionResult). Amber ('partial') is
// the ROUTINE case until swift-handler is fixed — every deactivation
// lands there today because the load-bearing control is the column
// write, and the ban leg fails. Prefix is empty for amber to keep the
// copy plain (no ⚠, no warning tone) — a follow-up is not required
// since the access revocation already succeeded via the column.
const ACTION_PALETTE: Record<
  'ok' | 'partial' | 'error',
  { bg: string; border: string; color: string; prefix: string }
> = {
  ok:      { bg: '#0d1f0d', border: '#2e7d32', color: '#4caf50', prefix: '✓ ' },
  partial: { bg: '#3a2e0a', border: '#a16207', color: '#fbbf24', prefix: ''    },
  error:   { bg: '#3a1a1a', border: '#b71c1c', color: '#f44336', prefix: '⚠ ' },
}

// B147 3b.1 — client-side wrapper for the server-only syncOnAdd helper.
// Calls /api/billing/sync-on-add which enforces auth + ownership server-
// side. Returns the same shape syncOnAdd does, so the 4 CA-portal call
// sites don't change their caller pattern (skip-no-companyid +
// [B147-sync-failed]). Non-throwing — network errors degrade to
// { ok: false; reason } so the DB-write-stays-committed semantics hold.
async function callSyncOnAdd(
  companyId: number,
  // Slice 1 Commit 4b — 'permit' added (used from manager/page.tsx after
  // approve_vehicle RPC returns action='approved'; not currently called
  // from company_admin which has no vehicle-approval surface).
  kind: 'property' | 'driver' | 'permit',
): Promise<{ ok: true; action: string } | { ok: false; reason: string }> {
  try {
    const res = await fetch('/api/billing/sync-on-add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ company_id: companyId, kind }),
    })
    const json = await res.json().catch(() => ({}))
    if (res.ok && json.ok) {
      return { ok: true, action: String(json.action ?? 'unknown') }
    }
    return { ok: false, reason: String(json.reason ?? json.error ?? `HTTP ${res.status}`) }
  } catch (e) {
    return { ok: false, reason: (e as Error).message }
  }
}
import { TIER_CONFIG, type TierType } from '../lib/tier-config'
import { OFFERINGS } from '../lib/tier-display'
import { tokenFor, PLANS } from '../lib/signup-tier-param'
import PlateProhibitionPanel from '../components/PlateProhibitionPanel'
import PhysicalPassSwitches from '../components/PhysicalPassSwitches'
import PlateStateSelect from '../components/PlateStateSelect'
import { useQuote } from '../lib/use-quote'
import { formatUsd, describeQuote } from '../lib/pricing-quote'

// CA CRM redesign (Slice 1+) — mirrors PM_CRM_ENABLED precedent from the
// resident CRM arc. Flipped true once Slices 1-5 land + UAT clears. Old
// tabs stay behind `!CA_CRM_REDESIGN` so we can rollback without a revert.
const CA_CRM_REDESIGN = true
// B65.2: account_state gate (spec §3.4) — defense in depth with login dispatch.
// B66.5 commit 4.3: extended for past_due banner + suspended redirect era shift.
import { gateAccountState, AccountState } from '../lib/account-state'
import PastDueBanner, { type PastDueBannerProps } from '../components/PastDueBanner'
import { FEATURE_FLAGS } from '../lib/feature-flags'
import { normalizePlate } from '../lib/plate'
import { TOW_REASONS, RESTRICTED_ON_OVERRIDE, displayTowReason, OTHER_NOTE_MIN_LENGTH, type TowReasonCode } from '../lib/tow-reasons'
import { correctionNotesLabel, TIME_CORRECTED_LABEL, DETAILS_CORRECTED_LABEL } from '../lib/violation-corrections'
// B214 — guest_authorizations shared helpers (anti-drift; same source of
// truth as manager portal). CA form's property dropdown sources from CA's
// own company's active properties only (Jose lock 2026-06-20).
import {
  type GuestAuth,
  GUEST_AUTH_MAX_DAYS,
  todayIso,
  addDays,
  daysUntilExpiry,
  isExpiringSoon,
  findOverlappingActiveAuth,
  fetchActiveGuestAuths,
} from '../lib/guest-auth'
// Spaces v1 commit 4 — same dashboard-primary architecture as manager portal.
// CA variant: property selector at top; per-property single-view (NOT a
// cross-property aggregate per Jose 2026-06-21 #1 lock). All mutations route
// through the 6 DEFINER RPCs.
import {
  type Space,
  type SpaceType,
  type ListFilters,
  type ResidentOption,
  SPACE_TYPES,
  TYPE_LABELS,
  PAGE_SIZE_MOBILE,
  PAGE_SIZE_DESKTOP,
  fetchOccupancyDashboard,
  fetchSpacesList,
  fetchActiveResidentsAtProperty,
  residentDisplay,     // legacy single-email helper; kept for any remaining legacy reader
  residentDisplayList, // v1.1 multi-resident list-version (CA reader sites migrate to this)
} from '../lib/spaces'
import SearchableResidentPicker, { type SearchableResidentPickerResult } from '../components/SearchableResidentPicker'
import SpaceDetailModal from '../components/SpaceDetailModal'
import SpacePaymentsReport from '../components/SpacePaymentsReport'
import HouseRulesRenderer from '../components/HouseRulesRenderer'
import { uploadVideoResumable } from '../lib/video-upload'
import { TOWED_CAR_LOOKUP_URL } from '../lib/towed-car-lookup'
import { generateTempPassword } from '../lib/temp-password'
import CredentialsModal from '../components/CredentialsModal'
import ViolationReviewScreen, { ReviewViolation } from '../components/ViolationReviewScreen'
// B71: decline-and-proceed interstitial — symmetric to driver portal.
import DeclineReasonModal, { DeclineReason, DECLINE_REASON_LABELS, type AuthorizedAsValue } from '../components/DeclineReasonModal'
import PostConfirmationEditModal from '../components/PostConfirmationEditModal'
import { TierUpgradeModal, type TierUpgradeContext, nextWithinTrackTier } from '../components/TierUpgradeModal'
import { BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from 'recharts'

const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://shieldmylot.com'

// B219 Layer 2a — violation status display + filter configuration.
// Single source for the 4 in-scope status values (matches the CHECK
// constraint from migration 20260624_b219_violation_status_lifecycle.sql).
// 'void' is NOT a status value (Gate 6 orthogonality — voided_at IS NOT
// NULL is the source of truth for voidness, queried separately).
const STATUS_OPTIONS = [
  { value: 'new',        label: 'New',        color: '#888',    bg: '#1e2535' },
  { value: 'tow_ticket', label: 'Tow Ticket', color: '#C9A227', bg: '#1a1f00' },
  { value: 'resolved',   label: 'Resolved',   color: '#4caf50', bg: '#0a3a1e' },
  { value: 'disputed',   label: 'Disputed',   color: '#ff9800', bg: '#3a2a00' },
] as const
type StatusValue = typeof STATUS_OPTIONS[number]['value']

function getStatusConfig(status: string | null | undefined) {
  return STATUS_OPTIONS.find(o => o.value === (status || 'new')) ?? STATUS_OPTIONS[0]
}

// Filter strip values — voided rows visible only in 'all' per the locked
// "voided = orthogonal terminal state" decision (Gate 4 confirmed
// 2026-06-24). Default is 'open' (A1's original "see what's pending" ask).
const STATUS_FILTER_OPTIONS = [
  { k: 'open',     l: 'Open'     },
  { k: 'resolved', l: 'Resolved' },
  { k: 'disputed', l: 'Disputed' },
  { k: 'all',      l: 'All'      },
] as const
type StatusFilterValue = typeof STATUS_FILTER_OPTIONS[number]['k']

export default function CompanyAdminPortal() {
  const [user, setUser] = useState<any>(null)
  const [role, setRole] = useState<any>(null)
  const [credentials, setCredentials] = useState<{ email: string; password: string } | null>(null)
  const [loading, setLoading] = useState(true)
  // B66.5 commit 4.3: past_due banner state (REPLACES the prior B65.2-era
  // accountSuspended boolean). Era shift: suspended is now a hard redirect
  // (cron makes it reachable; banner-only is no longer correct posture);
  // past_due is now the "warn but allow" lifecycle stage that the banner
  // renders for. See [[project-b66-5-commit-4-2-closure]] sibling
  // [[project-b66-5-commit-4-3-closure]] for the timeline.
  const [pastDueBanner, setPastDueBanner] = useState<PastDueBannerProps | null>(null)
  // B66.5.1: track current company's account_state for Q4 defense-in-depth
  // disable of B144 Resend button on Drivers tab. undefined for admin role
  // (no company association) → button stays enabled. suspended/cancelled
  // → button hidden (these states already redirect via gateAccountState;
  // this is belt-and-suspenders against race/stale-state edge cases).
  const [companyAccountState, setCompanyAccountState] = useState<string | null>(null)
  // Phase A — whether this tenant may submit a resident onboarding
  // file. Render only: the storage policy, may_bulk_upload_at() and
  // both routes each check it themselves. Defaults to false, so a read
  // that never lands hides the link rather than offering a dead end.
  const [bulkOnboardingEnabled, setBulkOnboardingEnabled] = useState(false)
  // B144 (B66.5 commit 4.3): invite status map (email → 'activated'|'invited'|'unknown')
  // populated after fetchCompanyUsers via POST /api/admin/invite-status.
  const [inviteStatuses, setInviteStatuses] = useState<Record<string, 'activated' | 'invited' | 'unknown'>>({})
  // B165 — forced-upgrade modal state. Populated at cap-hit moments.
  // pendingRetry holds the action the customer was trying to take when
  // they hit the cap; runs after the modal reports success so the
  // original add resumes.
  const [tierUpgradeCtx, setTierUpgradeCtx] = useState<TierUpgradeContext | null>(null)
  const [pendingTierUpgradeRetry, setPendingTierUpgradeRetry] = useState<(() => void) | null>(null)
  // B144: per-email 60s resend disable (timestamp when disable expires).
  const [resendDisabledUntil, setResendDisabledUntil] = useState<Record<string, number>>({})
  const [resendingEmail, setResendingEmail] = useState<string | null>(null)
  const resolvedLogo = useResolvedLogo(typeof window !== 'undefined' ? localStorage.getItem('company_logo') : null)

  const [properties, setProperties] = useState<any[]>([])
  const [selectedProperty, setSelectedProperty] = useState<any>(null)
  // total_vehicles is nullable: null means the count could not be read
  // in full, which the tile renders as "—" rather than a smaller figure.
  const [stats, setStats] = useState<{
    total_vehicles: number | null; violations_today: number; violations_week: number; active_passes: number
  }>({ total_vehicles: 0, violations_today: 0, violations_week: 0, active_passes: 0 })
  // CA CRM Round 2 punch-list B4 — default landing = Insights when redesign on
  // (v4 IA: subscriber sees ops metrics first, not the empty stat grid).
  const [activeTab, setActiveTab] = useState(CA_CRM_REDESIGN ? 'insights' : 'overview')

  // B66.4 — Billing tab state. billingData populated on tab activate
  // (loadBillingData); portalLoading guards the "Manage Billing" button.
  const [billingData, setBillingData] = useState<{
    stripe_customer_id: string | null
    stripe_subscription_id: string | null
    subscription_status: string | null
    current_period_end: string | null
    cancel_at_period_end: boolean | null
    address: string | null
    billing_city: string | null
    billing_state: string | null
    billing_postal_code: string | null
    billing_country: string | null
  } | null>(null)
  const [billingLoading, setBillingLoading] = useState(false)
  const [portalLoading, setPortalLoading] = useState(false)
  // ── 2026-10-09 — does this company have a NEGOTIATED deal? ────────
  //
  // 🔴 NOT derivable from the tier. A1 and a self-serve Operator Pro
  // both carry tier='legacy'; A1's rate is $325 flat with $0 per
  // property, the self-serve rate is $299 + $20. Keying "Tailored rate"
  // on the tier told every Pro subscriber their published price was
  // negotiated.
  //
  // proposal_codes_summary is the right source and already exists: a
  // view filtered to status='redeemed' AND the caller's own company,
  // with the pricing columns deliberately excluded. One row = a deal.
  //
  // null = not yet loaded or the read failed. The render treats only
  // an explicit true as "negotiated", so a failed read shows the
  // self-serve wording rather than claiming a deal that may not exist —
  // and an RLS denial returns { data: [], error: null }, which is a
  // filter, not a failure, so `[]` legitimately means "no deal".
  const [negotiatedDeal, setNegotiatedDeal] = useState<boolean | null>(null)
  // 2026-10-10 — the billing cycle, persisted on companies by
  // handleSubscriptionUpdated. NULL means unknown (no subscription, or a
  // base price absent from the catalog) and the card then shows no
  // price rather than assuming monthly.
  const [billingInterval, setBillingInterval] = useState<'monthly' | 'annual' | null>(null)
  const [portalError, setPortalError] = useState<string>('')

  const [plate, setPlate] = useState('')
  const [result, setResult] = useState<any>(null)
  const [searching, setSearching] = useState(false)

  // Camera scan
  const [showCamera, setShowCamera] = useState(false)
  const [scanStatus, setScanStatus] = useState('Point camera at license plate')
  const [scanning, setScanning] = useState(false)
  const [scanMsg, setScanMsg] = useState('')
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [showViolation, setShowViolation] = useState(false)
  const [violation, setViolation] = useState({ type: '', location: '', notes: '', property: '', vehicle_color: '', vehicle_make: '', vehicle_model: '', vehicle_year: '' })
  // Observed-time correction (Jose 2026-12-20). CA-only; the RPC is the
  // permission boundary, this just opens the dialog.
  const [correctingObserved, setCorrectingObserved] = useState<
    { id: number; recorded_at: string; observed_at: string | null } | null
  >(null)
  // Hide / unhide a photo (Jose 2026-12-20). CA-only; the RPCs are the
  // permission boundary.
  const [hidingPhoto, setHidingPhoto] = useState<{ row: PhotoRow; violationId: number } | null>(null)

  // Tow reference (A1, Nov 30). The id only — the dialog resolves the
  // row from the current list, so a refetch after a save is reflected.
  const [towRefFor, setTowRefFor] = useState<number | null>(null)

  // B71: decline-and-proceed state. Mirrors driver/page.tsx semantics.
  // B214: 'guest' added for guest_authorized plate scans (manager-vetted
  // multi-week authorizations). Same B71 override path as resident/visitor.
  // 2026-08-03: DeclineReasonModal widened to authorizedAsList (composite arc).
  // CA portal keeps the single-value shape and wraps at call sites; the CA
  // path doesn't participate in composite-display anyProtective aggregation.
  const [declineModal, setDeclineModal] = useState<{ authorizedAsList: AuthorizedAsValue[] } | null>(null)
  const [pendingDecline, setPendingDecline] = useState<{ reason: DeclineReason; note: string | null } | null>(null)
  const [photos, setPhotos] = useState<File[]>([])
  const [violationVideo, setViolationVideo] = useState<File|null>(null)
  const [videoDuration, setVideoDuration] = useState<number|null>(null)
  const [uploadingVideo, setUploadingVideo] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  // B18 two-step submission state — mirrors the driver page.
  const [violationStage, setViolationStage] = useState<'form' | 'review'>('form')
  const [reviewViolation, setReviewViolation] = useState<ReviewViolation | null>(null)
  const [reviewBusy, setReviewBusy] = useState(false)
  const [unconfirmedDrafts, setUnconfirmedDrafts] = useState<ReviewViolation[]>([])
  // C2: post-confirmation media edit modal
  const [editMediaViolationId, setEditMediaViolationId] = useState<number | null>(null)
  // Whether the modal should open with the correction form already open.
  const [correctOnOpen, setCorrectOnOpen] = useState(false)
  // Phase 2a: Plan tab state — current calendar-month visitor-pass counts
  // per property. Populated by loadPlanData() when the Plan tab activates.
  /** null = the month's passes could not be read in full. {} = none yet. */
  const [visitorPassesThisMonth, setVisitorPassesThisMonth] = useState<Record<string, number> | null>({})
  /** The live visitor-pass list could not be confirmed complete. */
  const [passesIncomplete, setPassesIncomplete] = useState(false)
  const [planLoading, setPlanLoading] = useState(false)
  // CA CRM Slice 1: approved-permit count for the Plan strip permit tile
  // (PM-track only). Loaded in loadPlanData; same predicate as
  // countActiveRecords(). Enforcement-track tier renders "—" for this tile.
  const [approvedPermitCount, setApprovedPermitCount] = useState<number>(0)

  const [storageFacilities, setStorageFacilities] = useState<any[]>([])
  const [ticketTarget, setTicketTarget] = useState<any>(null)
  const [selectedStorage, setSelectedStorage] = useState('')
  const [towFee, setTowFee] = useState('')
  const [mileage, setMileage] = useState('')
  const [vin, setVin] = useState('')
  const [expandedTicketId, setExpandedTicketId] = useState<string | null>(null)

  const [violations, setViolations] = useState<any[]>([])
  // B210 (2026-06-24): violationDisputes state removed (CA dispute-pill display retired)
  const [violationFilter, setViolationFilter] = useState('today')
  // B219 Layer 2a — status filter (open/resolved/disputed/all).
  // Default 'open' matches A1's original "see what's pending" ask.
  // Voided rows are EXCLUDED from open/resolved/disputed; visible only in 'all'.
  const [violationStatusFilter, setViolationStatusFilter] = useState<StatusFilterValue>('open')
  const [violationSearch, setViolationSearch] = useState('')
  const [passes, setPasses] = useState<any[]>([])

  // Manage tab
  const [manageSection, setManageSection] = useState<'properties' | 'users' | 'drivers' | 'storage' | 'auditlog'>('properties')
  // B120 Part 2 — CA-side TDLR capture state. Loaded on demand when
  // the Company sub-tab is opened; saved via update_my_company_tdlr RPC.
  const [companyTdlrInput, setCompanyTdlrInput] = useState<string>('')
  const [companyTdlrLoaded, setCompanyTdlrLoaded] = useState<boolean>(false)
  const [companyTdlrSaving, setCompanyTdlrSaving] = useState<boolean>(false)
  const [companyTdlrMsg, setCompanyTdlrMsg] = useState<string>('')
  const [manageLoaded, setManageLoaded] = useState(false)

  const [editingProperty, setEditingProperty] = useState<any>(null)
  // Rename-lock (2026-07-16, count-based) — number of user assignments
  // (user_roles + drivers + residents) referencing the CURRENTLY-EDITING
  // property. NULL = still fetching or no property selected. 0 = rename
  // allowed (fresh-typo case); >0 = rename locked to admin only. DB
  // trigger trg_properties_name_block_rename is the ground truth; this
  // client count powers the discovery-affordance chip on the name field.
  const [editingPropertyRefCount, setEditingPropertyRefCount] = useState<number | null>(null)
  // CA CRM Slice 2: two-panel Properties CRM selected-row state (behind CA_CRM_REDESIGN).
  const [selectedPropertyId, setSelectedPropertyId] = useState<number | null>(null)
  const [crmPropertySearch, setCrmPropertySearch] = useState('')
  // CA CRM Slice 3: People section — manager/leasing_agent inline name-edit
  // state (Option A+). Narrow allowlist enforced at saveUserName; the driver
  // Edit affordance routes through the existing setEditingDriver / updateDriver
  // (unchanged). Field allowlists locked at handler top per architect spec.
  const [editingUserEmail, setEditingUserEmail] = useState<string | null>(null)
  const [editingUserName, setEditingUserName] = useState<string>('')
  // 2026-07-14 — mgr/LA inline edit widened to include property. Seeds
  // from the row on Edit click; committed through saveUserName's
  // widened patch.
  const [editingUserProperty, setEditingUserProperty] = useState<string[]>([])
  // CA CRM — active-only carry-over (pre-flag-flip parity with legacy pills).
  // Per-section state — matches today's per-tab behavior so toggling
  // "show inactive" in Properties does NOT also flip People. Default = true
  // (active-only) mirrors the legacy pill's initial state.
  const [crmPropertiesShowActive, setCrmPropertiesShowActive] = useState<boolean>(true)
  const [crmPeopleShowActive, setCrmPeopleShowActive] = useState<boolean>(true)
  // CA CRM Slice 4 (Activity) — two new filter dimensions layered on top of
  // the existing time × status × search filter chain. Empty string = "All"
  // → predicate is a no-op, so the legacy tab (CA_CRM_REDESIGN=false) is
  // unaffected. Applied inside filteredViolations() so both branches share
  // the same predicate logic — one source of truth.
  const [crmActivityPropertyFilter, setCrmActivityPropertyFilter] = useState<string>('')
  const [crmActivityDriverFilter, setCrmActivityDriverFilter] = useState<string>('')
  // CA CRM Slice 5 — company-level logo change in the account header + Partners
  // active-only toggle. Company logo is a new capability (per-property logo
  // existed; company-level did not). Narrow allowlist enforced at handler top.
  const [companyLogoUrl, setCompanyLogoUrl] = useState<string>('')
  const [crmPartnersShowActive, setCrmPartnersShowActive] = useState<boolean>(true)
  const [showAddProperty, setShowAddProperty] = useState(false)
  // B51a: new properties can optionally land with expiration date + notes at
  // create time. PDF upload deferred to the Edit form because Storage paths
  // depend on the property_id, which doesn't exist until after INSERT.
  const [newProperty, setNewProperty] = useState({ name: '', address: '', city: '', state: '', zip: '', visitor_capacity: '', visitor_pass_limit: '', pm_name: '', pm_phone: '', pm_email: '', authorization_expiration_date: '', authorization_notes: '' })
  // ── Driver assignment step (2026-09-16) ──────────────────────────
  // Shown AFTER the property row is created and BEFORE the success
  // state, so the CA assigns while they are still in the flow rather
  // than finding Edit Driver later. A1 added a property, nobody updated
  // any assigned_properties array, and the driver could not see it —
  // that is the whole reason this step exists.
  const [assignStep, setAssignStep] = useState<{ property: string } | null>(null)
  const [assignChecked, setAssignChecked] = useState<Set<string>>(new Set())
  const [assignBusy, setAssignBusy] = useState(false)
  const [assignMsg, setAssignMsg] = useState<string>('')
  // Distinct from "no drivers" — see renderAssignDriversPanel.
  const [assignDriversError, setAssignDriversError] = useState<string>('')
  const [propMsg, setPropMsg] = useState('')
  // Explicit severity for the property banner. See msgBox.
  const [propMsgKind, setPropMsgKind] = useState<'success' | 'error'>('error')
  // 🔴 What visitor_pass_limit held when the edit form OPENED. See the
  // stale-write guard in updateProperty().
  const [editingPassLimitOriginal, setEditingPassLimitOriginal] = useState<string>('')
  const [logoUploadMsg, setLogoUploadMsg] = useState<Record<string,string>>({})

  // 🔴 2026-09-04 (Mateo Sep 4 §1 fix a) — dismiss the property-msg
  // banner on navigation. Prior: the banner (e.g. "Property limit
  // reached", the P0001 friendly copy from §1(b), or a name-collision
  // error) survived tab switches + property-list selections and read
  // like a persistent broken-state indicator. Now it clears whenever
  // the user meaningfully moves within the portal, matching what a
  // customer would expect. Success copy ("Property added!") also
  // clears — acceptable trade; the toast-style success is transient
  // by design and the properties list re-render is the durable proof.
  useEffect(() => {
    setPropMsg('')
  }, [activeTab, selectedPropertyId])

  const [companyUsers, setCompanyUsers] = useState<any[]>([])
  /**
   * The company user list could not be confirmed complete.
   *
   * 🔴 NOT COSMETIC. companyUsers feeds the Users section's manager and
   * leasing-agent lists (:7560) and the per-property "assigned managers"
   * derivation (:6688). Measured 2026-12-08: the read returned 1,000 of
   * A1's 1,308 rows, and because it is `.order('email')` the cut is
   * ALPHABETICAL — so 2 of 21 managers were simply absent. A manager who
   * does not render cannot be edited, deactivated, or have their approve
   * permission changed, and a property whose only manager sits in the
   * missing tail reads as unstaffed. An empty list is not allowed to
   * stand in for a short one.
   */
  const [companyUsersIncomplete, setCompanyUsersIncomplete] = useState(false)
  const [resetPwTarget, setResetPwTarget] = useState<string | null>(null)
  const [resetPwForm, setResetPwForm] = useState({ newPw: '', confirmPw: '' })
  const [resetPwMsg, setResetPwMsg] = useState('')
  const [showAddUser, setShowAddUser] = useState(false)
  // D2: name field added. Single-column "Full Name" capture matches the
  // existing drivers.name / residents.name pattern (no first/last split).
  // D1 Commit 2: password field removed — non-resident roles invite via
  // email (no temp password to capture), residents auto-generate via
  // generateTempPassword() inside createUser's resident branch.
  const [newUser, setNewUser] = useState<{ name: string; email: string; role: string; properties: string[] }>({
    name: '', email: '', role: 'manager', properties: []
  })
  // 🟢 2026-08-28 A1-cluster Item 4 — confirm-email UX. A1 typo
  // (amanda_a1wrecker+properties@gmai.com, July 29) permanently burned
  // an auth.users row; prevention is a fraction of the cost of repair
  // (repair is blocked on bounce visibility, Entry 2). Mirrors the
  // existing confirmPassword pattern in /reset-password.
  const [newUserConfirmEmail, setNewUserConfirmEmail] = useState('')
  const [userMsg, setUserMsg] = useState('')
  // 2026-08-08 §6 Option B — explicit-severity companion to userMsg.
  // Bypasses msgBox at :3775 whose sniffer concealed swift-handler's
  // "User not found" as GREEN for the life of the product (three
  // roles: mgr, LA, and — via createUser rollback — resident). Same
  // pattern as driverActionResult from 1d08135. See
  // docs/backlog/ca-msgbox-severity-derived-from-text.md (RED 08-08).
  //
  // 2026-08-08 REORDER — severity widened to include 'partial'. The
  // load-bearing control is user_roles.is_active (portal-mount gate
  // via get_my_effective_active), NOT the swift-handler auth ban
  // (defense-in-depth for the auth-to-mount window; login checks
  // neither column). Column-first ordering means the column write
  // succeeding + the ban failing is NORMAL not exceptional — every
  // deactivation until swift-handler is fixed lands here. Amber copy
  // is plain and routine: "access revoked, login block not applied."
  const [userActionResult, setUserActionResult] =
    useState<{ text: string; severity: 'ok' | 'partial' | 'error' } | null>(null)
  const [togglingUser, setTogglingUser] = useState<string | null>(null)
  // Permit-Door Piece 1 §4 — manager-creation REQUIRED yes/no for
  // can_approve_vehicles authority. null = unchosen (must be picked
  // before submit when role='manager'); deliberately no default.
  // Universal — shows for every CA regardless of company tier.
  // (Approval-time billing prompt + YES-confirm-copy ARE tier-gated;
  // see submit handler below.)
  const [newManagerCanApprove, setNewManagerCanApprove] = useState<boolean | null>(null)

  const [companyDrivers, setCompanyDrivers] = useState<any[]>([])
  // B217 — double-click guard on createUser. Highest-blast-radius dup
  // on this page: a second click would attempt to admin-create another
  // auth user (rejected by swift-handler as duplicate), then attempt
  // duplicate insert_user_role + drivers/residents inserts. Wraps the
  // whole orchestrated cascade.
  const [createUserSubmitting, setCreateUserSubmitting] = useState(false)
  const [showAddDriver, setShowAddDriver] = useState(false)
  const [editingDriver, setEditingDriver] = useState<any>(null)
  const [newDriver, setNewDriver] = useState({ name: '', email: '', phone: '', operator_license: '', assigned_properties: [] as string[] })
  // 🟢 2026-08-28 A1-cluster Item 4 — confirm-email UX for dedicated
  // Add-Driver form. See newUserConfirmEmail comment above for rationale.
  const [newDriverConfirmEmail, setNewDriverConfirmEmail] = useState('')
  const [driverMsg, setDriverMsg] = useState('')
  // 2026-08-08 §1 — dedicated result surface for toggleDriverActive.
  // Rendered with explicit severity (not through msgBox's text-sniff
  // heuristic at :3635 which returns green for "Failed..." with capital
  // F — see docs/backlog/ca-msgbox-severity-derived-from-text.md).
  // A swift-handler rejection rendering green would be the exact
  // false-promise this commit exists to remove.
  const [driverActionResult, setDriverActionResult] =
    useState<{ text: string; severity: 'ok' | 'partial' | 'error' } | null>(null)

  const [allFacilities, setAllFacilities] = useState<any[]>([])
  const [showAddFacility, setShowAddFacility] = useState(false)
  // B120: vsf_license_number captured on CA add (display via Manage>Storage list).
  // Slice 0 (2026-07-05): CA edit + deactivate wired.
  // Pattern mirrors admin/page.tsx:862-878; RLS company_admin_own_facilities
  // (FOR ALL, company-scoped) already admits both mutations at the DB layer.
  const [newFacility, setNewFacility] = useState({ name: '', address: '', phone: '', email: '', vsf_license_number: '' })
  const [facilityMsg, setFacilityMsg] = useState('')
  const [editingFacility, setEditingFacility] = useState<any | null>(null)
  const [companyAuditLogs, setCompanyAuditLogs] = useState<any[]>([])
  const [auditDateFilter, setAuditDateFilter] = useState('week')
  const [auditSearch, setAuditSearch] = useState('')
  const [auditLoaded, setAuditLoaded] = useState(false)
  // Dec 23 — bounded, honest audit read. See app/lib/audit-log-view.ts.
  // 🔴 companyAuditLogs now holds the rows AS FETCHED; the company-scope
  // filter moved into the render so the coverage line reports reach, not
  // survivors.
  const [auditCeiling, setAuditCeiling] = useState<string | null>(null)
  const [auditExhausted, setAuditExhausted] = useState(false)
  const [auditOldest, setAuditOldest] = useState<string | null>(null)
  const [auditError, setAuditError] = useState<string | null>(null)
  const [auditLoadingMore, setAuditLoadingMore] = useState(false)
  const [showActiveProps, setShowActiveProps] = useState(true)
  const [showActiveCompanyUsers, setShowActiveCompanyUsers] = useState(true)
  const [collapsedCAGroups, setCollapsedCAGroups] = useState<Set<string>>(new Set())
  function toggleCAGroup(role: string) {
    setCollapsedCAGroups(prev => { const next = new Set(prev); if (next.has(role)) next.delete(role); else next.add(role); return next })
  }
  const [showActiveCompanyDrivers, setShowActiveCompanyDrivers] = useState(true)
  const [exportMsg, setExportMsg] = useState('')

  // ── B214: Guest Authorizations state (CA portal — cross-property scope) ──
  // List spans ALL company properties; form has a property dropdown sourced
  // from CA's own company's active properties only (Jose lock 2026-06-20).
  // Residents are loaded on-demand when the form's property dropdown changes
  // (CA portal doesn't preload all residents like manager does).
  const [guestAuths, setGuestAuths] = useState<GuestAuth[]>([])
  const [showAddGuestAuth, setShowAddGuestAuth] = useState(false)
  const [newGuestAuth, setNewGuestAuth] = useState({
    property: '', guest_name: '', plate: '', state: 'TX', make: '', model: '', color: '',
    visiting_type: 'resident' as 'resident' | 'non_resident',
    visiting_unit: '', resident_email: '', non_resident_reason: '',
    start_date: todayIso(), end_date: addDays(todayIso(), 14),
  })
  const [caGuestAuthResidents, setCaGuestAuthResidents] = useState<any[]>([])
  const [guestAuthOverlapWarning, setGuestAuthOverlapWarning] = useState<GuestAuth | null>(null)
  const [guestAuthSubmitting, setGuestAuthSubmitting] = useState(false)
  const [guestAuthError, setGuestAuthError] = useState('')
  const [revokeGuestAuthTarget, setRevokeGuestAuthTarget] = useState<GuestAuth | null>(null)
  const [revokeReason, setRevokeReason] = useState('')
  const [renewGuestAuthTarget, setRenewGuestAuthTarget] = useState<GuestAuth | null>(null)
  const [renewDates, setRenewDates] = useState({ start_date: '', end_date: '' })
  // CA-only loading flag for the on-demand residents fetch (per Jose
  // 2026-06-20 carry-forward 2: "loading" state prevents the empty unit list
  // mid-fetch from being read as "this property has no residents").
  const [caGuestAuthResidentsLoading, setCaGuestAuthResidentsLoading] = useState(false)
  /** The guest-auth resident picker could not be confirmed complete. */
  const [caGuestAuthResidentsIncomplete, setCaGuestAuthResidentsIncomplete] = useState(false)
  // B214 commit 4: renewal-patterns oversight (Q6 cheap insurance). Lazy-
  // loaded only when the collapsible section opens; chain-aware view filters
  // to >= 2 renewals so single renewals don't surface as noise.
  const [longChains, setLongChains] = useState<any[]>([])
  const [longChainsLoading, setLongChainsLoading] = useState(false)
  const [longChainsLoaded, setLongChainsLoaded] = useState(false)
  const [showRenewalPatterns, setShowRenewalPatterns] = useState(false)

  // ── Spaces v1 (commit 4) — CA cross-property dashboard + per-property single-view ──
  // Property form's per-type space-pool counts. Single shared state used by
  // BOTH create + edit forms (whichever is open). Add-only / additive per
  // Jose lock #3 — RPC skips existing labels; lowered counts silently no-op.
  const [spacePoolCounts, setSpacePoolCounts] = useState<Record<SpaceType, string>>({
    regular: '', carport: '', garage: '', covered: '', handicap: '', employee: '',
  })
  const [spacePoolSubmitting, setSpacePoolSubmitting] = useState(false)
  // Promise.allSettled results modal — surfaces per-type outcome after the
  // properties write succeeds. Atomic-feel without forcing N sequential calls.
  const [spacePoolResults, setSpacePoolResults] = useState<{
    property: string
    results: Array<{ type: SpaceType; status: 'success' | 'skipped' | 'failed'; count?: number; error?: string }>
  } | null>(null)

  // CA Spaces tab state (mirrors manager Spaces tab; property selector
  // gates everything else). Single-property view per Jose lock #1.
  const [caSelectedSpacesProperty, setCaSelectedSpacesProperty] = useState<string>('')
  const [caOccupancy, setCaOccupancy] = useState<Awaited<ReturnType<typeof fetchOccupancyDashboard>> | null>(null)
  const [caSpacesList, setCaSpacesList] = useState<Space[]>([])
  const [caSpacesListTotal, setCaSpacesListTotal] = useState(0)
  const [caSpacesListLoading, setCaSpacesListLoading] = useState(false)
  const [caSpacesFilters, setCaSpacesFilters] = useState<ListFilters>({
    type: null, status: 'available', showInactive: false, search: '',
  })
  const [caSpacesPage, setCaSpacesPage] = useState(0)
  const [caSpacesPageSize, setCaSpacesPageSize] = useState<number>(PAGE_SIZE_DESKTOP)
  const [caSpacesResidents, setCaSpacesResidents] = useState<ResidentOption[]>([])
  const [caSpacesError, setCaSpacesError] = useState('')
  const [caFlaggedMigrationCount, setCaFlaggedMigrationCount] = useState(0)
  const [caTargetAdd, setCaTargetAdd] = useState(false)
  const [caAddForm, setCaAddForm] = useState<{ type: SpaceType }>({ type: 'carport' })
  const [caTargetAssign, setCaTargetAssign] = useState<Space | null>(null)
  // v1.1: caAssignFormEmail is set by SearchableResidentPicker's onSelect.
  const [caAssignFormEmail, setCaAssignFormEmail] = useState('')
  // v1.1 multi-resident: caTargetReassign / caReassignFormEmail DROPPED.
  // "Reassign" is ambiguous in set-world; manager UX = 2 explicit clicks.
  const [caTargetFree, setCaTargetFree] = useState<Space | null>(null)
  // v1.1: per-resident free target. null = whole-space mode.
  const [caFreeResidentEmail, setCaFreeResidentEmail] = useState<string | null>(null)
  const [caTargetDecommission, setCaTargetDecommission] = useState<Space | null>(null)
  // v1.1 commit 6 — CA SpaceDetailModal mount state (mirrors manager).
  const [caTargetSpaceDetail, setCaTargetSpaceDetail] = useState<Space | null>(null)
  // 2026-08-20 house-rules arc Commit 4 — CA read-only view + view-history.
  // Modal opens from the property detail card. Current text renders
  // via the shared HouseRulesRenderer (same pre-wrap treatment as
  // resident view). History fetches on demand (not on every property
  // detail render — the RLS-scoped query is cheap but not free).
  //
  // 🔴 Version + effective date VISIBLE on CA side (dispatcher use
  // case per Jose Aug 20: "version 3, effective 15 August" is the
  // detail that matters when the tow happened on the 12th).
  // Resident view deliberately hides version; CA needs it.
  const [caHouseRulesModalProperty, setCaHouseRulesModalProperty] = useState<any>(null)
  const [caHouseRulesHistory, setCaHouseRulesHistory] = useState<Array<{
    version: number
    text: string | null
    effective_date: string | null
    created_at: string
    created_by_email: string | null
  }> | null>(null)
  const [caHouseRulesHistoryLoading, setCaHouseRulesHistoryLoading] = useState(false)
  const [caTargetEdit, setCaTargetEdit] = useState<Space | null>(null)
  // 🟢 2026-08-29 Reserved-space payment tracking Commit 1 — mirrors
  // manager editForm shape; monthly_fee added as 5th field. CA has
  // full edit + decommission on spaces (per Aug 29 scope-doc correction
  // to the preflight), so the fee field belongs here symmetrically.
  const [caEditForm, setCaEditForm] = useState<{ label: string; description: string; type: SpaceType; is_bundled: boolean; monthly_fee: number | null }>({
    label: '', description: '', type: 'carport', is_bundled: false, monthly_fee: null,
  })

  // B219 Layer 2b Insights tab state. Calls get_enforcement_insights
  // RPC (shipped 2026-06-25) and renders the new operational dashboard
  // (status pipeline / ticket aging / by-property / by-driver / heatmap
  // / repeat vehicles + Needs-attention flag strip + summary chips).
  // Replaces the legacy Analytics tab (button hidden below; JSX block
  // left in place for deletion in a follow-up commit).
  const [insightsLoaded, setInsightsLoaded]                 = useState(false)
  const [insightsData, setInsightsData]                     = useState<any>(null)
  const [insightsRange, setInsightsRange]                   = useState<'30d'|'3mo'|'6mo'|'1yr'>('30d')
  const [insightsPropertyFilter, setInsightsPropertyFilter] = useState<string | null>(null)
  const [insightsError, setInsightsError]                   = useState<string>('')
  const [analyticsRange, setAnalyticsRange] = useState('6mo')
  const [analyticsLoaded, setAnalyticsLoaded] = useState(false)
  const [caAnalytics, setCAAnalytics] = useState<any>(null)

  useEffect(() => { loadUser() }, [])
  useEffect(() => { if (activeTab === 'analytics') fetchCAAnalytics() }, [activeTab, analyticsRange])
  // B219 Layer 2b — Insights tab fetcher. Calls get_enforcement_insights
  // RPC; refetches on tab open + filter change.
  useEffect(() => {
    if (activeTab === 'insights') fetchInsights()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, insightsRange, insightsPropertyFilter])

  // B66.4 — Billing tab data loader. Fires on tab activate; also re-
  // fires when the user returns from Stripe Portal (?from=portal in
  // the URL) so post-Portal changes surface immediately.
  useEffect(() => { if (activeTab === 'billing') loadBillingData() }, [activeTab])
  // Dec 23 — the audit read is driven by the SERVER-side range, so a
  // date-tab change must refetch. It used to load once per click only.
  useEffect(() => {
    if (activeTab === 'manage' && manageSection === 'auditlog') fetchCompanyAuditLogs()
     
  }, [activeTab, manageSection, auditDateFilter])

  // B66.4 — URL-param tab restore for the Stripe Portal return-trip.
  // /api/billing/portal-session sets return_url to
  // /company_admin?tab=billing&from=portal so the customer lands back
  // on the Billing tab after making changes (vs the default Overview).
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const tabParam = params.get('tab')
    if (tabParam === 'billing') setActiveTab('billing')
  }, [])
  // Phase 2a: Plan tab is standalone — fetches its own counts on activation
  // rather than depending on Manage tab's lifecycle.
  useEffect(() => { if (activeTab === 'plan') loadPlanData() }, [activeTab, selectedProperty])
  // 2026-07-29 Activity scope fix: tab-arrival trigger for portfolio-wide
  // violations fetch. Previously the Activity tab had NO data-loading
  // trigger of its own — it rendered whatever `violations` state was left
  // behind by the last property switch. Users navigating straight to
  // Activity from another tab saw an empty list (arrived initial state
  // = []; no fetch fires; three UI symptoms — empty property dropdown,
  // empty driver dropdown, "no violations found"). Fires portfolio-wide;
  // the client-side crmActivityPropertyFilter narrows within the fetched
  // set. Depends on `properties` so a property added/removed re-fires.
  useEffect(() => {
    if (activeTab !== 'violations') return
    if (!properties?.length) return
    fetchViolations(properties.map(p => p.name).filter(Boolean))
  }, [activeTab, properties])
  // CA CRM Recovery — load plan data on Overview when the flag is on,
  // so the inline Plan strip surfaces its metric numbers.
  useEffect(() => { if (activeTab === 'overview' && CA_CRM_REDESIGN) loadPlanData() }, [activeTab, selectedProperty])
  // CA CRM Slice 5 — stale-tab reset. If flag is on and current activeTab is
  // one of the tabs removed from the new nav ('lookup', 'qrcodes', 'plan'),
  // route the user to 'overview' so they don't sit on an unreachable tab.
  // Only fires when CA_CRM_REDESIGN is true — no-op on legacy nav.
  useEffect(() => {
    if (!CA_CRM_REDESIGN) return
    const REMOVED_TABS = ['lookup', 'qrcodes', 'plan']
    if (REMOVED_TABS.includes(activeTab)) setActiveTab('overview')
  }, [activeTab])
  // B214: lazy-load guest auths on tab activation. CA scope = all active
  // company properties (cross-property; manager portal is single-property).
  useEffect(() => { if (activeTab === 'guest-auth' && properties.length > 0) refetchGuestAuths() }, [activeTab, properties])
  // ── Spaces v1 (commit 4) CA effects ──
  // Adaptive pageSize (25 mobile / 50 desktop) — same constants as manager.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = window.matchMedia('(max-width: 768px)')
    const apply = (m: boolean) => { setCaSpacesPageSize(m ? PAGE_SIZE_MOBILE : PAGE_SIZE_DESKTOP); setCaSpacesPage(0) }
    apply(mq.matches)
    const h = (e: MediaQueryListEvent) => apply(e.matches)
    mq.addEventListener('change', h)
    return () => mq.removeEventListener('change', h)
  }, [])
  // Property selector default — when the spaces tab activates AND no property
  // is yet selected, default to the first active company property so the
  // dashboard renders immediately. CA can switch via the dropdown.
  useEffect(() => {
    if (activeTab !== 'spaces' || caSelectedSpacesProperty) return
    const firstActive = properties.find(p => p.is_active)
    if (firstActive) setCaSelectedSpacesProperty(firstActive.name)
  }, [activeTab, properties, caSelectedSpacesProperty])
  // Dashboard refetch on property selection
  useEffect(() => {
    if (activeTab !== 'spaces' || !caSelectedSpacesProperty) return
    caRefetchSpacesDashboard()
  }, [activeTab, caSelectedSpacesProperty])
  // List refetch on filter/page/property change
  useEffect(() => {
    if (activeTab !== 'spaces' || !caSelectedSpacesProperty) return
    caRefetchSpacesList()
  }, [activeTab, caSelectedSpacesProperty, caSpacesFilters, caSpacesPage, caSpacesPageSize])
  // Residents pool for assign/reassign dropdowns
  useEffect(() => {
    if (activeTab !== 'spaces' || !caSelectedSpacesProperty) { setCaSpacesResidents([]); return }
    fetchActiveResidentsAtProperty(supabase, caSelectedSpacesProperty)
      .then(setCaSpacesResidents)
      // The helper THROWS when it cannot confirm it read every
      // resident. Without this catch that becomes an unhandled
      // rejection and the picker just stays empty — a resident
      // who cannot be assigned a space, with nothing said.
      .catch(e => { console.error('[spaces residents] load failed', e); setCaSpacesResidents([]) })
  }, [activeTab, caSelectedSpacesProperty])
  // When the form's property dropdown changes, refetch residents at that
  // property to populate the unit dropdown options. caGuestAuthResidentsLoading
  // prevents the empty unit list mid-fetch from being read as "this property
  // has no residents" (Jose carry-forward 2 2026-06-20).
  useEffect(() => {
    if (!newGuestAuth.property) { setCaGuestAuthResidents([]); setCaGuestAuthResidentsLoading(false); return }
    let cancelled = false
    setCaGuestAuthResidentsLoading(true)
    ;(async () => {
      try {
        // The unit dropdown is built from this; a resident missing from
        // it cannot be given a guest authorization. The surrounding
        // `caGuestAuthResidentsLoading` exists precisely so an empty
        // list mid-fetch is not read as "this property has no
        // residents" — an incomplete read deserves the same care.
        const read = await pageAll<Record<string, any>>((from, to) =>
          supabase.from('residents')
            .select('email, name, unit, is_active', { count: 'exact' })
            .ilike('property', newGuestAuth.property)
            .order('unit')
            .range(from, to))
        if (read.error || read.incomplete) {
          console.error('[CA guest-auth residents] not complete —', {
            property: newGuestAuth.property, rows: read.rows.length,
            expected: read.expected, error: read.error,
          })
          if (!cancelled) { setCaGuestAuthResidents([]); setCaGuestAuthResidentsIncomplete(true) }
          return
        }
        if (!cancelled) { setCaGuestAuthResidents(read.rows || []); setCaGuestAuthResidentsIncomplete(false) }
      } finally {
        if (!cancelled) setCaGuestAuthResidentsLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [newGuestAuth.property])

  useEffect(() => {
    if (showCamera && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current
      videoRef.current.play().catch(() => {})
    }
  }, [showCamera])

  // Reads once on mount. The view is already scoped to the caller's own
  // company by get_my_company(), so it needs no parameters — and after
  // 20261009_proposal_codes_summary_company_admin_only.sql it returns
  // nothing at all to a resident, driver, manager or leasing agent.
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const { data, error } = await supabase
        .from('proposal_codes_summary')
        .select('id')
        .limit(1)
      if (cancelled) return
      if (error) {
        // Distinguish "no deal" from "could not tell". A transport
        // failure must not render as a confident self-serve price line,
        // so it stays null and the card shows the neutral wording.
        console.warn('[CA plan card] proposal_codes_summary read failed', error.message)
        setNegotiatedDeal(null)
        return
      }
      setNegotiatedDeal((data?.length ?? 0) > 0)
    })()
    ;(async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user?.email) return
      const { data: role } = await supabase.from('user_roles').select('company').ilike('email', user.email).maybeSingle()
      if (!role?.company) return
      const { data: co, error: coErr } = await supabase
        .from('companies').select('billing_interval').ilike('name', role.company).maybeSingle()
      if (cancelled) return
      if (coErr) { console.warn('[CA plan card] billing_interval read failed', coErr.message); return }
      const iv = co?.billing_interval
      setBillingInterval(iv === 'monthly' || iv === 'annual' ? iv : null)
    })()
    return () => { cancelled = true }
  }, [])

  // ── 2026-10-10 — the plan card's price, from the quote source ─────
  //
  // Same endpoint /signup uses, which reads the stripe_prices catalog
  // Checkout charges from. Called at component top level because hooks
  // cannot live inside the overview tab's render IIFE.
  //
  // 🔴 Needs all three of a plan token, a cycle and a property count.
  // The cycle is why this could not ship on 2026-10-09: it was not
  // stored anywhere. A null cycle yields no quote, and the card falls
  // back to its no-price form — the same shape it has had since then.
  const planCardCtx = getCompanyContext()
  const planCardToken = tokenFor(
    planCardCtx.tier_type === 'pm' ? 'property_management' : String(planCardCtx.tier_type),
    String(planCardCtx.tier),
  )
  const activePropertyCount = properties.filter(p => p.is_active).length
  const planCardQuote = useQuote(
    billingInterval ? planCardToken : null,
    billingInterval ?? 'monthly',
    activePropertyCount,
  )

  async function loadUser() {
    setLoading(true)
    const { data: { user: authUser } } = await supabase.auth.getUser()
    if (!authUser) { window.location.href = '/login'; return }

    const { data: roleData } = await supabase
      .from('user_roles').select('*').ilike('email', authUser.email!).single()

    if (!roleData || (roleData.role !== 'company_admin' && roleData.role !== 'admin')) {
      window.location.href = '/login'; return
    }

    setUser(authUser)
    setRole(roleData)
    // CA CRM Slice 5 — bootstrap companyLogoUrl for the account-header change-
    // logo affordance (behind CA_CRM_REDESIGN). Existing useResolvedLogo covers
    // the localStorage/resolved-display path; this is the SoT for the edit
    // affordance so a save round-trips against the actual DB row.
    //
    // 2026-07-09 fix — keyed on companies.id, not ILIKE(name). Prior
    // shape silently dropped rows on ILIKE mismatches (whitespace
    // drift, name changes, RLS interactions) — the write attempts
    // all audited "OK" but companies.logo_url stayed NULL because
    // no row matched the WHERE clause. companyRow.id is available
    // upstream via getCachedCompanyId (populated by company-bootstrap
    // from the same fetch). Both the bootstrap SELECT here AND the
    // UPDATE in saveCompanyLogo now key on id — no name-string
    // dependency anywhere in the logo write path.
    const bootstrapCompanyId = getCachedCompanyId()
    if (bootstrapCompanyId != null) {
      const { data: c } = await supabase.from('companies').select('logo_url').eq('id', bootstrapCompanyId).maybeSingle()
      setCompanyLogoUrl((c as any)?.logo_url || '')
    }

    // B66.5 commit 4.3: account_state gate (extended from B65.2 baseline).
    // Admin role has no company, so it skips the gate entirely. For
    // company_admin, fetch the lifecycle state + route accordingly:
    //   active      → fall through, normal portal
    //   configuring → /signup/redeem/verify (finish activation; stays authed)
    //   past_due    → render banner above portal, allow normal use
    //   suspended   → /account-suspended (hard redirect; can re-auth to pay)
    //   cancelled   → /account-cancelled (signOut + hard redirect)
    //   null row, no error → fail CLOSED to /account-cancelled (orphaned
    //                 user_roles + cancelled+is_active=false legacy
    //                 soft-delete edge case)
    //   READ ERROR  → 2026-11-26: refreshSession + one retry, then
    //                 /account-unverified. NOT the cancelled screen, and
    //                 no signOut. An RLS or token failure used to land on
    //                 the fail-closed branch above and tell an active
    //                 subscriber their account was cancelled.
    if (roleData.role !== 'admin' && roleData.company) {
      // 🔴 2026-11-26 — THROUGH readCompanyGateRow, WHICH CAPTURES THE
      // ERROR. This read used to discard it, so `data: null` from a
      // 42501 on an expiring token was indistinguishable from "no such
      // company" and an active subscriber was told their account was
      // cancelled. The helper retries once after refreshSession and
      // counts every failure. See app/lib/account-state-read.ts.
      //
      // Phase A: bulk_onboarding_enabled rides along on the query that
      // is already happening rather than adding a second one.
      const read = await readCompanyGateRow(
        supabase, roleData.company, 'company_admin',
        'id, name, display_name, account_state, past_due_grace_until, bulk_onboarding_enabled',
        authUser.email,
      )
      // A failure to READ is not a verdict. Neutral page, no sign-out.
      if (read.kind === 'unverified') {
        window.location.href = unverifiedHref('company_admin')
        return
      }
      const companyRow = read.kind === 'row' ? read.row : null
      // Genuinely absent, with no error: orphaned user_roles or the
      // legacy soft-delete edge case. Terminal, unchanged.
      if (!companyRow || !companyRow.account_state) {
        window.location.href = '/account-cancelled'
        return
      }
      // B66.5.1: persist account_state for downstream Q4 defense-in-depth
      // (Drivers tab Resend button disable on suspended/cancelled).
      setCompanyAccountState(companyRow.account_state as string)
      setBulkOnboardingEnabled(companyRow.bulk_onboarding_enabled === true)
      const gate = gateAccountState(companyRow.account_state as AccountState)
      if (gate.kind === 'redirect') {
        if (gate.reason === 'cancelled') await supabase.auth.signOut()
        window.location.href = gate.href
        return
      }
      if (gate.kind === 'allow_with_banner' && gate.banner === 'past_due') {
        const daysRemaining = companyRow.past_due_grace_until
          ? Math.max(0, Math.ceil(
              (new Date(companyRow.past_due_grace_until).getTime() - Date.now()) /
              (24 * 60 * 60 * 1000)
            ))
          : 0
        const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://shieldmylot.com'
        // B66.5.1: pass roleData.role so CA + admin see Update Payment CTA.
        // (Non-CA viewers would only see this banner from the 3 customer
        //  portals, which already pass their own role via the helper.)
        setPastDueBanner({
          companyName: companyRow.display_name ?? companyRow.name,
          daysRemainingUntilSuspension: daysRemaining,
          updatePaymentUrl: `${APP_URL}/company_admin?tab=billing`,
          companyId: companyRow.id,
          userRole: roleData.role,
        })
      }
    }

    let props: any[] = []
    if (roleData.role === 'admin') {
      const { data } = await supabase.from('properties').select('*').order('name')
      props = data || []
    } else {
      const { data } = await supabase.from('properties').select('*').ilike('company', roleData.company).order('name')
      props = data || []
    }

    setProperties(props)
    if (props.length > 0) {
      setSelectedProperty(props[0])
      await fetchAll(props[0])
    }
    setLoading(false)
    fetchStorageFacilities()
    loadUnconfirmedDrafts()
  }

  async function switchProperty(name: string) {
    const prop = properties.find(p => p.name === name)
    if (!prop) return
    setSelectedProperty(prop)
    setResult(null); setTicketTarget(null); setExpandedTicketId(null)
    await fetchAll(prop)
  }

  async function fetchAll(prop: any) {
    // 2026-07-29: fetchViolations is portfolio-wide now (see comment in
    // its body). Pass the full CA property list rather than the newly-
    // switched property; the client-side crmActivityPropertyFilter is
    // the way users narrow. fetchStats + fetchPasses stay per-property
    // (Overview/Passes tabs render per selected property).
    const allPropNames = (properties || []).map(p => p.name).filter(Boolean)
    await Promise.all([fetchViolations(allPropNames), fetchStats(prop.name), fetchPasses(prop.name)])
  }

  async function fetchStats(property: string) {
    const sixmo = new Date(); sixmo.setMonth(sixmo.getMonth() - 6)
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const week = new Date(); week.setDate(week.getDate() - 7)
    const [vehicles, { data: viol }] = await Promise.all([
      // total_vehicles is a count the CA quotes; 661 at Green Acres
      // against the cap, so page it rather than publish `data.length`.
      pageAll<{ id: string }>((from, to) =>
        supabase.from('vehicles').select('id', { count: 'exact' })
          .ilike('property', property).eq('is_active', true).range(from, to)),
      // B175 — analytics counter excludes voided violations.
      supabase.from('violations').select('created_at').eq('is_confirmed', true).is('voided_at', null).ilike('property', property).gte('created_at', sixmo.toISOString()),
    ])
    const todayCount = (viol || []).filter(v => new Date(v.created_at) >= today).length
    const weekCount = (viol || []).filter(v => new Date(v.created_at) >= week).length
    if (vehicles.error || vehicles.incomplete) {
      console.error('[CA fetchStats] vehicles not complete —', {
        property, rows: vehicles.rows.length, expected: vehicles.expected, error: vehicles.error,
      })
    }
    setStats(s => ({
      ...s,
      // null rather than a smaller count: the tile renders "—".
      total_vehicles: vehicles.error || vehicles.incomplete ? null : vehicles.rows.length,
      violations_today: todayCount,
      violations_week: weekCount,
    }))
  }

  // 2026-07-29 silent-read sweep — every fetch below destructures error
  // and console.errors on failure so a grant/RLS denial doesn't silently
  // render as "empty." Root case: A1 CA Activity-tab investigation.
  // Tag format: [CA <handler>] so support conversations can grep the
  // console for something specific. Consistent bail: set the target
  // state to [] (or null for scalar) and return.
  async function fetchStorageFacilities() {
    // B154 — defensive .eq('company', ...) alongside company-scoped RLS.
    // RLS gates functionally; the explicit filter makes scope legible
    // in the code (Class-B defensive-legibility; same principle as B150).
    const { data, error } = await supabase
      .from('storage_facilities')
      .select('*')
      .eq('is_active', true)
      .ilike('company', role?.company ?? '')
      .order('name')
    if (error) {
      console.error('[CA fetchStorageFacilities] failed', { company: role?.company, error })
      setStorageFacilities([])
      return
    }
    setStorageFacilities(data || [])
  }

  async function fetchViolations(propertyNames: string[]) {
    // 2026-07-29 Activity scope fix: portfolio-wide via .in() rather
    // than single-property .ilike(). Reasons:
    //   1. Activity tab labels the dropdown "All properties" — under
    //      the old shape the derived filter options could never hold
    //      more than 1 property (fetch was scoped to one at a time),
    //      so the label lied. Amanda has 3 properties; this makes the
    //      dropdown meaningful.
    //   2. Client-side crmActivityPropertyFilter (existing) is now a
    //      real narrow-across-set filter rather than decorative.
    //   3. Doesn't lean on RLS as the only tenancy predicate — the
    //      caller passes properties.map(p => p.name) from the CA's
    //      already-loaded properties state (loadManager's SELECT
    //      already scopes to role.company).
    //
    // Parity confirmed 2026-07-29 (Jose SQL): every distinct
    // violations.property value shows exact_match=loose_match=1
    // against properties.name — so .in()'s exact matching loses zero
    // rows vs the prior .ilike(). If future data drift produces a
    // case/whitespace variant, .in() will silently drop it — the
    // sweep-first (ca658de) protects against errors but not against
    // wrong counts here; a periodic parity re-check would catch it.
    //
    // NOTE: voided_at NOT filtered server-side here — voided rows
    // come through and are handled by client-side filteredViolations.
    // Contrasts with L689's KPI count which DOES .is('voided_at',
    // null). Deliberate inconsistency: Activity tab's "All" tab shows
    // voided rows as a visible historical record; the KPI counts
    // active enforcement volume only. Do NOT align silently — the
    // difference is meaningful.
    if (!propertyNames || propertyNames.length === 0) {
      // Empty array — don't send .in('property', []); it returns
      // nothing anyway, and skipping the round trip is cheaper. Set
      // [] so any lingering state clears.
      setViolations([])
      return
    }
    const sixmo = new Date(); sixmo.setMonth(sixmo.getMonth() - 6)
    // silent-read sweep discipline (ca658de): destructure error so a
    // grant/RLS denial doesn't silently render as "no violations found."
    const { data, error } = await supabase.from('violations')
      .select(`*, ${VIOLATION_PHOTO_SELECT}, ${VIOLATION_VIDEO_SELECT}`)
      .eq('is_confirmed', true)
      .in('property', propertyNames)
      .gte('created_at', sixmo.toISOString())
      .order('created_at', { ascending: false })
    if (error) {
      console.error('[CA fetchViolations] failed', { propertyNames, error })
      setViolations([])
      return
    }
    // B13/B18 Commit A: flatten photo_rows → v.photos filtered active.
    // C1: same flatten for video_rows → v.video_url filtered active.
    const flattened = (data || []).map(v => {
      const activeVideos = ((v.video_rows as { id: number; video_url: string; removed_at: string | null }[] | null) || [])
        .filter(vid => !vid.removed_at)
      // ONE filtered pass: `photos` (the string[] shape every render
      // already expects) and `photo_meta` (the rows, for the
      // "Added later by" marker) must never disagree about which
      // photos are visible.
      const visiblePhotos = ((v.photo_rows as PhotoRow[] | null) || []).filter(isPhotoVisible)
      return {
        ...v,
        photos: visiblePhotos.map(p => p.photo_url),
        photo_meta: visiblePhotos,
        // CA only: the rows a company admin hid, so the grid can show
        // them greyed with their reason. No other reader asks for this.
        photo_hidden: ((v.photo_rows as PhotoRow[] | null) || []).filter(isPhotoHidden),
        video_url: activeVideos[0]?.video_url ?? null,
      }
    })
    setViolations(flattened)
    // B210 (2026-06-24): per-property dispute_requests fetch removed
    // (CA dispute-pill display retired alongside the manager dispute flow).
  }

  async function fetchPasses(property: string) {
    const now = new Date().toISOString()
    // Live passes only — 21 at the busiest A1 property, so this is far
    // from the cap. Paged anyway because the list is what a CA reads to
    // answer "is this car allowed here", and the cost of being wrong is
    // the same whether the cap is close or not.
    const read = await pageAll<Record<string, any>>((from, to) =>
      supabase.from('visitor_passes').select('*', { count: 'exact' })
        .ilike('property', property).gte('expires_at', now).eq('is_active', true)
        .order('created_at', { ascending: false })
        .range(from, to))
    if (read.error || read.incomplete) {
      console.error('[CA fetchPasses] not complete', {
        property, rows: read.rows.length, expected: read.expected, error: read.error,
      })
      setPasses([])
      setPassesIncomplete(true)
      return
    }
    setPassesIncomplete(false)
    const data = read.rows
    setPasses(data || [])
    setStats(s => ({ ...s, active_passes: data?.length || 0 }))
  }

  async function auditLog(action: string, table_name: string, record_id: string, new_values: any) {
    // B155.2 F4 — audit_logs WITH CHECK enforces self-attribution.
    // Helper closes over `user?.email` (always self-attributing by
    // construction), but guard against a null user race.
    if (!user?.email) return
    await supabase.from('audit_logs').insert([{
      user_email: user.email, action, table_name,
      record_id: String(record_id), new_values,
      created_at: new Date().toISOString()
    }])
  }

  // 🔴 The date range goes to the SERVER now. It used to be applied in
  // the render to whatever the newest 200 rows happened to be.
  //
  // 🔴 Measured Dec 23: RLS returns only rows THIS VIEWER AUTHORED (97
  // rows, 1 distinct actor), so the companyUsers email list below can
  // never match anybody else and the view is the CA's own history. Hence
  // "Your recent activity". Showing the company's activity needs
  // audit_logs.company_id — the Oct 12 arc, still deferred. See
  // docs/backlog/audit-view-company-scoping-arc.md.
  async function fetchCompanyAuditLogs() {
    setAuditLoaded(false)
    setAuditError(null)
    const ceiling = new Date().toISOString()
    const page = await fetchAuditPage(supabase, {
      floor: auditFloorFor(auditDateFilter), ceiling, offset: 0,
    })
    setAuditCeiling(ceiling)
    if (page.error) {
      setAuditError(page.error)
      setCompanyAuditLogs([]); setAuditOldest(null); setAuditExhausted(false)
      setAuditLoaded(true)
      return
    }
    setCompanyAuditLogs(page.rows)
    setAuditExhausted(page.exhausted)
    setAuditOldest(page.rows.length ? page.rows[page.rows.length - 1].created_at : null)
    setAuditLoaded(true)
  }

  async function loadOlderCompanyAuditLogs() {
    if (!auditCeiling || auditExhausted || auditLoadingMore) return
    setAuditLoadingMore(true)
    setAuditError(null)
    const page = await fetchAuditPage(supabase, {
      floor: auditFloorFor(auditDateFilter), ceiling: auditCeiling, offset: companyAuditLogs.length,
    })
    if (page.error) { setAuditError(page.error); setAuditLoadingMore(false); return }
    const merged = [...companyAuditLogs, ...page.rows]
    setCompanyAuditLogs(merged)
    setAuditExhausted(page.exhausted)
    setAuditOldest(merged.length ? merged[merged.length - 1].created_at : null)
    setAuditLoadingMore(false)
  }

  /**
   * The company-scope filter that used to live inside the fetch.
   * 🔴 On the render side now, so the coverage line states what was
   * fetched rather than what survived.
   */
  function auditRowsForCompany(rows: any[]): any[] {
    const userEmails = companyUsers.map(u => (u.email || '').toLowerCase())
    const companyName = (role?.company || '').toLowerCase()
    return rows.filter(log =>
      userEmails.includes((log.user_email || '').toLowerCase()) ||
      (!!companyName && JSON.stringify(log.new_values || {}).toLowerCase().includes(companyName))
    )
  }

  // B66.4 — Billing tab loader. Reads the companies row for the
  // current user's company; populates billingData. Uses the same
  // ilike(name, company) match that the auth-gate at line 174 uses.
  async function loadBillingData() {
    setBillingLoading(true)
    setPortalError('')
    const { data: { user } } = await supabase.auth.getUser()
    if (!user?.email) { setBillingLoading(false); return }
    const { data: roleRow } = await supabase
      .from('user_roles')
      .select('company')
      .ilike('email', user.email)
      .single()
    if (!roleRow?.company) { setBillingLoading(false); return }
    const { data: companyRow, error } = await supabase
      .from('companies')
      .select('stripe_customer_id, stripe_subscription_id, subscription_status, current_period_end, cancel_at_period_end, address, billing_city, billing_state, billing_postal_code, billing_country')
      .ilike('name', roleRow.company)
      .single()
    setBillingLoading(false)
    if (error || !companyRow) return
    setBillingData(companyRow)
  }

  // B66.4 — opens Stripe Customer Portal session. POSTs to the
  // /api/billing/portal-session route, which returns { url } on
  // success; we redirect the same tab. Pre-flight ask D.3 + D.4:
  // disabled button + spinner while loading; error inline if
  // creation fails (don't 500 the page).
  async function openBillingPortal() {
    setPortalLoading(true)
    setPortalError('')
    try {
      const res = await fetch('/api/billing/portal-session', { method: 'POST' })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setPortalError(body.error || `Couldn't open the billing portal (HTTP ${res.status}).`)
        setPortalLoading(false)
        return
      }
      const body = await res.json()
      if (!body.url) {
        setPortalError('Portal session created but no URL returned.')
        setPortalLoading(false)
        return
      }
      window.location.href = body.url
    } catch (e) {
      setPortalError('Network error opening billing portal: ' + (e as Error).message)
      setPortalLoading(false)
    }
  }

  async function loadManageData() {
    await Promise.all([fetchCompanyUsers(), fetchCompanyDrivers(), fetchAllFacilitiesManage()])
    setManageLoaded(true)
  }

  async function fetchCompanyUsers() {
    if (!role?.company) return
    // 🔴 PAGED AND COUNT-ASSERTED. This was one unpaged read, and A1 has
    // 1,308 matching rows against PostgREST's 1,000-row ceiling — which
    // raises no error. `.ilike('company', …)` looked like narrowing but
    // A1 is effectively the whole table; a filter's selectivity is a
    // fact about the data, not about this code.
    const read = await pageAll<Record<string, unknown>>((from, to) =>
      supabase.from('user_roles')
        .select('*', { count: 'exact' })
        .ilike('company', escapeIlikeValue(role.company))
        .neq('role', 'admin')
        .order('email')
        .range(from, to))
    if (read.error) {
      console.error('[CA fetchCompanyUsers] failed', { company: role.company, error: read.error })
      setCompanyUsers([])
      setCompanyUsersIncomplete(true)
      setUserMsg('The user list could not be loaded. Nothing below is reliable — refresh.')
      return
    }
    if (read.incomplete) {
      // Refusing to render beats rendering 1,000 of 1,308 as if it were
      // everyone. The old behaviour showed a complete-looking list that
      // was missing two managers.
      console.error('[CA fetchCompanyUsers] INCOMPLETE —', read.rows.length, 'of', read.expected)
      setCompanyUsers([])
      setCompanyUsersIncomplete(true)
      setUserMsg(`The user list is incomplete (${read.rows.length} of ${read.expected ?? '?'}). Refresh — do not rely on someone being absent from this list.`)
      return
    }
    setCompanyUsersIncomplete(false)
    const data = read.rows as any[]
    setCompanyUsers(data || [])

    // B144 (B66.5 c4.3): fetch activation status for driver + resident
    // emails (the two roles where Resend Invite is offered). Other roles
    // (manager/leasing_agent) use the existing Active/Inactive badge.
    const inviteScopedEmails = (data || [])
      .filter((u: any) => u.role === 'driver' || u.role === 'resident')
      .map((u: any) => String(u.email).toLowerCase())
    if (inviteScopedEmails.length > 0) {
      try {
        const res = await fetch('/api/admin/invite-status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ emails: inviteScopedEmails }),
        })
        if (res.ok) {
          const body = await res.json()
          setInviteStatuses(body.statusByEmail ?? {})
        }
      } catch (e) {
        console.error('[invite-status] fetch failed', e)
      }
    }
  }

  // B144 (B66.5 c4.3): per-row resend handler. Disables button for 60s
  // client-side (server has its own audit-based was_rapid_resend flag).
  async function resendInviteForUser(targetEmail: string) {
    const lc = targetEmail.toLowerCase()
    if (resendingEmail || (resendDisabledUntil[lc] ?? 0) > Date.now()) return
    setResendingEmail(lc)
    try {
      const res = await fetch('/api/admin/resend-invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_email: lc }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        alert('Resend failed: ' + (body.error || res.statusText))
      } else {
        // 60s disable window (matches server-side rapid-resend window).
        setResendDisabledUntil(prev => ({ ...prev, [lc]: Date.now() + 60_000 }))
        if (body.warning) alert(body.warning)
      }
    } catch (e) {
      alert('Resend failed: ' + (e as Error).message)
    } finally {
      setResendingEmail(null)
    }
  }

  async function fetchCompanyDrivers() {
    if (!role?.company) return
    const { data, error } = await supabase.from('drivers').select('*').ilike('company', role.company).order('name')
    if (error) {
      console.error('[CA fetchCompanyDrivers] failed', { company: role.company, error })
      setCompanyDrivers([])
      // 🔴 An empty list and a FAILED list must not look alike. Before
      // this, both produced [] and every consumer read "no drivers".
      setAssignDriversError(error.message || 'drivers fetch failed')
      return
    }
    setAssignDriversError('')
    // B234 L3 — fold user_roles.can_regenerate_tow_ticket per driver so
    // the driver row can render the current toggle state without a
    // second round-trip. Merge by lowercased email; drivers with no
    // matching user_roles row (unlikely — every driver has a role)
    // fall back to false (RPC default; safest).
    const driversList = data || []
    const emails = driversList.map((d: any) => String(d.email || '').toLowerCase()).filter(Boolean)
    if (emails.length > 0) {
      const { data: roleRows } = await supabase
        .from('user_roles')
        .select('email, can_regenerate_tow_ticket')
        .in('email', emails)  // lowercased match; RLS admits CA→driver via own-company peer
      const regenByEmail = new Map<string, boolean>(
        (roleRows || []).map((r: any) => [String(r.email).toLowerCase(), r.can_regenerate_tow_ticket === true])
      )
      const merged = driversList.map((d: any) => ({
        ...d,
        can_regenerate_tow_ticket: regenByEmail.get(String(d.email || '').toLowerCase()) ?? false,
      }))
      setCompanyDrivers(merged)
    } else {
      setCompanyDrivers(driversList)
    }

    // B66.5.1 (Item 2): extend invite-status fetch to cover the Drivers tab
    // surface. Same /api/admin/invite-status endpoint as fetchCompanyUsers;
    // results merged into the shared inviteStatuses Map via spread (order-
    // independent — fetchCompanyUsers + fetchCompanyDrivers can complete in
    // either order without losing entries, per Q5 lock).
    const driverEmails = (data || [])
      .map((d: any) => String(d.email).toLowerCase())
      .filter((e: string) => e.length > 0)
    if (driverEmails.length > 0) {
      try {
        const res = await fetch('/api/admin/invite-status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ emails: driverEmails }),
        })
        if (res.ok) {
          const body = await res.json()
          setInviteStatuses(prev => ({ ...prev, ...(body.statusByEmail ?? {}) }))
        }
      } catch (e) {
        console.error('[invite-status] drivers fetch failed', e)
      }
    }
  }

  // ── B214: Guest Authorizations handlers (CA portal) ────────────────
  // Same shape as manager portal but with CA's cross-property scope:
  // list spans all company properties; form has a property dropdown.
  // Property dropdown sources from CA's own company's ACTIVE properties
  // only (Jose lock 2026-06-20: RPC rejects out-of-company properties,
  // but UI shouldn't offer one it'll then reject).
  async function refetchGuestAuths() {
    if (properties.length === 0) return
    const propertyList = properties.map(p => p.name)
    const list = await fetchActiveGuestAuths(supabase, { propertyList })
    setGuestAuths(list)
  }

  async function checkGuestAuthOverlap(): Promise<GuestAuth | null> {
    if (!newGuestAuth.property || !newGuestAuth.plate || !newGuestAuth.start_date || !newGuestAuth.end_date) return null
    const overlap = await findOverlappingActiveAuth(supabase, {
      plate: newGuestAuth.plate,
      property: newGuestAuth.property,
      startDate: newGuestAuth.start_date,
      endDate: newGuestAuth.end_date,
    })
    setGuestAuthOverlapWarning(overlap)
    return overlap
  }

  async function submitGuestAuth() {
    setGuestAuthError('')
    setGuestAuthSubmitting(true)
    try {
      if (!newGuestAuth.property) { setGuestAuthError('Property required'); return }
      if (!newGuestAuth.guest_name.trim()) { setGuestAuthError('Guest name required'); return }
      const normalized = normalizePlate(newGuestAuth.plate)
      if (!normalized) { setGuestAuthError('Plate required'); return }
      if (newGuestAuth.visiting_type === 'resident' && !newGuestAuth.visiting_unit.trim()) {
        setGuestAuthError('Visiting unit required for resident-guest authorization'); return
      }
      if (newGuestAuth.visiting_type === 'non_resident' && !newGuestAuth.non_resident_reason.trim()) {
        setGuestAuthError('Reason required for non-resident authorization'); return
      }
      if (!newGuestAuth.start_date || !newGuestAuth.end_date) { setGuestAuthError('Start and end dates required'); return }
      if (newGuestAuth.end_date < newGuestAuth.start_date) { setGuestAuthError('End date must be on or after start date'); return }
      const span = daysUntilExpiry(newGuestAuth.end_date) - daysUntilExpiry(newGuestAuth.start_date) + 1
      if (span > GUEST_AUTH_MAX_DAYS) { setGuestAuthError(`Maximum ${GUEST_AUTH_MAX_DAYS} days per grant`); return }

      // Named params (Jose lock 2026-06-20).
      const { error } = await supabase.rpc('create_guest_authorization', {
        p_plate: normalized,
        p_state: newGuestAuth.state || 'TX',
        p_vehicle_make: newGuestAuth.make.trim() || null,
        p_vehicle_model: newGuestAuth.model.trim() || null,
        p_vehicle_color: newGuestAuth.color.trim() || null,
        p_guest_name: newGuestAuth.guest_name.trim(),
        p_visiting_unit: newGuestAuth.visiting_type === 'resident' ? newGuestAuth.visiting_unit.trim() : null,
        p_resident_email: newGuestAuth.visiting_type === 'resident' ? (newGuestAuth.resident_email.trim().toLowerCase() || null) : null,
        p_non_resident_reason: newGuestAuth.visiting_type === 'non_resident' ? newGuestAuth.non_resident_reason.trim() : null,
        p_property: newGuestAuth.property,
        p_start_date: newGuestAuth.start_date,
        p_end_date: newGuestAuth.end_date,
      })
      if (error) { setGuestAuthError(error.message); return }
      setNewGuestAuth({
        property: '', guest_name: '', plate: '', state: 'TX', make: '', model: '', color: '',
        visiting_type: 'resident', visiting_unit: '', resident_email: '', non_resident_reason: '',
        start_date: todayIso(), end_date: addDays(todayIso(), 14),
      })
      setGuestAuthOverlapWarning(null)
      setShowAddGuestAuth(false)
      await refetchGuestAuths()
    } finally {
      setGuestAuthSubmitting(false)
    }
  }

  async function submitRenewGuestAuth() {
    if (!renewGuestAuthTarget) return
    if (!renewDates.start_date || !renewDates.end_date) { setGuestAuthError('Both renewal dates required'); return }
    if (renewDates.end_date < renewDates.start_date) { setGuestAuthError('End must be on or after start'); return }
    const span = daysUntilExpiry(renewDates.end_date) - daysUntilExpiry(renewDates.start_date) + 1
    if (span > GUEST_AUTH_MAX_DAYS) { setGuestAuthError(`Maximum ${GUEST_AUTH_MAX_DAYS} days per renewal`); return }
    const { error } = await supabase.rpc('renew_guest_authorization', {
      p_source_id: renewGuestAuthTarget.id,
      p_new_start_date: renewDates.start_date,
      p_new_end_date: renewDates.end_date,
    })
    if (error) { setGuestAuthError(error.message); return }
    setRenewGuestAuthTarget(null)
    setRenewDates({ start_date: '', end_date: '' })
    setGuestAuthError('')
    await refetchGuestAuths()
  }

  async function submitRevokeGuestAuth() {
    if (!revokeGuestAuthTarget) return
    const { error } = await supabase.rpc('revoke_guest_authorization', {
      p_id: revokeGuestAuthTarget.id,
      p_reason: revokeReason.trim() || null,
    })
    if (error) { setGuestAuthError(error.message); return }
    setRevokeGuestAuthTarget(null)
    setRevokeReason('')
    setGuestAuthError('')
    await refetchGuestAuths()
  }

  // B214 commit 4: Q6 oversight report — chains with >= 2 renewals (i.e.,
  // 3+ grants total). Chain-aware via the guest_auth_long_chains view's
  // recursive renewed_from_id walk (Jose lock 2026-06-20: a normal renewal
  // creates one chain, not multiple overlapping grants — the view treats it
  // as one logical chain so legit renewals don't read as duplicates).
  //
  // Lazy: fires only when the manager actually expands the section. No
  // pre-fetch on tab activation (saves a query for the common case where
  // no one cares about renewal patterns on a given visit).
  async function loadLongChains() {
    setLongChainsLoading(true)
    try {
      const { data, error } = await supabase.from('guest_auth_long_chains').select('*')
      if (error) {
        console.error('[CA loadLongChains] failed', { error })
        setLongChains([])
        return
      }
      setLongChains(data || [])
      setLongChainsLoaded(true)
    } finally {
      setLongChainsLoading(false)
    }
  }

  // ── Spaces v1 commit 4 — property-form per-type pool helper ───────
  // Fires Promise.allSettled over the non-zero type counts. Builds the
  // results-modal payload (per-type status + count or error). NON-FATAL —
  // properties write has already succeeded; this is the secondary phase.
  // Idempotent (RPC skips existing labels), safe to retry the failed types.
  async function runSpacePoolGenerate(propertyName: string, retryTypes?: SpaceType[]) {
    setSpacePoolSubmitting(true)
    try {
      const typesToRun = (retryTypes ?? SPACE_TYPES).filter(t => {
        const v = parseInt(spacePoolCounts[t] || '0', 10)
        return Number.isFinite(v) && v > 0
      })
      // Parallel — N ≤ 6, no concurrency issue. Each generate_spaces_from_pool
      // call is atomic (its own transaction).
      const settled = await Promise.allSettled(typesToRun.map(t =>
        supabase.rpc('generate_spaces_from_pool', {
          p_property: propertyName,
          p_type: t,
          p_count: parseInt(spacePoolCounts[t] || '0', 10),
          p_label_prefix: null,
        }).then(({ data, error }) => ({ type: t, data, error }))
      ))
      // Build per-type results
      const results: Array<{ type: SpaceType; status: 'success'|'skipped'|'failed'; count?: number; error?: string }> = []
      // Include skipped (count=0) for all 6 types when not retrying — the
      // results modal shows the full picture, not just what was attempted.
      if (!retryTypes) {
        for (const t of SPACE_TYPES) {
          const v = parseInt(spacePoolCounts[t] || '0', 10)
          if (!Number.isFinite(v) || v <= 0) {
            results.push({ type: t, status: 'skipped' })
          }
        }
      }
      settled.forEach((r, idx) => {
        const t = typesToRun[idx]
        if (r.status === 'fulfilled') {
          if (r.value.error) {
            results.push({ type: t, status: 'failed', error: r.value.error.message })
          } else {
            results.push({ type: t, status: 'success', count: (r.value.data as number) ?? 0 })
          }
        } else {
          results.push({ type: t, status: 'failed', error: r.reason?.message ?? 'Unknown error' })
        }
      })
      setSpacePoolResults({ property: propertyName, results })
    } finally {
      setSpacePoolSubmitting(false)
    }
  }

  // ── Spaces v1 commit 4 — CA Spaces tab fetchers + 6 RPC submitters ──
  // Same shape as the manager Spaces tab handlers; parameterized by
  // caSelectedSpacesProperty (from the property selector dropdown).
  // Single-property view per Jose lock #1 (no cross-property aggregate).
  async function caRefetchSpacesDashboard() {
    if (!caSelectedSpacesProperty) return
    const dash = await fetchOccupancyDashboard(supabase, caSelectedSpacesProperty)
    setCaOccupancy(dash)
    const { count: flagged } = await supabase
      .from('spaces').select('*', { count: 'exact', head: true })
      .ilike('property', caSelectedSpacesProperty).not('migration_note', 'is', null)
    setCaFlaggedMigrationCount(flagged ?? 0)
  }

  // Returns fresh rows so callers use them directly instead of the
  // (stale-until-committed) state closure. See manager/page.tsx's
  // refetchSpacesList header for the Finding B v3 root-cause rationale.
  async function caRefetchSpacesList(): Promise<Space[]> {
    if (!caSelectedSpacesProperty) return []
    setCaSpacesListLoading(true)
    try {
      const { rows, totalCount } = await fetchSpacesList(supabase, caSelectedSpacesProperty, caSpacesFilters, caSpacesPage, caSpacesPageSize)
      setCaSpacesList(rows)
      setCaSpacesListTotal(totalCount)
      return rows
    } finally {
      setCaSpacesListLoading(false)
    }
  }

  async function caSubmitAddSingleSpace() {
    setCaSpacesError('')
    const { error } = await supabase.rpc('generate_spaces_from_pool', {
      p_property: caSelectedSpacesProperty, p_type: caAddForm.type, p_count: 1, p_label_prefix: null,
    })
    if (error) { setCaSpacesError(error.message); return }
    setCaTargetAdd(false); setCaAddForm({ type: 'carport' })
    await caRefetchSpacesDashboard(); await caRefetchSpacesList()
  }

  async function caSubmitAssignSpace() {
    if (!caTargetAssign) return
    setCaSpacesError('')
    const { error } = await supabase.rpc('assign_space', {
      p_space_id: caTargetAssign.id, p_resident_email: caAssignFormEmail,
    })
    if (error) { setCaSpacesError(error.message); return }
    setCaTargetAssign(null); setCaAssignFormEmail('')
    await caRefetchSpacesDashboard(); await caRefetchSpacesList()
  }

  // v1.1: caSubmitReassignSpace DROPPED. Manager UX = 2 explicit clicks
  // (per-resident free + assign). Same as the manager portal in commit 3.

  // v1.1: caSubmitFreeSpace gains optional p_resident_email routing.
  //   caFreeResidentEmail=null → whole-space free
  //   caFreeResidentEmail set  → per-resident remove
  // INVARIANT: never touches vehicles or residents.is_active.
  async function caSubmitFreeSpace() {
    if (!caTargetFree) return
    setCaSpacesError('')
    const { error } = await supabase.rpc('free_space', {
      p_space_id:       caTargetFree.id,
      p_reason:         'manual_free',
      p_resident_email: caFreeResidentEmail,
    })
    if (error) { setCaSpacesError(error.message); return }
    setCaTargetFree(null); setCaFreeResidentEmail(null)
    await caRefetchSpacesDashboard(); await caRefetchSpacesList()
  }

  async function caSubmitDecommissionSpace() {
    if (!caTargetDecommission) return
    setCaSpacesError('')
    const { error } = await supabase.rpc('decommission_space', {
      p_space_id: caTargetDecommission.id,
    })
    if (error) { setCaSpacesError(error.message); return }
    setCaTargetDecommission(null)
    await caRefetchSpacesDashboard(); await caRefetchSpacesList()
  }

  async function caSubmitEditMetadata() {
    if (!caTargetEdit) return
    setCaSpacesError('')
    const { error } = await supabase.rpc('update_space_metadata', {
      p_space_id: caTargetEdit.id,
      p_label: caEditForm.label,
      p_description: caEditForm.description || null,
      p_type: caEditForm.type,
      p_is_bundled: caEditForm.is_bundled,
      // 🟢 2026-08-29 Commit 1 — 6th arg mirrors manager path.
      p_monthly_fee: caEditForm.monthly_fee,
    })
    if (error) { setCaSpacesError(error.message); return }
    setCaTargetEdit(null)
    await caRefetchSpacesDashboard(); await caRefetchSpacesList()
  }

  // Phase 2a: standalone fetch for the Plan tab. Refreshes driver count
  // (so usage doesn't depend on whether the user visited Manage) and
  // computes per-property visitor-pass usage for the current calendar
  // month (PM-only signal, but the query is cheap on enforcement too).
  async function loadPlanData() {
    if (!role?.company) return
    setPlanLoading(true)
    // Drivers — same query as fetchCompanyDrivers, decoupled so the Plan
    // tab works even if Manage was never opened.
    const { data: drvData, error: drvErr } = await supabase.from('drivers').select('*')
      .ilike('company', role.company).order('name')
    if (drvErr) {
      console.error('[CA loadPlanData drivers] failed', { company: role.company, error: drvErr })
    }
    setCompanyDrivers(drvData || [])
    // Visitor passes this calendar month, scoped to the company's
    // properties. Aggregated client-side into a property-name → count map.
    const propNames = (properties || []).map(p => p.name).filter(Boolean)
    if (propNames.length > 0) {
      const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString()
      // `.in('property', propNames)` over every property is a
      // company-wide read wearing a property filter: 539 rows this
      // month for A1, 54% of the cap, and it grows with the portfolio.
      const planPassRead = await pageAll<{ property: string }>((from, to) =>
        supabase.from('visitor_passes')
          .select('property', { count: 'exact' })
          .in('property', propNames)
          .gte('created_at', monthStart)
          .range(from, to))
      const passData = planPassRead.error || planPassRead.incomplete ? null : planPassRead.rows
      if (passData === null) {
        console.error('[CA loadPlanData passes] not complete', {
          company: role.company, rows: planPassRead.rows.length,
          expected: planPassRead.expected, error: planPassRead.error,
        })
      }
      if (passData === null) {
        // 🔴 NOT ZEROES. `passData || []` would have left every property
        // reading "0 this month", which is a specific and wrong claim
        // about the operator's own usage rather than a missing number.
        setVisitorPassesThisMonth(null)
      } else {
        const counts: Record<string, number> = {}
        for (const p of propNames) counts[p] = 0
        for (const row of passData) {
          const key = String(row.property || '')
          if (key in counts) counts[key]++
        }
        setVisitorPassesThisMonth(counts)
      }
    } else {
      setVisitorPassesThisMonth({})
    }

    // CA CRM Slice 1: approved-permit count for the Plan strip (PM-track
    // only). Same predicate as countActiveRecords() at
    // stripe-mutations.ts:207-210 so the CA surface matches the meter's
    // input. Not billing-framed here (see [[feedback_billing_is_subscriber_only]]:
    // metered/billed phrasing owned by Slice 7 Part B; this tile just
    // shows the operational count with an "Approved permits" label).
    if (propNames.length > 0) {
      const { count } = await supabase.from('vehicles')
        .select('id', { count: 'exact', head: true })
        .in('property', propNames)
        .eq('status', 'active')
        .eq('is_active', true)
      setApprovedPermitCount(count ?? 0)
    } else {
      setApprovedPermitCount(0)
    }
    setPlanLoading(false)
  }

  async function fetchAllFacilitiesManage() {
    // B154 — defensive .eq('company', ...) alongside company-scoped RLS.
    // Manage > Storage tab — CA's own company's facilities only.
    // Slice 0 (2026-07-05): dropped is_active=true so deactivated
    // facilities stay visible to CA for review/reactivate. Active/Inactive
    // pill in the render distinguishes state. The is_active guard for
    // downstream pickers (driver tow-ticket + violation form) lives at
    // their fetch sites (driver/page.tsx:248) — CA visibility does not
    // affect enforcement selection.
    const { data, error } = await supabase
      .from('storage_facilities')
      .select('*')
      .ilike('company', role?.company ?? '')
      .order('name')
    if (error) {
      console.error('[CA fetchAllFacilitiesManage] failed', { company: role?.company, error })
      setAllFacilities([])
      return
    }
    setAllFacilities(data || [])
  }

  async function reloadProperties() {
    const { data, error } = await supabase.from('properties').select('*').ilike('company', role?.company || '').order('name')
    if (error) {
      console.error('[CA reloadProperties] failed', { company: role?.company, error })
      setProperties([])
      return
    }
    setProperties(data || [])
  }

  // B165 — open the forced-upgrade modal at a cap-hit moment. Pre-fills
  // the next within-track tier; if customer's already at the top tier,
  // shows the legacy "limit reached" message instead (no upgrade path).
  function offerForcedUpgrade(triggerReason: string, retry: () => void): boolean {
    const ctx = getCompanyContext()
    const currentTier = (ctx.tier || '').toLowerCase()
    const currentTrack = (ctx.tier_type === 'pm' ? 'property_management' : ctx.tier_type) as 'enforcement' | 'property_management'
    const nextTier = nextWithinTrackTier(currentTier, currentTrack)
    const companyId = getCachedCompanyId()
    if (!nextTier || !companyId) return false
    setTierUpgradeCtx({
      companyId,
      currentTier,
      targetTier: nextTier,
      targetTrack: currentTrack,
      triggerReason,
    })
    setPendingTierUpgradeRetry(() => retry)
    return true
  }

  async function saveProperty() {
    // Fix 1 (2026-07-15) — trim property name at source. Belt-and-suspenders
    // with DB trigger trg_properties_name_trim (which is the durable guard);
    // client trim gives immediate UX feedback and matches what will actually
    // land in the DB. Trim once, then use trimmedName everywhere below so
    // display collateral (confirm dialog, audit, spaces pool) matches the
    // stored value.
    const trimmedName = (newProperty.name || '').trim()
    if (!trimmedName) { setPropMsgKind('error'); setPropMsg('Property name is required'); return }
    const nameErr = nameMetacharError(trimmedName, 'property')
    if (nameErr) { setPropMsg(nameErr); return }
    const ctx = getCompanyContext()
    const activeCount = properties.filter(p => p.is_active).length
    // 🔴 The ceiling comes from the SERVER, not tier-config. Config says
    // -1 for enforcement_only and legacy; the DB caps them at 50 since
    // 2026-10-02, and an account with a proposal-code override (A1: -1)
    // must stay uncapped here too. Asking the server is the only answer
    // that cannot disagree with the trigger.
    //
    // null = could not resolve → do NOT block. The database is still
    // enforcing, and refusing a legitimate customer because a lookup
    // failed is the worse error.
    const effLimit = await getEffectivePropertyLimit(role?.company || '')
    if (!limitIsUnlimited(effLimit) && activeCount >= (effLimit as number)) {
      // Friendly, and it names the actual next step. A raw cap error
      // from the trigger would reach the user otherwise — the thing the
      // server-side check exists to prevent them seeing.
      setPropMsgKind('error')
      // 🔴 Shared with the trigger-translation below and with
      // togglePropertyActive. This layer fires FIRST, so when it said
      // "Elite" to a PM Starter subscriber that was the only message
      // they ever saw — the correct upgrade copy sat in a branch
      // downstream of it. See app/lib/property-cap-message.ts.
      setPropMsg(propertyCapMessage(ctx.tier, effLimit as number, 'add'))
      return
    }
    // 2026-07-02 (per-screen polish #3) — billing-impact notice
    // before the INSERT commits. CA is the subscriber; no approval
    // step, just informational so a CA understands their next
    // invoice will reflect the new property. Tier-conditional copy:
    // legacy shows "custom rate applies" since per-property $ is
    // negotiated per proposal-code.
    // 2026-09-04 fail-closed default (was silent fall-through to
    // legacy copy — pm_starter would have inherited Legacy's
    // "negotiated contract" messaging on a $149 flat subscription).
    // Explicit per-tier branches + named-tier default.
    const perPropCopy =
      ctx.tier === 'pm_starter'         ? 'no per-property fee — usage is metered as approved permits (first 500/mo included, then $1.25 each)'
      : ctx.tier === 'pm_only'          ? '$20/mo per property (PM-Only base)'
      : ctx.tier === 'enforcement_only' ? '$15/mo per property (Enforcement-Only base)'
      : ctx.tier === 'legacy'           ? 'the custom per-property rate on your negotiated contract'
      : /* fail-closed */                 `an unrecognised plan (${ctx.tier}). Please contact support before adding a property.`
    if (!window.confirm(`Adding "${trimmedName}" will change your bill: ${perPropCopy}.\n\nContinue?`)) {
      setPropMsg('')
      return
    }
    setPropMsg('')
    const { data, error: insErr } = await supabase.from('properties').insert([{
      // Fix 1 (2026-07-15) — trimmedName used at write. DB trigger
      // trg_properties_name_trim is the guard; this is defense-in-depth.
      name: trimmedName, address: newProperty.address || null,
      city: newProperty.city || null, state: newProperty.state || null,
      zip: newProperty.zip || null,
      visitor_capacity: newProperty.visitor_capacity ? parseInt(newProperty.visitor_capacity) : null,
      // Blank → NULL → unlimited (enforce_visitor_pass_limit returns
      // early on NULL). parseInt guards a non-numeric paste; a NaN would
      // otherwise reach the column as null anyway, but silently.
      visitor_pass_limit: newProperty.visitor_pass_limit && Number.isFinite(parseInt(newProperty.visitor_pass_limit))
        ? parseInt(newProperty.visitor_pass_limit)
        : null,
      pm_name: newProperty.pm_name || null, pm_phone: newProperty.pm_phone || null,
      pm_email: newProperty.pm_email || null, company: role?.company, is_active: true,
      // B51a: optional auth fields at create time. PDF upload deferred to Edit form.
      authorization_expiration_date: newProperty.authorization_expiration_date || null,
      authorization_notes: newProperty.authorization_notes || null,
    }]).select().single()
    if (insErr) {
      // A3 UNIQUE INDEX properties_company_name_ci_unique fires 23505
      // when (lower(trim(company)), lower(trim(name))) collides. Friendly
      // message names the collision + the normalization so the CA
      // understands why a "different" name matched.
      if (insErr.code === '23505' && (insErr.message || '').includes('properties_company_name_ci_unique')) {
        setPropMsg(`A property named "${trimmedName}" already exists at "${role?.company || 'your company'}". Names are compared without case or spacing differences.`)
        return
      }
      // 🔴 2026-09-04 (Mateo Sep 4 §1 fix b) — Cap Commit B's
      // enforce_property_limit trigger raises with sqlstate P0001 and
      // message "Property limit exceeded: tier allows N active
      // properties for X". Sep 4 rehearsal surfaced the raw engineer-
      // facing text to a paying subscriber. Translate to tier-aware
      // friendly copy that names the upgrade path.
      //
      // Discriminator: sqlstate P0001 alone is Postgres's generic
      // raise_exception errcode (shared with any custom RAISE without
      // ERRCODE), so match sqlstate + MESSAGE_TEXT phrase (same
      // discipline as feedback_sqlstate_42501_shared_across_causes).
      //
      // Downstream-only fix: catches every path to this error (the
      // form-state race, stale count, direct API call, whatever the
      // UI-side atLimit check missed). The pre-flight friendly copy
      // at L1516 stays as the fast path when atLimit is caught early.
      const rawMsg = insErr.message || ''
      if (insErr.code === 'P0001' && rawMsg.includes('Property limit exceeded')) {
        // Preserve raw message in console for diagnosis — the surfaced
        // copy is the only thing that changes.
        console.warn('[property-cap] enforce_property_limit rejected INSERT — raw:', rawMsg)
        setPropMsg(propertyCapMessage(ctx.tier, effLimit as number | null, 'add'))
        return
      }
      setPropMsg('Error: ' + insErr.message)
      return
    }
    await auditLog('create_property', 'properties', data.id, { name: trimmedName, company: role?.company })

    // B147 3b — sync to Stripe AFTER DB write succeeds. Non-throwing per
    // helper contract; UX path is uninterrupted regardless of outcome.
    // Helper handles all skip cases (no-sub, send_invoice, etc); silent
    // on success / expected-skip actions.
    const companyIdForSync = getCachedCompanyId()
    if (companyIdForSync === null) {
      console.warn('[B147-sync-skipped-no-companyid]', { site: 'saveProperty', propertyId: data.id })
    } else {
      const r = await callSyncOnAdd(companyIdForSync,'property')
      if (!r.ok) console.warn('[B147-sync-failed]', { site: 'saveProperty', companyId: companyIdForSync, propertyId: data.id, reason: r.reason })
    }

    setPropMsgKind('success'); setPropMsg('Property added!')
    setNewProperty({ name: '', address: '', city: '', state: '', zip: '', visitor_capacity: '', visitor_pass_limit: '', pm_name: '', pm_phone: '', pm_email: '', authorization_expiration_date: '', authorization_notes: '' })
    setShowAddProperty(false)
    await reloadProperties()

    // ── Driver assignment step ─────────────────────────────────────
    // Opened only when the company HAS active drivers. A dialog listing
    // nothing is a step the CA has to dismiss for no reason, and
    // "assign drivers" with an empty list reads like a broken screen
    // rather than like "you have no drivers yet".
    // Deliberately AFTER reloadProperties(): the property exists and is
    // visible regardless of what happens next. Nothing below this line
    // can fail in a way that loses the property.
    await fetchCompanyDrivers()
    setAssignChecked(new Set())
    setAssignMsg('')
    setAssignStep({ property: trimmedName })
    // Logged deliberately: when the step does not appear, this line
    // distinguishes "never reached" from "reached with an empty list"
    // without a rebuild. The 2026-09-16 failure was the former and the
    // console was silent on it.
    console.info('[assign-step] opened', {
      property: trimmedName,
      company: role?.company,
      drivers_loaded: companyDrivers.length,
    })

    // Spaces v1 commit 4 — fire per-type space pool generation if any
    // non-zero counts were entered. Promise.allSettled inside the helper
    // surfaces per-type results in a modal. Property is already saved;
    // pool generation is the secondary phase (non-fatal if any type fails).
    const anyPoolCount = SPACE_TYPES.some(t => parseInt(spacePoolCounts[t] || '0', 10) > 0)
    if (anyPoolCount) {
      // Fix 1 (2026-07-15) — trimmedName so spaces.property inherits clean.
      // DB trigger trg_spaces_property_trim is the guard; still trim at call.
      await runSpacePoolGenerate(trimmedName)
      setSpacePoolCounts({ regular: '', carport: '', garage: '', covered: '', handicap: '', employee: '' })
    }
  }

  // ── Assign the just-created property to the checked drivers ──────
  // 🔴 ADDITIVE ONLY — see app/lib/driver-property-assign.ts. Every
  // array semantic lives there so it can be proven element-wise
  // without a database; this function is UI only.
  async function runDriverAssignment() {
    if (!assignStep) return
    setAssignBusy(true)
    setAssignMsg('')
    const ids = Array.from(assignChecked)
    const namesById: Record<string, string> = {}
    for (const d of companyDrivers) namesById[String(d.id)] = String(d.name ?? d.email ?? d.id)

    const summary = await assignPropertyToDrivers(supabase, {
      property: assignStep.property,
      driverIds: ids,
      driverNamesById: namesById,
    })

    await auditLog('assign_property_to_drivers', 'drivers', assignStep.property, {
      property: assignStep.property,
      requested: summary.requested,
      added: summary.added,
      already_had_it: summary.already_had_it,
      failed: summary.failed,
      // Per-driver before/after arrays. On a table where the array IS
      // the driver's entire scope, "what did this change" must be
      // answerable later without reconstructing it from two snapshots
      // that no longer exist.
      outcomes: summary.outcomes,
    })

    setAssignBusy(false)

    if (summary.failed > 0) {
      // Partial outcomes are reported as partial. The property is
      // already saved and the successful appends already landed —
      // saying "failed" would send the CA to re-run and re-append.
      console.error('[assign-property-to-drivers] partial', summary.outcomes.filter(o => o.result === 'failed'))
      setAssignMsg(
        `${summary.added} driver${summary.added === 1 ? '' : 's'} assigned. ` +
        `${summary.failed} could not be updated — open Drivers and add "${assignStep.property}" to them directly.`,
      )
      await fetchCompanyDrivers()
      return
    }

    setAssignStep(null)
    setPropMsgKind('success')
    setPropMsg(
      summary.added === 0
        ? 'Property added. No driver assignments changed.'
        : `Property added and assigned to ${summary.added} driver${summary.added === 1 ? '' : 's'}.`,
    )
    await fetchCompanyDrivers()
  }


  // ── Driver assignment step (2026-09-16) ──────────────────────────
  // 🔴 A RENDER FUNCTION, CALLED FROM BOTH properties branches.
  // The first version was inlined in the `!CA_CRM_REDESIGN` block —
  // and CA_CRM_REDESIGN is `true` (page.tsx:73), so it mounted in the
  // DEAD branch and never rendered. Jose added three properties to
  // Test-LEGACY, a company with two active drivers, and saw no step.
  //
  // The diagnosis cost more than the bug: the reported symptom was "no
  // panel", the obvious suspects were the drivers query, the company
  // filter and is_active — and all three were fine. Nothing was wrong
  // downstream of a component that was never mounted.
  //
  // Called from both branches so a flag flip cannot silently drop it
  // again. Duplicating the markup would have been the other option and
  // is how the two copies drift.
  //
  // ── 🔴 NEVER RENDER NOTHING ──────────────────────────────────────
  // The first version returned null when the active-driver list was
  // empty, reasoning that an empty "assign drivers" list reads as a
  // broken screen. That guard then MASKED this bug: a query returning
  // empty and a company with no drivers were indistinguishable at the
  // render — same blank space, no error, no console line. Absence
  // produced as the success signal, in the UI layer this time.
  // Every state is now explicit and visible.
  function renderAssignDriversPanel() {
    if (!assignStep || !isCA) return null
    const active = companyDrivers.filter(d => d.is_active)
    const allChecked = assignChecked.size === active.length && active.length > 0
    const shell = (children: React.ReactNode) => (
      <div style={{ background:'#0d1520', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
        <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 4px' }}>
          Which drivers will patrol {assignStep.property}?
        </p>
        {children}
      </div>
    )

    // Driver fetch failed — say so, and log it. Distinct from "none".
    if (assignDriversError) {
      return shell(
        <>
          <p style={{ color:'#f44336', fontSize:'12px', margin:'8px 0 0', lineHeight:1.6 }}>
            Could not load your drivers, so assignment is unavailable right now. The property was created — assign from each driver&apos;s profile, or reload and try again.
          </p>
          <button onClick={() => { setAssignStep(null); setAssignMsg('') }}
            style={{ marginTop:'10px', padding:'10px 14px', background:'transparent', color:'#888', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer' }}>
            Close
          </button>
        </>,
      )
    }

    // Genuinely no active drivers — a real, nameable state, not a blank.
    if (active.length === 0) {
      return shell(
        <>
          <p style={{ color:'#888', fontSize:'12px', margin:'8px 0 0', lineHeight:1.6 }}>
            No active drivers to assign. You can assign this property from each driver&apos;s profile once you add one.
          </p>
          <button onClick={() => { setAssignStep(null); setAssignMsg('') }}
            style={{ marginTop:'10px', padding:'10px 14px', background:'transparent', color:'#888', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer' }}>
            Close
          </button>
        </>,
      )
    }

    return shell(
      <>
        <p style={{ color:'#888', fontSize:'11px', margin:'0 0 12px', lineHeight:1.6 }}>
          Checking a driver adds this property to the ones they already patrol. Nothing they already have is changed.
        </p>

        <div style={{ maxHeight:'240px', overflowY:'auto', marginBottom:'12px' }}>
          {/* Mirrors the ADD-DRIVER property picker (~7722): same Select
              All master checkbox, same row markup, starting UNCHECKED. */}
          <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'4px' }}>
            <input type="checkbox"
              checked={allChecked}
              onChange={e => setAssignChecked(e.target.checked ? new Set(active.map(d => String(d.id))) : new Set())}
              style={{ width:'16px', height:'16px', accentColor:'#C9A227' }} />
            <span style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold' }}>Select All</span>
          </label>
          {active.map(d => (
            <label key={d.id} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer' }}>
              <input type="checkbox"
                checked={assignChecked.has(String(d.id))}
                onChange={e => {
                  const next = new Set(assignChecked)
                  if (e.target.checked) next.add(String(d.id)); else next.delete(String(d.id))
                  setAssignChecked(next)
                }}
                style={{ width:'16px', height:'16px', accentColor:'#C9A227' }} />
              {/* d.name is nullable on drivers — a row with a null name
                  must still be selectable and identifiable, not a blank
                  label. Falls back to the email, then the id. */}
              <span style={{ color:'white', fontSize:'12px' }}>{d.name || d.email || `Driver #${d.id}`}</span>
              <span style={{ color:'#555', fontSize:'11px' }}>
                {(d.assigned_properties || []).length} propert{(d.assigned_properties || []).length === 1 ? 'y' : 'ies'}
              </span>
            </label>
          ))}
        </div>

        {assignMsg && (
          <p style={{ color:'#C9A227', fontSize:'12px', lineHeight:1.6, margin:'0 0 10px' }}>{assignMsg}</p>
        )}

        <div style={{ display:'flex', gap:'8px', flexWrap:'wrap' }}>
          <button
            onClick={runDriverAssignment}
            disabled={assignBusy || assignChecked.size === 0}
            style={{ flex:'1 1 160px', padding:'12px', background: (assignBusy || assignChecked.size === 0) ? '#555' : '#C9A227', color: (assignBusy || assignChecked.size === 0) ? '#888' : '#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: (assignBusy || assignChecked.size === 0) ? 'not-allowed' : 'pointer' }}>
            {assignBusy ? 'Assigning…' : `Assign selected${assignChecked.size > 0 ? ` (${assignChecked.size})` : ''}`}
          </button>
          <button
            onClick={() => { setAssignStep(null); setAssignChecked(new Set()); setAssignMsg('') }}
            disabled={assignBusy}
            style={{ flex:'1 1 120px', padding:'12px', background:'transparent', color:'#888', fontWeight:'bold', fontSize:'13px', border:'1px solid #3a4055', borderRadius:'8px', cursor: assignBusy ? 'not-allowed' : 'pointer' }}>
            Skip for now
          </button>
        </div>
        <p style={{ color:'#555', fontSize:'11px', margin:'8px 0 0', lineHeight:1.6 }}>
          You can assign drivers later from each driver&apos;s profile.
        </p>
      </>,
    )
  }

  async function updateProperty() {
    if (!editingProperty) return
    setPropMsg('')
    // 🔴 parking_tags_enabled / printable_visitor_passes_enabled are
    // stripped here, not merely absent from the form. editingProperty is
    // built with { ...selected }, so the loaded row carries them, and
    // this spread would send them in a direct UPDATE — succeeding for a
    // CA while skipping the audit row that records the prior value.
    // set_property_feature_switch is the only write path; the Physical
    // passes panel above is what calls it.
    const {
      id, company, created_at,
      parking_tags_enabled: _ptIgnored,
      printable_visitor_passes_enabled: _pvpIgnored,
      ...fields
    } = editingProperty
    // B51a: normalize empty strings to null for the auth fields so DATE
    // doesn't choke on '' and notes don't store empty strings as data.
    // Fix 1 (2026-07-15): trim name at source too — DB trigger
    // trg_properties_name_trim will also strip it, but trimming here
    // keeps the returned/audited value consistent with what will land.
    const normalizedFields: Record<string, any> = {
      ...fields,
      name: typeof fields.name === 'string' ? fields.name.trim() : fields.name,
      visitor_capacity: fields.visitor_capacity ? parseInt(fields.visitor_capacity) : null,
      visitor_pass_limit: fields.visitor_pass_limit !== '' && fields.visitor_pass_limit != null && Number.isFinite(parseInt(String(fields.visitor_pass_limit)))
        ? parseInt(String(fields.visitor_pass_limit))
        : null,
      authorization_expiration_date: fields.authorization_expiration_date || null,
      authorization_notes: fields.authorization_notes || null,
    }
    if (typeof normalizedFields.name === 'string') {
      const nameErr = nameMetacharError(normalizedFields.name, 'property')
      if (nameErr) { setPropMsg(nameErr); return }
    }

    // Rename-lock (2026-07-16, count-based) — for non-admin: if there
    // are ANY user assignments referencing this property (count>0),
    // drop `name` from the update payload. At count=0 (fresh-typo case)
    // OR count still-fetching (null), let name flow — the DB trigger
    // trg_properties_name_block_rename is the ground-truth guard and
    // will re-run the count server-side. Belt-and-suspenders shape.
    // See migrations/20260715_property_name_block_rename.sql header.
    const isAdmin = role?.role === 'admin'
    const refCount = editingPropertyRefCount
    const clientNameLocked = !isAdmin && refCount !== null && refCount > 0
    if (clientNameLocked) {
      delete normalizedFields.name
    }
    // ── 🔴 STALE-WRITE GUARD ON visitor_pass_limit ─────────────────
    // This form writes a FULL object: `...fields` comes from a
    // select('*') row, so EVERY column is in the payload whether or not
    // the CA touched it. That already included visitor_pass_limit
    // BEFORE this form had an input for it — so a CA opening the panel,
    // changing an address and saving would write back whatever the
    // limit was WHEN THE FORM LOADED.
    //
    // The damage: a manager sets a limit through savePassLimit() while
    // a CA has the edit panel open. The CA saves an unrelated field.
    // The manager's limit silently reverts, the audit row says the CA
    // changed it, and nobody finds out until a pass that should have
    // been refused goes through. Nobody intended any of it.
    //
    // So the field ships ONLY when the CA actually moved it. Same
    // carve-out shape the rename-lock uses above (delete
    // normalizedFields.name), for the same reason: the danger is the
    // write nobody meant to make.
    //
    // Adding the input did not create this risk — it made an existing
    // one visible and controllable.
    const passLimitNow = normalizedFields.visitor_pass_limit == null ? '' : String(normalizedFields.visitor_pass_limit)
    const passLimitTouched = passLimitNow !== editingPassLimitOriginal
    if (!passLimitTouched) {
      delete normalizedFields.visitor_pass_limit
    }

    const { error: updErr } = await supabase.from('properties').update(normalizedFields).eq('id', id)
    if (updErr) { setPropMsg('Error: ' + updErr.message); return }

    // Audited under the SAME action as the manager's savePassLimit() —
    // a CA and a manager changing one setting should read as one
    // history, not two. Only fires when the value actually moved.
    if (passLimitTouched) {
      await auditLog('SET_PASS_LIMIT', 'properties', String(id), {
        visitor_pass_limit: normalizedFields.visitor_pass_limit,
        previous: editingPassLimitOriginal === '' ? null : parseInt(editingPassLimitOriginal),
        property: normalizedFields.name ?? (properties.find(p => p.id === id) as any)?.name ?? null,
        changed_by_role: 'company_admin',
      })
      setEditingPassLimitOriginal(passLimitNow)
    }

    // B51a granular audit: detect auth-field changes against the pre-edit
    // cached state in `properties` and emit per-field actions. Other changes
    // continue to emit the existing 'update_property' action.
    const oldProp = properties.find(p => p.id === id) as any
    const oldExpiration = oldProp?.authorization_expiration_date ?? null
    const newExpiration = normalizedFields.authorization_expiration_date ?? null
    const oldNotes = oldProp?.authorization_notes ?? null
    const newNotes = normalizedFields.authorization_notes ?? null
    // PDF column is mutated by uploadAuthPdf / removeAuthPdf / replaceAuthPdf
    // directly, not through this form — no PDF diff to log here.

    const nonAuthFields: Record<string, any> = { ...normalizedFields }
    delete nonAuthFields.authorization_expiration_date
    delete nonAuthFields.authorization_notes
    delete nonAuthFields.authorization_pdf_path
    // Compare any non-auth field against old to decide whether to log update_property.
    const nonAuthChanged = Object.keys(nonAuthFields).some(k => (oldProp?.[k] ?? null) !== (nonAuthFields[k] ?? null))
    if (nonAuthChanged) {
      await auditLog('update_property', 'properties', String(id), nonAuthFields)
    }
    if (oldExpiration !== newExpiration) {
      await auditLog('update_authorization_expiration', 'properties', String(id), { old_date: oldExpiration, new_date: newExpiration })
    }
    if (oldNotes !== newNotes) {
      // Per B51a decision 2: log only "changed: true" — never capture
      // notes content, length, or any content-shape metadata.
      await auditLog('update_authorization_notes', 'properties', String(id), { changed: true })
    }

    setPropMsgKind('success'); setPropMsg('Property updated!')
    // Fix 1 (2026-07-15) — capture the TRIMMED name so pool gen sees clean.
    const editedPropertyName = (editingProperty.name || '').trim()
    setEditingProperty(null)
    await reloadProperties()

    // Spaces v1 commit 4 — same per-type pool generation as create path.
    // Additive (RPC skips existing labels per Jose lock #3). If CA entered
    // 50 carports on a property already at 30, the RPC generates CP-31..CP-80
    // (50 new). Lowered counts no-op silently. NO decrement path; removal
    // is per-space decommission via the Spaces tab.
    const anyPoolCount = SPACE_TYPES.some(t => parseInt(spacePoolCounts[t] || '0', 10) > 0)
    if (anyPoolCount) {
      await runSpacePoolGenerate(editedPropertyName)
      setSpacePoolCounts({ regular: '', carport: '', garage: '', covered: '', handicap: '', employee: '' })
    }
  }

  // B51a: standalone PDF handlers. Each does its own DB UPDATE + audit log,
  // independent of the Save Changes flow. Eager-write model means orphan
  // bucket files possible if user cancels mid-flow — accepted for MVP; the
  // file lives in storage but properties.authorization_pdf_path is what the
  // app considers authoritative. Phase 2 storage cleanup cron (B26) will
  // sweep orphans if/when it ships.
  async function uploadAuthPdf(propertyId: number, file: File, replaceOldPath: string | null = null) {
    if (file.size > 10 * 1024 * 1024) { setPropMsg('PDF exceeds 10MB limit'); return }
    if (file.type !== 'application/pdf') { setPropMsg('Only PDF files accepted'); return }
    const path = `${propertyId}/${Date.now()}.pdf`
    const { error: upErr } = await supabase.storage
      .from('property-authorizations')
      .upload(path, file, { contentType: 'application/pdf' })
    if (upErr) { setPropMsg('Upload failed: ' + upErr.message); return }
    const { error: updErr } = await supabase.from('properties').update({ authorization_pdf_path: path }).eq('id', propertyId)
    if (updErr) { setPropMsg('Update failed: ' + updErr.message); return }
    if (replaceOldPath) {
      await auditLog('replace_authorization_pdf', 'properties', String(propertyId), { old_path: replaceOldPath, new_path: path, filename: file.name, file_size: file.size })
    } else {
      await auditLog('upload_authorization_pdf', 'properties', String(propertyId), { path, filename: file.name, file_size: file.size })
    }
    // Reflect locally so the edit form re-renders with the new path.
    setEditingProperty((p: any) => p && p.id === propertyId ? { ...p, authorization_pdf_path: path } : p)
    await reloadProperties()
    setPropMsg(replaceOldPath ? 'PDF replaced.' : 'PDF uploaded.')
  }

  async function removeAuthPdf(propertyId: number, oldPath: string) {
    if (!confirm('Remove the authorization PDF? The file stays in storage for audit retention, but the property no longer references it.')) return
    const { error } = await supabase.from('properties').update({ authorization_pdf_path: null }).eq('id', propertyId)
    if (error) { setPropMsg('Remove failed: ' + error.message); return }
    await auditLog('remove_authorization_pdf', 'properties', String(propertyId), { old_path: oldPath })
    setEditingProperty((p: any) => p && p.id === propertyId ? { ...p, authorization_pdf_path: null } : p)
    await reloadProperties()
    setPropMsgKind('success'); setPropMsg('PDF removed.')
  }

  async function viewAuthPdf(propertyId: number) {
    const res = await fetch(`/api/properties/${propertyId}/authorization-pdf-url`)
    if (!res.ok) {
      const json = await res.json().catch(() => ({}))
      alert('Could not load PDF: ' + (json.error || res.statusText))
      return
    }
    const { url } = await res.json()
    window.open(url, '_blank')
  }

  // 2026-08-20 house-rules arc Commit 4 — open the CA read-only
  // modal + fetch history on demand. History is scoped to this
  // property; RLS on property_house_rules_versions restricts to
  // the CA's own company (migration 20260820_property_house_rules_v1
  // §PART 3). Rows come back newest-first.
  //
  // Opens the modal immediately with current text (already on the
  // property row from the CRM properties fetch); fires the history
  // fetch async. History displays with a loading indicator until it
  // lands, so the CA gets the current text without waiting.
  async function caOpenHouseRulesModal(property: any) {
    setCaHouseRulesModalProperty(property)
    setCaHouseRulesHistory(null)   // clear previous
    setCaHouseRulesHistoryLoading(true)
    try {
      const { data } = await supabase
        .from('property_house_rules_versions')
        .select('version, text, effective_date, created_at, created_by_email')
        .eq('property_id', property.id)
        .order('version', { ascending: false })
      setCaHouseRulesHistory((data ?? []) as any)
    } finally {
      setCaHouseRulesHistoryLoading(false)
    }
  }

  function caCloseHouseRulesModal() {
    setCaHouseRulesModalProperty(null)
    setCaHouseRulesHistory(null)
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

  async function togglePropertyActive(prop: any) {
    const wasActive = prop.is_active

    // Deactivate-guard Option A (2026-07-16) — force-confirm on the CA
    // path. Same shared helper as admin/toggleProperty; closes the
    // divergent-paths bypass. Only fires on the active→inactive
    // transition; reactivation goes through the tier-gate below.
    if (wasActive) {
      const confirmed = await promptDeactivatePropertyConfirm({
        supabase,
        propertyName: prop.name,
        company: prop.company || role?.company || '',
      })
      if (!confirmed) return
    }

    // B147 3b — tier-gate reactivation symmetrically with saveProperty.
    // Without this gate, a customer at cap could reactivate a
    // deactivated unit to push active count over cap, then syncOnAdd
    // would charge for the over-cap unit. The cap is the UI's source
    // of truth; syncOnAdd trusts it was enforced before the DB write.
    if (!wasActive) {
      const ctx = getCompanyContext()
      const currentActiveCount = properties.filter(p => p.is_active).length
      // Same server-resolved ceiling as the add path. REACTIVATION is
      // capped too — the trigger's Commit C branch fires on a
      // false→true flip, so a client that only guarded the add path
      // would let someone reactivate into a raw cap error.
      const effLimit = await getEffectivePropertyLimit(role?.company || '')
      if (!limitIsUnlimited(effLimit) && currentActiveCount >= (effLimit as number)) {
        setPropMsgKind('error')
        setPropMsg(propertyCapMessage(ctx.tier, effLimit as number, 'reactivate'))
        return
      }
    }

    const { error: updErr } = await supabase.from('properties').update({ is_active: !wasActive }).eq('id', prop.id)
    if (updErr) { setPropMsg('Error: ' + updErr.message); return }
    await auditLog(wasActive ? 'deactivate_property' : 'activate_property', 'properties', prop.id, { is_active: !wasActive })

    // B147 3b — sync ONLY on reactivation (false→true). Deactivation
    // defers to renewal trim per locked decision; no Stripe call on
    // toggle-off. Reactivation within prepaid floor returns
    // 'noop_within_floor' from the helper (reactivation-by-construction).
    if (!wasActive) {
      const companyIdForSync = getCachedCompanyId()
      if (companyIdForSync === null) {
        console.warn('[B147-sync-skipped-no-companyid]', { site: 'togglePropertyActive', propertyId: prop.id })
      } else {
        const r = await callSyncOnAdd(companyIdForSync,'property')
        if (!r.ok) console.warn('[B147-sync-failed]', { site: 'togglePropertyActive', companyId: companyIdForSync, propertyId: prop.id, reason: r.reason })
      }
    }

    await reloadProperties()
  }

  async function createUser() {
    const isResident = newUser.role === 'resident'
    if (!newUser.email || !newUser.role) { setUserMsg('Email and role are required'); return }
    // 🟢 A1-cluster Item 4 — belt-and-braces confirm-email check. UI
    // disables the button when they mismatch, but a keyboard/devtools
    // bypass would land a typo permanently in auth.users. Same
    // lower(trim) compare shape as the actual downstream lookup.
    if (newUser.email.trim().toLowerCase() !== newUserConfirmEmail.trim().toLowerCase()) {
      setUserMsg('Email addresses do not match. Retype the confirmation email.')
      return
    }

    // Permit-Door Piece 1 §4 — manager creation requires explicit yes/no
    // for can_approve_vehicles authority (universal, every CA).
    // Tier-conditional YES-confirm copy (PM-Only mentions billing).
    if (newUser.role === 'manager') {
      if (newManagerCanApprove === null) {
        setUserMsg('Please select whether this manager can approve permits.')
        return
      }
      const targetName = newUser.name.trim() || newUser.email.trim()
      // 2026-09-04 (Mateo Sep 4 §4 structural split): "Is this a PM
      // subscriber?" branches key on tier_type, not on the specific
      // tier name. pm_starter is PM too and needs the same behavior.
      const ctxForPmCheck = getCompanyContext()
      const isPM = ctxForPmCheck.tier_type === 'property_management' || ctxForPmCheck.tier_type === 'pm'
      const isPmOnly = isPM   // legacy variable name kept for surrounding code readability; semantics widened
      const confirmMsg = newManagerCanApprove === false
        ? `${targetName} will not be able to approve permits.`
        : isPmOnly
          ? `Authorize ${targetName} for permit / vehicle authorization? Each approved permit is metered on your monthly bill.`
          : `Authorize ${targetName} for permit / vehicle authorization?`
      if (!window.confirm(confirmMsg)) {
        setUserMsg('')
        return
      }
    }

    setUserMsg('Creating...')
    // B217 — double-click guard. Wraps the full createUser cascade
    // (swift-handler create_user → residents/drivers INSERT →
    // insert_user_role → optional manager approval-permission grant
    // → invite-user route). A second click could land orphan auth
    // users + duplicate role rows.
    setCreateUserSubmitting(true)
    try {

    const targetEmail = newUser.email.trim().toLowerCase()
    // 2026-07-14: newUser.properties is string[] (post CA CRM Round 2 Item A
    // single-select regression fix). The old .split('|') came from a pre-
    // array state shape that let CAs cram multiple property names into a
    // single pipe-delimited string — no UI ever offered that, so the split
    // was effectively dead code and blocked multi-property assignment.
    // Fix 1 (2026-07-15) — element-wise trim. drivers.assigned_properties
    // has the DB trigger trg_drivers_assigned_properties_trim as the guard;
    // this is defense-in-depth so downstream reads (user_roles.property,
    // audit logs, etc.) get clean values on the same write.
    const propertyArray = newUser.properties.map(p => (p || '').trim()).filter(p => p.length > 0)

    if (isResident) {
      // Resident path — UNCHANGED from D2. CA hands the temp password
      // to the resident manually (typically on the phone at creation
      // time). See app/api/admin/invite-user/route.ts header for why
      // residents weren't folded into the invite-by-email arc.
      // 🔴 2026-09-21 — swift-handler create_user MINTS AN auth.users ROW and
      // was not in the 2026-09-11 tourniquet's ingress list. Five callers,
      // none guarded. This adds the shared gate (blocked characters AND the
      // dead-TLD typo rule) before the mint.
      //
      // ⚠ CLIENT-SIDE ONLY. swift-handler is a Supabase edge function and does
      // not live in this repo, so the real server-side gate for these paths is
      // still absent. These are authenticated-operator surfaces, not public,
      // which is why this is acceptable as an interim — not as closed.
      const eg_ = guardEmail(newUser.email)
      if (!eg_.ok) { setUserMsg(eg_.message); return }

      const passwordToUse = generateTempPassword()
      const fnBase = process.env.NEXT_PUBLIC_SUPABASE_FUNCTIONS_URL
      const { data: { session } } = await supabase.auth.getSession()
      const swiftUrl = (fnBase ?? '') + '/swift-handler'
      try {
        const res = await fetch(swiftUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token}` },
          body: JSON.stringify({ action: 'create_user', email: newUser.email, password: passwordToUse })
        })
        const json = await res.json()
        if (!res.ok) { setUserMsg('Error: ' + (json.error || 'Failed to create auth account')); return }
      } catch (e: any) { setUserMsg('Error: ' + e.message); return }
      // Wrap post-auth steps in try/catch with rollback so the manager
      // never sees "success + temp password" when the user can't actually
      // log in.
      let residentInserted = false
      try {
        // D2: pass p_name through to user_roles.name. RPC's 5-arg signature
        // (post-2026-06-13 migration) accepts p_name with DEFAULT NULL; passing
        // null when the form was left blank preserves the prior empty-string-
        // means-fallback semantics at the residents-branch insert below.
        const { error: insErr } = await supabase.rpc('insert_user_role', {
          p_email: targetEmail,
          p_role: 'resident',
          p_company: role?.company || '',
          p_property: propertyArray.length > 0 ? propertyArray : [],
          p_name: newUser.name.trim() || null,
        })
        if (insErr) throw new Error('user_role INSERT failed: ' + insErr.message)

        const { error: rErr } = await supabase.from('residents').insert([{
          email: targetEmail,
          // D2: prefer the typed Full Name; fall back to email (the pre-D2
          // behavior) so legacy CAs who don't type a name still get a
          // non-null residents.name row.
          name: newUser.name.trim() || newUser.email.trim(),
          property: propertyArray[0] || null,
          company: role?.company || null,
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
        // 🔴 2026-09-25 — the response is INSPECTED now. The comment at
        // the bottom of this catch called for exactly this and deferred
        // it to keep §6 scope tight; this is that follow-on. A failed ban
        // leaves a working login for a resident the CA believes was never
        // created, and the message below used to assert the opposite.
        let banOk = false
        let banDetail: string | null = null
        try {
          const banRes = await fetch(swiftUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token}` },
            body: JSON.stringify({ action: 'deactivate_user', email: targetEmail }),
          })
          if (banRes.ok) banOk = true
          else {
            const j = await banRes.json().catch(() => ({}))
            banDetail = j.error || j.message || `HTTP ${banRes.status}`
          }
        } catch (banErr) {
          banDetail = banErr instanceof Error ? banErr.message : String(banErr)
        }
        if (!banOk) {
          console.error('[orphan-rollback-CA] ban FAILED', { email: targetEmail, detail: banDetail })
        }

        let rowProblem: string | null = null
        if (residentInserted) {
          // 2026-07-10 fix — swap direct .delete().ilike() for DEFINER RPC.
          // Prior shape had no DELETE policy for company_admin on residents,
          // so every rollback silently 0-rowed and left orphan residents
          // rows. RPC v2 scopes DELETE to caller's company (get_my_company())
          // + the property just pinned by the add-user form + a defensive
          // NOT EXISTS auth.users guard. Property-precise like the manager
          // rollback; also closes the pre-existing cross-tenant hole where
          // an email-alone filter could have hit rows at other companies.
          //
          // 🔴 2026-09-25 — the RETURNED COUNT is read now. It used to be
          // `const { error }`, discarding `data`, so a call that succeeded
          // and deleted NOTHING looked identical to one that worked. That
          // is what was happening: _v2's undocumented auth-existence guard
          // plus a ban that runs FIRST meant the auth row always existed
          // and the delete always returned 0.
          //
          // 1 is the only success. More than 1 means the scope matched
          // rows it should not have — an alarm, not thoroughness.
          const { data: rowsDeleted, error: rollbackErr } = await supabase.rpc('delete_orphaned_pending_resident', {
            p_email: targetEmail,
            p_property: propertyArray[0] ?? null,
          })
          if (rollbackErr) {
            console.error('[orphan-rollback-CA] RPC error', { email: targetEmail, error: rollbackErr.message })
            rowProblem = 'The resident record could not be removed (' + rollbackErr.message + ').'
          } else if (rowsDeleted !== 1) {
            console.error('[orphan-rollback-CA] unexpected rows_deleted', { email: targetEmail, rowsDeleted })
            rowProblem = rowsDeleted === 0
              ? 'The resident record could not be removed — nothing was deleted.'
              : 'The rollback removed ' + String(rowsDeleted) + ' resident records when it should have removed one.'
          }
          // B150 — vehicle-lifecycle cascade on rollback delete. Gate-check
          // counts active residents remaining at the tuple; cascade only
          // fires when 0 (roommate-safe). For CA-created residents, unit
          // is hardcoded '' (line 764) so this is usually a no-op, but
          // applying for spec consistency + future-proofing if the form
          // gains a unit input.
          const cascadeUnit = ''
          const cascadeProperty = propertyArray[0] || null
          if (cascadeProperty) {
            const { count: othersStillActive } = await supabase
              .from('residents')
              .select('id', { count: 'exact', head: true })
              .ilike('unit', cascadeUnit)
              .ilike('property', cascadeProperty)
              .eq('is_active', true)
            if (othersStillActive === 0) {
              // 2026-07-10 — escape ILIKE wildcards on the destructive
              // vehicles UPDATE. Read count above kept as-is (scope
              // guardrail — this commit is writes only).
              // 🔴 THE FULL DEACTIVATION STAMP (2026-12-20 ruling). See
              // trimDepartedResidentVehicles for the reasoning.
              //
              // 🔴 THIS IS THE FOURTH SITE. My own add-on 2 report named
              // three and missed this one -- the CA portal's copy of the
              // admin portal's unit cascade, identical in shape. The
              // ruling said "the three cascade sites" because the report
              // said three. Leaving it would have meant the defect kept
              // producing rows from the CA portal while the gate went
              // green on the other three.
              const { data: archived } = await supabase
                .from('vehicles')
                .update({
                  is_active: false,
                  status: 'deactivated',
                  deactivation_reason: 'resident_removed',
                  deactivated_by: (role?.email || user?.email || '').toLowerCase() || null,
                  deactivated_at: new Date().toISOString(),
                })
                .ilike('unit', escapeIlikeValue(cascadeUnit))
                .ilike('property', escapeIlikeValue(cascadeProperty))
                .eq('is_active', true)
                .select('id, plate')
              if (archived && archived.length > 0) {
                await auditLog('CASCADE_DEACTIVATE_VEHICLES', 'vehicles', '', {
                  reason: 'B150_lifecycle_cascade', source: 'CA_ADD_RESIDENT_ROLLBACK',
                  unit: cascadeUnit, property: cascadeProperty,
                  vehicle_count: archived.length, plates: archived.map(v => v.plate),
                })
              }
            }
          }
        }
        // 2026-08-08 §6 — EXPLICIT-severity route. Was setUserMsg,
        // which msgBox at :3775 sniffs — 'Could not' matches neither
        // startsWith('Error') nor includes('failed'), so this
        // rendered GREEN. CA saw a success color over a failed
        // resident setup. Same class as toggleUserActive's "User not
        // found" concealment.
        //
        // Copy honesty note (2026-08-08, RESOLVED 2026-09-25): this
        // message used to assert "Login account deactivated" while the
        // ban's response was never inspected — the follow-on that note
        // called for is the banOk/rowProblem handling above.
        //
        // The two failures stay SEPARATE. "The login still works" and "a
        // resident record is still there" need different things done
        // about them, and one combined apology tells support neither.
        const parts = ['Could not complete resident setup: ' + msg + '.']
        parts.push(banOk
          ? 'Login account deactivated.'
          : '\u26A0 The login account could NOT be deactivated and may still work.')
        if (rowProblem) parts.push('\u26A0 ' + rowProblem)
        if (!banOk || rowProblem) parts.push('Contact support and quote this address: ' + targetEmail)
        setUserActionResult({
          severity: 'error',
          text: parts.join(' '),
        })
        return
      }

      await auditLog('RESIDENT_CREATED_WITH_AUTH', 'residents', targetEmail, {
        email: targetEmail, created_by_role: 'company_admin', created_by_email: user?.email, company: role?.company,
      })
      setUserMsg('Resident created successfully!')
      setNewUser({ name: '', email: '', role: 'manager', properties: [] }); setNewUserConfirmEmail('')
      setShowAddUser(false)
      fetchCompanyUsers()
      setCredentials({ email: targetEmail, password: passwordToUse })
      return
    }

    // Non-resident path — D1 Commit 2. Server-side route handles
    // inviteUserByEmail + insert_user_role (JWT-carrying, so D2's
    // caller-role / company-scope guards fire) + set_must_change_
    // password + drivers entity row + audit log. The CA gets a single
    // success/failure response; no temp password to share, no swift-
    // handler URL construction (B187 root-cause routed around).
    try {
      const res = await fetch('/api/admin/invite-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: targetEmail,
          role: newUser.role,
          name: newUser.name.trim() || null,
          property: propertyArray,
        }),
      })
      const json = await res.json()
      if (!res.ok || !json.ok) {
        setUserMsg('Error: ' + (json.error || 'Failed to send invite'))
        return
      }
      // Permit-Door Piece 1 §4 — apply the manager approval-authority
      // grant if YES was selected at the creation form. NO selection
      // = leave column at DEFAULT FALSE (no RPC call needed). The
      // grant RPC is non-fatal: a failed grant leaves the manager
      // created+invited, just without authority — CA can re-toggle
      // via the user-list per-manager surface. Tagged log.
      if (newUser.role === 'manager' && newManagerCanApprove === true) {
        const { data, error } = await supabase.rpc('set_manager_approve_permission', {
          p_manager_email: targetEmail,
          p_allowed:       true,
        })
        if (error) {
          console.warn('[set_manager_approve_permission] grant failed (non-fatal — manager created without authority):', error.message)
        } else {
          const grantResult = data as { ok?: boolean; noop?: boolean; error?: string } | null
          if (grantResult?.error) {
            console.warn('[set_manager_approve_permission] grant returned error (non-fatal):', grantResult.error)
          }
        }
      }
      // Reset the per-creation manager-authority choice (null for the
      // next create).
      setNewManagerCanApprove(null)
      setUserMsg(json.warning
        ? `Invite sent — partial: ${json.warning}`
        : `Invite email sent to ${targetEmail}`)
    } catch (e: any) {
      setUserMsg('Error: ' + e.message)
      return
    }

    setNewUser({ name: '', email: '', role: 'manager', properties: [] }); setNewUserConfirmEmail('')
    setShowAddUser(false)
    fetchCompanyUsers()
    } finally {
      // B217 outer guard reset — covers all exit paths (validation
      // return, swift-handler fail, resident-branch return, try/catch
      // return).
      setCreateUserSubmitting(false)
    }
  }

  // Round 2 Item A — accept optional override payload so the consolidated
  // Add User form can pass fresh values in the same tick without waiting
  // for a setNewDriver setState cycle (which would race — createDriver
  // reads state captured at handler-create time). Default reads newDriver.
  type DriverInvitePayload = {
    name: string
    email: string
    phone: string
    operator_license: string
    assigned_properties: string[]
  }
  async function createDriver(override?: Partial<DriverInvitePayload>): Promise<boolean> {
    const payload: DriverInvitePayload = {
      name: override?.name ?? newDriver.name,
      email: override?.email ?? newDriver.email,
      phone: override?.phone ?? newDriver.phone,
      operator_license: override?.operator_license ?? newDriver.operator_license,
      assigned_properties: override?.assigned_properties ?? newDriver.assigned_properties,
    }
    if (!payload.name || !payload.email) { setDriverMsg('Name and email are required'); return false }
    // 🟢 A1-cluster Item 4 — confirm-email UX. Only when this handler
    // is called WITHOUT override (i.e., from the dedicated Add-Driver
    // form). The Add-User form's driver-role path routes through
    // createUser() which does its own newUserConfirmEmail check
    // before handing off here; passing an override signals "email
    // already confirmed at the caller." Belt-and-braces to the UI's
    // disabled submit button.
    if (!override
        && payload.email.trim().toLowerCase() !== newDriverConfirmEmail.trim().toLowerCase()) {
      setDriverMsg('Email addresses do not match. Retype the confirmation email.')
      return false
    }
    // Phase 2a: race-guard before creating the auth user, so a tier-blocked
    // attempt doesn't leave an orphaned auth account. Admin bypasses (Q3).
    if (role?.role !== 'admin') {
      const ctx = getCompanyContext()
      const activeCount = companyDrivers.filter(d => d.is_active).length
      if (!isUnderLimit(FEATURE_FLAGS.MAX_DRIVERS, activeCount, ctx)) {
        const limit = getLimit(FEATURE_FLAGS.MAX_DRIVERS, ctx)
        const opened = offerForcedUpgrade(
          `You're at your ${limit}-driver limit. Upgrade to continue.`,
          () => { setDriverMsg(''); createDriver(override) },
        )
        if (!opened) {
          setDriverMsg(`Driver limit reached (${limit}). Contact support to expand your account.`)
        }
        return false
      }
    }
    setDriverMsg('Sending invite...')

    // D1 Commit 2 extension — route the auth user creation + role
    // assignment + drivers entity insert through /api/admin/invite-user
    // (the same JWT-carrying server route the Add User form uses). This
    // eliminates the client-side swift-handler URL construction that
    // triggers B187 (Safari DOMException) and replaces the temp-password
    // pattern with email-link invitation.
    try {
      const res = await fetch('/api/admin/invite-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: payload.email,
          role: 'driver',
          name: payload.name,
          property: payload.assigned_properties,
          phone: payload.phone || null,
          operator_license: payload.operator_license || null,
        }),
      })
      const json = await res.json()
      if (!res.ok || !json?.ok) {
        setDriverMsg('Error: ' + (json?.error || 'Failed to invite driver'))
        return false
      }
      if (json.warning) {
        // Route returned ok:true with a non-fatal warning (e.g. drivers entity
        // insert failed but auth + role landed — B188 partial-state class).
        // Surface friendly copy to the CA; raw warning stays in console for
        // debugging without leaking RLS / DB error text into the UI.
        console.warn('[createDriver] route warning:', json.warning)
        setDriverMsg(`Invite sent to ${payload.email}, but the driver record didn't fully save — contact support if the driver doesn't appear in your list.`)
      } else {
        setDriverMsg(`Invite email sent to ${payload.email}`)
      }
    } catch (e) {
      setDriverMsg('Error: ' + (e instanceof Error ? e.message : String(e)))
      return false
    }

    // B147 3b — sync to Stripe AFTER the route's DB writes succeed. PM-track
    // companies have no per_driver line item; helper returns
    // 'skipped_no_line_item' for those — silent.
    // ⚠ Slice 1 Commit 4b — DRIVER-SYNC GATE.
    // per_driver line item is RETIRED in the new 3-tier model (neither
    // PM-Only nor Enforcement-Only bills per-driver; per_driver remains
    // a VALID stripe_prices CHECK value for back-compat only, with no
    // new catalog rows created). The prior 2-line syncOnAdd('driver')
    // call is removed; reconcileAtRenewal in app/lib/stripe-mutations.ts
    // still trims any grandfathered per_driver subscription items at the
    // billing-cycle boundary, so legacy customers don't drift.
    // Commit 5 will fully retire the per_driver CHECK + remove the
    // grandfather backstop after a no-active-subscriptions audit.
    console.info('[B147-driver-sync-gated]', {
      site: 'createDriver',
      email: payload.email,
      reason: 'per_driver retired in new 3-tier model; reconcileAtRenewal handles any grandfathered per_driver items at boundary',
    })

    setNewDriver({ name: '', email: '', phone: '', operator_license: '', assigned_properties: [] })
    setNewDriverConfirmEmail('')
    setShowAddDriver(false)
    fetchCompanyDrivers()
    return true
  }

  async function updateDriver() {
    if (!editingDriver) return
    setDriverMsg('Saving...')

    const email = String(editingDriver.email || '').trim().toLowerCase()
    if (!email) { setDriverMsg('Missing driver email; cannot save.'); return }

    const patch = {
      name: editingDriver.name,
      phone: editingDriver.phone || null,
      operator_license: editingDriver.operator_license || null,
      // Fix 1 (2026-07-15) — element-wise trim. DB trigger
      // trg_drivers_assigned_properties_trim is the guard; client trim keeps
      // audit logs consistent with what will actually land.
      assigned_properties: (editingDriver.assigned_properties || []).map((p: string) => (p || '').trim()).filter((p: string) => p.length > 0),
    }

    // 2026-07-14 (Option A1): UPSERT semantics. The prior client-side
    // .update().eq('id', editingDriver.id) silently 0-rowed when
    // editingDriver.id came from a companyUsers (user_roles) row rather
    // than a companyDrivers (drivers) row, or when the drivers row was
    // absent entirely (partial-createDriver — invite-user :218-227
    // downgrades a drivers.insert failure to {ok:true, warning}, leaving
    // user_roles landed but no drivers row). The scan reads
    // drivers.assigned_properties (loadDriver at app/driver/page.tsx:120
    // spreads driverData); so we MUST land the write there. Lookup by
    // email (natural key) → UPDATE if drivers row exists, else INSERT
    // one with tenancy derived from the driver's own user_roles.company
    // (RLS-scoped to the CA's own tenancy so cross-tenant inserts are
    // refused at the read stage).
    const { data: existing, error: existingErr } = await supabase
      .from('drivers')
      .select('id, company')
      .ilike('email', email)
      .maybeSingle()
    if (existingErr) { setDriverMsg('Lookup failed: ' + existingErr.message); return }

    if (existing) {
      // UPDATE path — keyed on drivers.id (PK, unambiguous).
      const { data, error } = await supabase.from('drivers')
        .update(patch).eq('id', existing.id).select()
      if (error) { setDriverMsg('Update failed: ' + error.message); return }
      if (!data || data.length === 0) {
        // 2026-07-14 rows-affected guard — the silent-write lesson from
        // 9956caf (resident writes). Zero rows returned = RLS filter or
        // stale row; do NOT toast success.
        console.error('[updateDriver] UPDATE returned 0 rows', { id: existing.id, email })
        setDriverMsg('Update did not persist (RLS or session issue). Refresh and try again; contact support if it persists.')
        return
      }
      await auditLog('update_driver', 'drivers', existing.id, { name: editingDriver.name, company: existing.company })
    } else {
      // INSERT path — no drivers row for this email. Derive company from
      // the driver's user_roles row; RLS on that SELECT is scoped to the
      // CA's own tenancy, so a cross-tenant email returns nothing and we
      // refuse rather than inserting a mis-tenanted drivers row.
      const { data: driverRole, error: roleErr } = await supabase
        .from('user_roles')
        .select('company')
        .ilike('email', email)
        .eq('role', 'driver')
        .maybeSingle()
      if (roleErr || !driverRole?.company) {
        setDriverMsg('Cannot create drivers row: no user_roles record for this driver in your company.')
        return
      }
      const { data, error } = await supabase.from('drivers').insert({
        email,
        name: editingDriver.name || email,
        company: driverRole.company,
        assigned_properties: patch.assigned_properties,
        phone: patch.phone,
        operator_license: patch.operator_license,
        is_active: true,
      }).select()
      if (error) { setDriverMsg('Create failed: ' + error.message); return }
      if (!data || data.length === 0) {
        console.error('[updateDriver] INSERT returned 0 rows', { email, company: driverRole.company })
        setDriverMsg('Create did not persist (RLS or session issue).')
        return
      }
      await auditLog('update_driver', 'drivers', String(data[0].id), { name: editingDriver.name, company: driverRole.company, was_insert: true })
    }

    setDriverMsg('Driver updated!')
    setEditingDriver(null)
    fetchCompanyDrivers()
  }

  // Tow Ticket Regenerate Layer 3 — CA-facing grant/revoke of the
  // per-driver can_regenerate_tow_ticket permission. Calls the
  // set_driver_regenerate_permission DEFINER RPC (Layer 3 migration
  // 20260627_set_driver_regenerate_permission.sql).
  //
  // Server-authorized: the RPC's role gate (admin + company_admin)
  // and company-scope predicate (driver.company ~~* caller.company,
  // user_roles-to-user_roles ILIKE) are the real authority. This
  // handler is the UX surface; do not relax the confirm + error
  // mapping.
  async function setDriverRegenPermission(driver: any, allowed: boolean) {
    const action = allowed ? 'grant' : 'revoke'
    const msg = allowed
      ? `Grant regenerate permission to ${driver.name || driver.email}?\n\nThis lets the driver void and replace their own tow tickets in the field (with a reason captured per regenerate). Audited.`
      : `Revoke regenerate permission from ${driver.name || driver.email}?\n\nThe driver will no longer see the Regenerate button on stamped tickets. Effective immediately at the server; live-session UI catches up on next driver load.`
    if (!window.confirm(msg)) return

    const { data, error } = await supabase.rpc('set_driver_regenerate_permission', {
      p_driver_email: String(driver.email).toLowerCase(),
      p_allowed:      allowed,
    })
    if (error) {
      alert(`Could not ${action} regenerate permission: ${error.message}`)
      return
    }
    const result = data as { ok?: boolean; noop?: boolean; error?: string; hint?: string; new_value?: boolean }
    if (result?.error) {
      const messages: Record<string, string> = {
        unauthenticated:        'Your session has expired. Please log in again.',
        no_role_assigned:       'Your account has no role assigned. Contact your admin.',
        no_company_assigned:    'Your account has no company assigned. Contact your admin.',
        role_not_authorized:    'Only company admins can change regenerate permission.',
        invalid_allowed:        result.hint || 'Internal: invalid p_allowed value.',
        driver_email_required:  'Internal: missing driver email.',
        driver_not_found:       'Driver not found. Refresh the list.',
        not_a_driver:           result.hint || 'Regenerate permission applies only to drivers.',
        driver_out_of_scope:    'That driver belongs to a different company.',
      }
      alert(messages[result.error] || `Error: ${result.error}`)
      return
    }

    // Local-patch BOTH state arrays so every surface reflects the
    // new state without a refresh. B234 L3 reopen (2026-07-09): the
    // CRM People path renders through DriverRow → PeopleRow, and
    // DriverRow composites its `u` from companyUsers (the roleRow
    // find), not from companyDrivers. Patching only companyDrivers
    // (the original B234 L3 shape) left the CRM button stale — same
    // class as B231. Patch companyUsers too; keep companyDrivers
    // patch for the legacy surface that iterates it directly.
    setCompanyDrivers((prev: any[]) =>
      prev.map(d =>
        String(d.email).toLowerCase() === String(driver.email).toLowerCase()
          ? { ...d, can_regenerate_tow_ticket: allowed }
          : d
      )
    )
    setCompanyUsers((prev: any[]) =>
      prev.map(u =>
        String(u.email).toLowerCase() === String(driver.email).toLowerCase()
          ? { ...u, can_regenerate_tow_ticket: allowed }
          : u
      )
    )
  }

  // Permit-Door Piece 1 §4 — CA-facing grant/revoke of the per-manager
  // can_approve_vehicles permission. One-to-one mirror of
  // setDriverRegenPermission above (same confirm-then-RPC-then-patch
  // shape, same error-code map, same local-patch). The RPC's role gate
  // (admin + company_admin) and company-scope predicate are the real
  // authority; this handler is the UX surface.
  //
  // YES-confirm copy is TIER-CONDITIONAL: PM-Only mentions billing;
  // non-PM does not. NO-confirm copy is universal.
  async function setManagerApprovePermission(manager: any, allowed: boolean) {
    const action = allowed ? 'grant' : 'revoke'
    const targetName = manager.name || manager.email
    // 2026-09-04 tier-specific billing copy per Mateo Sep 4 §2:
    // PM Starter and PM-Only bill permits DIFFERENTLY (Starter =
    // 500 included then $1.25; PM-Only = graduated $2.00→$1.25).
    // Generic "each permit is billable" would be wrong for Starter's
    // first 500. Enforcement track has no permit meter.
    const _ctxTier = getCompanyContext().tier
    const permitBillingCopy =
      _ctxTier === 'pm_starter' ? ' The first 500 approved permits/month are included in your $149 base; permits beyond 500 bill at $1.25 each.'
      : _ctxTier === 'pm_only'  ? ' Each approved permit is metered on your monthly bill.'
      : ''
    const msg = !allowed
      ? `${targetName} will not be able to approve permits.`
      : `Authorize ${targetName} for permit / vehicle authorization?${permitBillingCopy}`
    if (!window.confirm(msg)) return

    const { data, error } = await supabase.rpc('set_manager_approve_permission', {
      p_manager_email: String(manager.email).toLowerCase(),
      p_allowed:       allowed,
    })
    if (error) {
      alert(`Could not ${action} approval authority: ${error.message}`)
      return
    }
    const result = data as { ok?: boolean; noop?: boolean; error?: string; hint?: string; new_value?: boolean }
    if (result?.error) {
      const messages: Record<string, string> = {
        unauthenticated:        'Your session has expired. Please log in again.',
        no_role_assigned:       'Your account has no role assigned. Contact your admin.',
        no_company_assigned:    'Your account has no company assigned. Contact your admin.',
        role_not_authorized:    'Only admin or company admin can change manager approval authority.',
        invalid_allowed:        result.hint || 'Internal: invalid p_allowed value.',
        manager_email_required: 'Internal: missing manager email.',
        manager_not_found:      'Manager not found. Refresh the list.',
        not_a_manager:          result.hint || 'Approval authority applies only to managers.',
        manager_out_of_scope:   'That manager belongs to a different company.',
      }
      alert(messages[result.error] || `Error: ${result.error}`)
      return
    }

    // Local-patch the row in companyUsers (mirrors the driver-regen pattern).
    setCompanyUsers((prev: any[]) =>
      prev.map(u =>
        String(u.email).toLowerCase() === String(manager.email).toLowerCase()
          ? { ...u, can_approve_vehicles: allowed }
          : u
      )
    )
  }

  //
  // ── toggleDriverActive — REORDERED 2026-08-08 ──────────────────────
  //
  // First-implementation history: prior version (before 1d08135) wrote
  // only drivers.is_active — a column no gate reads. 1d08135 added the
  // swift-handler ban + user_roles.is_active but ordered ban-first, on
  // the mistaken load-bearing comment at toggleUserActive :2508-2511.
  // That comment has been wrong since it was written; the column write
  // (user_roles.is_active) is the load-bearing control — portal mount
  // reads it via get_my_effective_active. The ban is defense-in-depth
  // for the auth-to-mount window since login checks neither column.
  //
  // Jose's 2026-08-08 probe confirmed: user_roles.is_active = false by
  // hand redirects the driver portal to /deactivated. Column-only is
  // sufficient; the reorder ships without waiting on the edge function.
  //
  // ORDER:
  //   1. user_roles.is_active (LOAD-BEARING — gates portal mount)
  //      fail → red, no other writes, no ban attempt, no audit
  //      ok  → proceed
  //   2. drivers.is_active (independent best-effort — billing/property-
  //      guard/CA filter consumers: stripe-mutations.ts:200 metering,
  //      deactivate-property-guard.ts:80 count, CA "Active only" filter)
  //   3. swift-handler ban attempt (defense-in-depth)
  //      capture response; do NOT abort on failure
  //   4. audit — records column_write_failed=false + drivers_column_
  //      write_failed + ban_applied + ban_error
  //   5. banner:
  //      green  = both column writes ok + ban applied
  //      amber  = column ok + (ban failed OR drivers column failed)
  //               Text composed: base + optional " Login block not
  //               applied." + optional " This driver may still be
  //               counted for billing." Never a warning tone.
  //
  // AMBER IS ROUTINE (until swift-handler is fixed). Plain copy, no ⚠,
  // no follow-up required — access revocation is what matters and the
  // column write above already achieved it.
  //
  // ban_applied is the REMEDIATION-LIST KEY. See toggleUserActive above
  // for the query shape.
  //
  // Argument shape: { id, email, is_active } where id is drivers.id
  // (drivers-table primary key) and is_active is the UI-visible active
  // state (== the label the button is showing). Legacy call site
  // passes a full drivers row; PeopleRow constructs the shape from the
  // augmented composite (see DriverRow + __drivers_id below).
  async function toggleDriverActive(driver: { id: number | string; email: string; is_active: boolean }) {
    const wasActive = driver.is_active
    const email = String(driver.email || '').toLowerCase()

    // B147 3b — tier-gate reactivation symmetrically with createDriver
    // (admin-bypass preserved). Same exploit class as togglePropertyActive
    // without this gate.
    if (!wasActive) {
      if (role?.role !== 'admin') {
        const ctx = getCompanyContext()
        const currentActiveCount = companyDrivers.filter(d => d.is_active).length
        if (!isUnderLimit(FEATURE_FLAGS.MAX_DRIVERS, currentActiveCount, ctx)) {
          const limit = getLimit(FEATURE_FLAGS.MAX_DRIVERS, ctx)
          const opened = offerForcedUpgrade(
            `You're at your ${limit}-driver limit. Upgrade to reactivate this driver.`,
            () => { setDriverActionResult(null); toggleDriverActive(driver) },
          )
          if (!opened) {
            setDriverActionResult({
              severity: 'error',
              text: `Driver limit reached (${limit}). Contact support to expand your account.`,
            })
          }
          return
        }
      }
    }

    setTogglingUser(email)
    setDriverActionResult(null)

    // ── One server call, all-or-report ──────────────────────────────
    // 🔴 Was: user_roles UPDATE, then drivers UPDATE, then a
    // BEST-EFFORT swift-handler ban — three independent writes, any of
    // which could fail while the next one proceeded. The honest-looking
    // "did NOT complete … they can still authenticate" branch below
    // existed because that state was reachable. It no longer is.
    //
    // /api/admin/user-active bans FIRST, reads the ban back, reverts
    // the is_active flip if it cannot be confirmed, writes
    // drivers.is_active itself, and audits what actually happened. It
    // also re-implements the RLS scope, because it runs as
    // service_role: a CA may toggle manager / leasing_agent / driver /
    // resident in their own company and nothing else.
    //
    // drivers.is_active is still reported SEPARATELY. A driver whose
    // login is revoked but who is still counted is a billing question,
    // not an access one, and the amber state exists for exactly that.
    let ok = false
    let driverRowFailed = false
    let unchanged = false
    let failure: string | null = null
    try {
      const res = await fetch('/api/admin/user-active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, active: wasActive ? false : true }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok && json?.ok) {
        ok = true
        unchanged = json.changed === false
        driverRowFailed = json.driver_row === 'FAILED'
      } else {
        failure = json?.message || json?.error || `HTTP ${res.status}`
      }
    } catch (e) {
      failure = (e as Error).message
    }

    if (!ok) {
      // The route reverted whatever it had changed, so this really is
      // "nothing happened" — not the divergent state the old copy
      // had to warn about.
      setDriverActionResult({
        severity: 'error',
        text: failure
          ? `Could not ${wasActive ? 'deactivate' : 'reactivate'} driver: ${failure}`
          : `Could not ${wasActive ? 'deactivate' : 'reactivate'} driver. Nothing changed.`,
      })
      setTogglingUser(null)
      return
    }

    if (unchanged) {
      setDriverActionResult({
        severity: 'ok',
        text: wasActive ? 'That driver was already deactivated.' : 'That driver was already active.',
      })
    } else if (driverRowFailed) {
      setDriverActionResult({
        severity: 'partial',
        text: `${wasActive ? 'Driver access revoked.' : 'Driver access restored.'} This driver may still be counted for billing until reconciliation.`,
      })
    } else {
      setDriverActionResult({
        severity: 'ok',
        text: wasActive
          ? 'Driver deactivated. Their login is revoked and existing sessions can no longer be refreshed.'
          : 'Driver reactivated. Their login has been restored.',
      })
    }

    // B147 3b — sync ONLY on reactivation. Same rationale as
    // ⚠ Slice 1 Commit 4b — DRIVER-SYNC GATE (matches createDriver site).
    // per_driver retired in new 3-tier model. reconcileAtRenewal still
    // trims any grandfathered per_driver items at boundary.
    if (!wasActive) {
      console.info('[B147-driver-sync-gated]', {
        site: 'toggleDriverActive',
        driverId: driver.id,
        reason: 'per_driver retired in new 3-tier model; reconcileAtRenewal handles any grandfathered per_driver items at boundary',
      })
    }

    setTogglingUser(null)
    fetchCompanyDrivers()
    fetchCompanyUsers()
  }

  async function createFacility() {
    if (!newFacility.name || !newFacility.address) { setFacilityMsg('Name and address are required'); return }
    setFacilityMsg('Creating...')
    // B154 — set company = caller's company explicitly. Required by the
    // new company_admin_own_facilities WITH CHECK clause; without this,
    // the INSERT would land with company=NULL, which fails the policy
    // (NULL ~~* anything → NULL, treated as false). Closes the CA-INSERT
    // gap that was a silent RLS block before this commit.
    const { data, error: insErr } = await supabase.from('storage_facilities').insert([{
      name: newFacility.name, address: newFacility.address,
      phone: newFacility.phone || null, email: newFacility.email || null,
      vsf_license_number: newFacility.vsf_license_number || null,
      company: role?.company || null,
      is_active: true
    }]).select().single()
    if (insErr) { setFacilityMsg('Error: ' + insErr.message); return }
    await auditLog('create_facility', 'storage_facilities', data.id, newFacility)
    setFacilityMsg('Facility added!')
    setNewFacility({ name: '', address: '', phone: '', email: '', vsf_license_number: '' })
    setShowAddFacility(false)
    fetchAllFacilitiesManage()
    fetchStorageFacilities()
  }

  // CA CRM Slice 5 — company-level logo change (behind CA_CRM_REDESIGN).
  // Narrow allowlist: {logo_url} only. RLS on companies admits CA UPDATE
  // of own row (same pattern as update_my_company_tdlr RPC). Audit action
  // EDIT_COMPANY_LOGO (SCREAMING_SNAKE) with old/new URL diff.
  const COMPANY_LOGO_EDITABLE_FIELDS = ['logo_url'] as const
  async function saveCompanyLogo(newLogoUrl: string) {
    if (!role?.company) return
    // 2026-07-09 fix — swap the direct .update() for the DEFINER RPC
    // set_company_logo (migration 20260709_set_company_logo_rpc).
    // pg_policies enumeration confirmed there is NO UPDATE policy for
    // company_admin on companies — every prior client-side write was
    // silently RLS-denied (0 rows affected, no error, false-success
    // audit rows). The RPC bypasses RLS via SECURITY DEFINER, keeps
    // the narrow {logo_url}-only allowlist server-side, and resolves
    // scope via session-derived get_my_company() (not spoofable).
    // Pattern mirrors update_my_company_tdlr + set_manager_approve_permission +
    // set_driver_regenerate_permission — the established scoped-
    // mutation shape the rest of the CA-side writes already use.
    //
    // Client-side SELECT for the no-op short-circuit is kept because
    // it's cheap and avoids a needless RPC call when the user picks
    // the same file twice. RPC returns { ok, company_id, logo_url }
    // or { error, hint? }; explicit error map for each failure mode.
    const companyId = getCachedCompanyId()
    if (companyId == null) { alert('Logo update failed: session missing company_id. Please refresh and try again.'); return }
    const { data: current, error: readErr } = await supabase.from('companies')
      .select('logo_url').eq('id', companyId).maybeSingle()
    if (readErr) { alert(`Logo update failed: ${readErr.message}`); return }
    const oldUrl = (current as any)?.logo_url ?? null
    if (JSON.stringify(oldUrl) === JSON.stringify(newLogoUrl)) return
    const { data, error } = await supabase.rpc('set_company_logo', { p_logo_url: newLogoUrl })
    if (error) { alert(`Logo update failed: ${error.message}`); return }
    const result = data as { ok?: boolean; company_id?: number; logo_url?: string | null; error?: string; hint?: string } | null
    if (result?.error) {
      const messages: Record<string, string> = {
        unauthenticated:       'Your session has expired. Please log in again.',
        no_role_assigned:      'Your account has no role assigned. Contact your admin.',
        no_company_assigned:   'Your account has no company assigned. Contact your admin.',
        role_not_authorized:   'Only admin or company admin can update the company logo.',
        no_company_scope:      'Your session is missing a company scope. Refresh and try again.',
        company_not_found:     result.hint || 'Company not found. Contact support.',
      }
      alert(messages[result.error] || `Logo update failed: ${result.error}`)
      return
    }
    await auditLog('EDIT_COMPANY_LOGO', 'companies', String(companyId), { old_values: { logo_url: oldUrl }, new_values: { logo_url: newLogoUrl } })
    setCompanyLogoUrl(newLogoUrl)
    // 2026-07-09 fix — refresh the localStorage `company_logo` cache
    // in the SAME success path. Two-birds:
    //   1. The compact-bar thumbnail's useResolvedLogo(...) at :158
    //      snapshots localStorage at render time. Without this cache
    //      update, setCompanyLogoUrl triggers a re-render but the
    //      hook sees the SAME localStorage snapshot → useEffect
    //      dep unchanged → thumbnail stays stale until next login.
    //   2. driver/page.tsx:1036 reads localStorage.company_logo at
    //      tow-ticket generate time. Without this update, A1's tow
    //      ticket renders the OLD logo until the CA logs out + back
    //      in (bootstrap re-fetches from companies.logo_url).
    // Both gaps close with the same one-line write.
    if (typeof window !== 'undefined') {
      try { localStorage.setItem('company_logo', newLogoUrl) } catch { /* quota / private mode — non-fatal */ }
    }
  }

  // Slice 0 (2026-07-05): CA edit + activate/deactivate handlers.
  // Mirrors admin/page.tsx:862-878 pattern verbatim (fields, audit
  // actions, refetch shape) so the two portals stay behavior-consistent.
  // RLS company_admin_own_facilities admits both UPDATE calls at the DB
  // layer (FOR ALL, company-scoped USING + WITH CHECK).
  //
  // Cascade note (verified 2026-07-05): tow-ticket rows carry
  // tow_storage_name/address/phone DENORMALIZED onto the violation row
  // at generation time. Historical tickets stay intact when a facility
  // deactivates. Only forward impact: driver/page.tsx:248 picker
  // filters .eq('is_active', true) — deactivated facilities drop from
  // the tow-ticket generation dropdown, which is the intended behavior.
  async function saveFacility() {
    if (!editingFacility) return
    if (!editingFacility.name || !editingFacility.address) {
      setFacilityMsg('Name and address are required'); return
    }
    const { error } = await supabase.from('storage_facilities').update({
      name: editingFacility.name,
      address: editingFacility.address,
      phone: editingFacility.phone || null,
      email: editingFacility.email || null,
      vsf_license_number: editingFacility.vsf_license_number || null,
    }).eq('id', editingFacility.id)
    if (error) { setFacilityMsg('Error: ' + error.message); return }
    await auditLog('EDIT_FACILITY', 'storage_facilities', String(editingFacility.id), editingFacility)
    setFacilityMsg('Facility updated.')
    setEditingFacility(null)
    fetchAllFacilitiesManage()
    fetchStorageFacilities()
  }

  async function toggleFacility(f: any, active: boolean) {
    if (!active && !confirm(`Deactivate "${f.name}"?\n\nDrivers won't be able to select this facility on new tow tickets. Historical tickets referencing this facility keep their stored storage info (name/address/phone) unchanged.`)) return
    const { error } = await supabase.from('storage_facilities').update({ is_active: active }).eq('id', f.id)
    if (error) { setFacilityMsg('Error: ' + error.message); return }
    await auditLog(active ? 'ACTIVATE_FACILITY' : 'DEACTIVATE_FACILITY', 'storage_facilities', String(f.id), { is_active: active })
    fetchAllFacilitiesManage()
    fetchStorageFacilities()
  }

  // CA CRM Slice 3 (Option A+) — manager/leasing_agent name-only edit.
  // Narrow allowlist enforced at the top per architect + the resident-edit
  // hotfix pattern. RLS company_admin_update_users already admits the
  // UPDATE with role pinned to peer values by WITH CHECK, so no policy
  // change needed. SELECT reads the exact allowlist to avoid the phantom-
  // column class of bug that broke resident-edit before B60 hotfix.
  //
  // FIELD ALLOWLIST — LOCKED:
  //   ✓ name
  //   ⛔ email (identity)
  //   ⛔ role (security — own path)
  //   ⛔ company (scope-pinned by RLS anyway)
  //   ⛔ property (own affordance elsewhere)
  //   ⛔ is_active (own Deactivate/Activate path)
  //   ⛔ can_approve_vehicles (own toggle)
  // 2026-07-14: widened from ['name'] to ['name', 'property'] as part of
  // restoring mgr/LA property editing (regression from CA CRM Round 2
  // Item A which collapsed mgr/LA edit into a name-only inline widget).
  // Callers still identify the target user by email; the handler reads
  // the row, computes the diff, and — critically — keys the UPDATE on
  // the primary key (id) rather than email. See :2223 for why.
  const USER_NAME_EDIT_FIELDS = ['name', 'property'] as const
  type UserNameEditField = typeof USER_NAME_EDIT_FIELDS[number]

  async function saveUserName(email: string, patch: Partial<Record<UserNameEditField, any>>) {
    const clean: Record<string, any> = {}
    for (const [k, v] of Object.entries(patch)) {
      if ((USER_NAME_EDIT_FIELDS as readonly string[]).includes(k)) clean[k] = v
    }
    if (Object.keys(clean).length === 0) return
    const emailLc = email.toLowerCase()
    // Handler-shape SELECT — reads the EXACT allowlist (+ id for the PK-
    // keyed UPDATE below). Any phantom column in the allowlist would
    // fail here with 42703 before any write — same defence as the
    // resident-edit hotfix.
    const { data: current, error: readErr } = await supabase.from('user_roles')
      .select('id, email, name, property')
      .ilike('email', emailLc)
      .maybeSingle()
    if (readErr || !current) {
      alert(`Edit failed: could not read current user: ${readErr?.message ?? 'not found'}`)
      return
    }
    const oldVals: Record<string, any> = {}
    const newVals: Record<string, any> = {}
    for (const k of Object.keys(clean)) {
      const oldV = (current as any)[k]
      const newV = clean[k]
      if (JSON.stringify(oldV) !== JSON.stringify(newV)) {
        oldVals[k] = oldV
        newVals[k] = newV
      }
    }
    if (Object.keys(newVals).length === 0) return  // empty diff → no-op
    // 2026-07-14: key UPDATE on primary key, not email. user_roles_lower_
    // email_uidx (2026-07-04) already guarantees email uniqueness at the
    // DB layer, but keying the mutation on id is belt-and-suspenders:
    // the write can't touch a sibling row even under future constraint
    // drift. Mirrors updateDriver()'s Option A1 pattern — sibling paths,
    // same discipline.
    const { data: updData, error: updErr } = await supabase.from('user_roles').update(clean).eq('id', current.id).select()
    if (updErr) {
      alert(`Edit failed: ${updErr.message}`)
      return
    }
    // 2026-07-14 rows-affected guard — silent-write lesson from 9956caf
    // + Option A1 pattern in updateDriver above. Zero rows returned = RLS
    // filter / stale row; do NOT toast success.
    if (!updData || updData.length === 0) {
      console.error('[saveUserName] UPDATE returned 0 rows', { emailLc, id: current.id })
      alert('Edit failed: no rows changed. This is usually an RLS/permission issue — refresh and try again.')
      return
    }
    await auditLog('EDIT_USER', 'user_roles', emailLc, { old_values: oldVals, new_values: newVals })
    fetchCompanyUsers()
  }

  // ── toggleUserActive — REORDERED 2026-08-08 ───────────────────────
  //
  // Load-bearing is user_roles.is_active, NOT the swift-handler ban.
  // Portal mount's evaluatePortalGate calls get_my_effective_active
  // which reads this column at migrations/20260617_deactivation_model.sql:123.
  // Login checks neither column (relay #6 trace), so the ban's practical
  // contribution is closing the window between authentication and portal
  // mount. Writing the column first ensures the gate closes even if the
  // ban leg fails — how deactivation *actually* worked for the life of
  // the product prior to 1d08135 (which inherited the wrong "load-
  // bearing = ban" comment and regressed the working column-only path
  // by aborting on ban failure).
  //
  // Jose's 2026-08-08 probe confirmed: setting user_roles.is_active =
  // false by hand redirects the driver portal to /deactivated. The
  // gate works; the ban never had to.
  //
  // ORDER:
  //   1. user_roles.is_active write (LOAD-BEARING — gates portal mount)
  //      fail → red, no ban attempt, no audit — nothing happened
  //      ok  → proceed
  //   2. swift-handler ban attempt (defense-in-depth for login-to-mount)
  //      capture response; do NOT abort on failure
  //   3. audit — records column_write_failed=false + ban_applied + ban_error
  //   4. banner — green (both ok) or amber (column ok + ban failed)
  //
  // AMBER IS ROUTINE (until swift-handler is fixed).
  // Every deactivation lands there today. Copy is plain, no ⚠, no
  // warning tone — "Access revoked. Login block not applied." Follow-
  // up is not required; the revocation is what matters and it worked.
  // Get the copy wrong and we generate a support call per deactivation.
  //
  // ban_applied is the REMEDIATION-LIST KEY. Every deactivation done
  // during the broken-handler window is stamped false. Post-handler-fix:
  //   SELECT * FROM public.audit_logs
  //    WHERE action IN ('DEACTIVATE_DRIVER','deactivate_user',
  //                     'ACTIVATE_DRIVER','activate_user')
  //      AND new_values->>'ban_applied' = 'false';
  // enumerates who needs a retroactive ban.
  async function toggleUserActive(email: string, activate: boolean) {
    setTogglingUser(email)
    setUserActionResult(null)

    // ── One server call, all-or-report ──────────────────────────
    // 🔴 Was: a direct user_roles UPDATE, then a BEST-EFFORT
    // swift-handler ban whose failure was audited as
    // ban_applied:false while this screen still said "User
    // deactivated." That is how an A1 manager deactivated on
    // 2026-08-10 signed in on 2026-08-21 — and measured on a canary,
    // the old shape revoked NOTHING at the data layer: the session
    // survived, get_my_role() still returned the role, and direct
    // PostgREST still read tenant rows, because the portal gate is
    // client-side and is not in that path.
    //
    // /api/admin/user-active bans and READS THE BAN BACK, reverts the
    // is_active flip if the ban cannot be confirmed, and refuses to
    // report success it did not achieve. It also audits, so there is
    // no auditLog call here any more — two audit rows for one action
    // is worse than one.
    //
    // 🔴 It re-implements the RLS scope rather than inheriting it,
    // because it runs as service_role: a CA may toggle
    // manager / leasing_agent / driver / resident in their own
    // company and nothing else. Swept by execution 2026-10-15.
    let banApplied = false
    let banError: string | null = null
    let unchanged = false
    try {
      const res = await fetch('/api/admin/user-active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, active: activate }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok && json?.ok) {
        banApplied = true
        unchanged = json.changed === false
      } else {
        // The route already reverted whatever it had changed, so this
        // really is "nothing happened" rather than a partial state.
        banError = json?.message || json?.error || `HTTP ${res.status}`
      }
    } catch (e) {
      banError = (e as Error).message
    }

    if (!banApplied) {
      setUserActionResult({
        severity: 'error',
        text: banError
          ? `Could not ${activate ? 'reactivate' : 'deactivate'} user: ${banError}`
          : `Could not ${activate ? 'reactivate' : 'deactivate'} user. Nothing changed.`,
      })
      setTogglingUser(null)
      return
    }

    if (!unchanged) {
      setCompanyUsers(prev => prev.map(u => u.email === email ? { ...u, is_active: activate } : u))
    }
    setTogglingUser(null)

    // ── Banner ──────────────────────────────────────────────────
    // 🔴 The old "did NOT complete — blocked from the portal but can
    // still authenticate" branch is GONE, not reworded. It described a
    // divergence the route no longer permits: a ban that cannot be
    // confirmed now reverts the is_active flip and returns an error,
    // which the early return above surfaces. Keeping that branch would
    // have left a dead path whose copy asserted a state the system can
    // no longer be in — and a dead branch that explains a bug is how
    // the next reader concludes the bug is still there.
    setUserActionResult({
      severity: 'ok',
      text: unchanged
        ? (activate ? 'That user was already active.' : 'That user was already deactivated.')
        : (activate
            ? 'User reactivated. Their login has been restored.'
            : 'User deactivated. Their login is revoked and existing sessions can no longer be refreshed.'),
    })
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


  async function openCamera() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      streamRef.current = stream
      setScanStatus('Point camera at license plate')
      setScanning(false)
      setShowCamera(true)
    } catch (e: any) {
      const msg = e.name === 'NotAllowedError' || e.name === 'PermissionDeniedError'
        ? 'Camera access denied. Please type the plate manually.'
        : 'Camera not available. Please type the plate manually.'
      alert(msg)
    }
  }

  function closeCamera() {
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    setShowCamera(false)
    setScanning(false)
    setScanStatus('Point camera at license plate')
  }

  async function captureAndScan() {
    if (!videoRef.current || scanning) return
    setScanning(true)
    setScanStatus('Reading plate...')
    const video = videoRef.current

    // Crop to center targeting region (60% wide, 40% tall) at 2x scale
    const srcX = Math.floor(video.videoWidth * 0.20)
    const srcY = Math.floor(video.videoHeight * 0.30)
    const srcW = Math.floor(video.videoWidth * 0.60)
    const srcH = Math.floor(video.videoHeight * 0.40)
    const canvas = document.createElement('canvas')
    canvas.width = srcW * 2
    canvas.height = srcH * 2
    const ctx = canvas.getContext('2d')
    if (!ctx) { setScanStatus('Could not read plate. Please type manually.'); setScanning(false); return }
    ctx.drawImage(video, srcX, srcY, srcW, srcH, 0, 0, canvas.width, canvas.height)

    const base64 = canvas.toDataURL('image/jpeg', 0.92).split(',')[1]

    try {
      const res = await fetch('/api/scan-plate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: base64 }),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        setScanStatus(json.error === 'Plate scanning not configured' ? 'Plate scanning not configured. Please type manually.' : 'Could not read plate. Please type manually.')
        setScanning(false)
        return
      }
      const cleaned = (json.plate || '').replace(/[^A-Z0-9]/g, '').toUpperCase().slice(0, 8)
      if (cleaned.length >= 4) {
        setPlate(cleaned)
        setScanMsg('📋 AI Scan Result — please visually verify this plate before taking any enforcement action. AI results may contain errors.')
        closeCamera()
        setTimeout(() => searchPlate(cleaned), 50)
      } else {
        setScanStatus('Could not read plate clearly. Please try again or type manually.')
        setScanning(false)
      }
    } catch {
      setScanStatus('Could not read plate. Please type manually.')
      setScanning(false)
    }
  }

  // ════════════════════════════════════════════════════════════════
  // CA plate lookup — parallel branches, shared verdict order
  // ════════════════════════════════════════════════════════════════
  //
  // 🔴 Rewritten 2026-12-19. The previous version was a SERIAL cascade
  // of early returns in this order:
  //
  //   active vehicle → authorized plate → ANY inactive vehicle row →
  //   plate change → guest auth → live visitor pass
  //
  // which gave a deactivated vehicle row the verdict over a visitor
  // pass that was live for another fourteen hours. The driver portal
  // had the same order and at least printed the pass underneath; this
  // surface returned before the pass was ever fetched, so there was
  // nothing on screen to contradict a bare PERMIT EXPIRED.
  //
  // Two changes: every branch now runs regardless of what matched, and
  // the pick order comes from app/lib/plate-verdict.ts, shared with the
  // driver and gated against pm_plate_lookup.
  //
  // The bare `.single()` on the inactive-vehicle read is gone too. It
  // errored whenever a plate had more than one inactive row — which is
  // routine, those rows are not covered by vehicles_plate_norm_uniq —
  // and the error was discarded, so the lookup fell through to the pass
  // and was accidentally RIGHT for duplicates and wrong for single
  // rows. Both shapes now behave the same way.
  async function unhidePhoto(row: PhotoRow, violationId: number) {
    const res = await supabase.rpc('unhide_violation_photo', { p_photo_id: row.id })
    const errKey = (res.data as { error?: string } | null)?.error ?? null
    if (res.error || errKey) {
      console.error('[unhidePhoto] refused', {
        photo_id: row.id, violationId, data_error: errKey, rpc_error: res.error ?? null,
      })
      alert(photoErrorCopy(errKey))
      return
    }
    fetchViolations((properties || []).map(p => p.name).filter(Boolean))
  }

  async function searchPlate(plateVal?: string) {
    const val = plateVal ?? plate
    if (!val || searching) return
    setSearching(true); setScanMsg(''); setResult(null); setShowViolation(false); setPendingDecline(null); setTicketTarget(null)
    const clean = val.toUpperCase().replace(/\s/g, '').trim()
    const companyPropNames = properties.map(p => (p.name || '').toLowerCase())
    const propNames = properties.map((p: { name: string }) => p.name)
    const todayIso = new Date().toISOString().split('T')[0]
    const nowIso = new Date().toISOString()
    const sameProp = (a: string | null | undefined, b: string | null | undefined) =>
      (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()
    const inCompany = (prop: string | null | undefined) =>
      companyPropNames.includes((prop ?? '').toLowerCase())

    // ── Every branch, in parallel, no early return ─────────────────
    const [activeVehRes, apRes, inactiveVehRes, pendingPcRes, guestAuthRes, passRes] = await Promise.all([
      supabase.from('vehicles').select('*')
        .ilike('plate', clean).eq('is_active', true)
        .order('id', { ascending: false }).limit(1),
      supabase.rpc('check_authorized_plate', { p_plate: clean, p_property: selectedProperty?.name ?? null }),
      // ORDER + LIMIT, never .single(). Multiple inactive rows per plate
      // is the normal shape, not an error condition.
      supabase.from('vehicles').select('*')
        .ilike('plate', clean).eq('is_active', false).neq('status', 'deactivated')
        .order('id', { ascending: false }).limit(10),
      supabase.from('vehicle_plate_changes')
        .select('id, vehicle_id, old_plate, new_plate, submitted_at, property')
        .ilike('new_plate', clean).in('property', propNames).eq('status', 'pending')
        .order('submitted_at', { ascending: false }).limit(1),
      supabase.from('guest_authorizations').select('*')
        .ilike('plate', clean).in('property', propNames)
        .eq('is_active', true).eq('status', 'active')
        .lte('start_date', todayIso).gte('end_date', todayIso)
        .order('end_date', { ascending: false }).limit(1),
      // Latest-expiring pass wins. Two live passes for one plate became
      // routine on 2026-10-17 when renewal started creating a new row
      // while the previous one was still unexpired.
      supabase.from('visitor_passes').select('*')
        .ilike('plate', clean).eq('is_active', true).gt('expires_at', nowIso)
        .in('property', propNames)
        .order('expires_at', { ascending: false }).limit(1),
    ])

    const first = <T,>(r: { data: T[] | null }): T | null => (r.data && r.data.length > 0 ? r.data[0] : null)
    const activeVehRow = first<Record<string, unknown>>(activeVehRes)
    const activeVeh = activeVehRow && inCompany(activeVehRow.property as string) ? activeVehRow : null
    const apCheck = apRes.error ? null : (apRes.data as { is_authorized: boolean; property_name: string; label: string | null } | null)
    const ap = apCheck && apCheck.is_authorized ? apCheck : null
    if (apRes.error) console.error('[searchPlate] check_authorized_plate failed — falling through', apRes.error.message)

    const inactiveRows = ((inactiveVehRes.data ?? []) as Record<string, unknown>[])
      .filter(r => inCompany(r.property as string))
    const pendingVehRow = inactiveRows.find(r => r.status === 'pending') ?? null
    const pendingPc = first<Record<string, unknown>>(pendingPcRes)
    const guestAuth = first<Record<string, unknown>>(guestAuthRes)
    const passData  = first<Record<string, unknown>>(passRes)

    // ── otherproperty, decided BEFORE the verdict ──────────────────
    // A CA scans across the whole portfolio, so "authorized, but not at
    // the property you are looking at" is its own answer and is NOT
    // protective (doNotTow is false on that meta). Preserved verbatim
    // from the prior cascade: only the two vehicle-identity branches
    // can produce it.
    if (selectedProperty && activeVeh && !sameProp(activeVeh.property as string, selectedProperty.name)) {
      setSearching(false); setResult({ status: 'otherproperty', data: activeVeh }); return
    }
    if (selectedProperty && !activeVeh && ap && !sameProp(ap.property_name, selectedProperty.name)) {
      setSearching(false)
      setResult({ status: 'otherproperty', data: { property: ap.property_name, label: ap.label } })
      return
    }

    // ── The verdict — shared order, live grants first ──────────────
    const verdict = pickVerdict({
      activeVeh:       !!activeVeh,
      authorizedPlate: !!ap,
      pendingVeh:      !!pendingVehRow,
      pendingPc:       !!pendingPc,
      guestAuth:       !!guestAuth,
      livePass:        !!passData,
      // The CA surface has no do-not-tow or prohibition branch; both are
      // in the shared order for parity with pm_plate_lookup.
    })

    const verdictData: unknown =
      verdict.sourceBranch === 'activeVeh'       ? activeVeh
    : verdict.sourceBranch === 'authorizedPlate' ? { plate: clean, property: ap?.property_name, label: ap?.label }
    : verdict.sourceBranch === 'pendingVeh'      ? pendingVehRow
    : verdict.sourceBranch === 'pendingPc'       ? pendingPc
    : verdict.sourceBranch === 'guestAuth'       ? guestAuth
    : verdict.sourceBranch === 'livePass'        ? passData
    : null

    // History: every inactive row that did NOT become the verdict.
    // The CA surface has no composite block like the driver's, so this
    // renders as one line under the verdict. It exists so that removing
    // the declined/expired HEADLINES does not also remove the fact —
    // a CA looking at NO PERMIT FOUND still needs to see that a
    // registration was declined here. Deduped by label: six declined
    // rows for one plate is a real shape at A1.
    const history: { label: string; plate: string }[] = []

    // 🔴 LIVE grants that did not win the verdict go here FIRST.
    // Caught by replaying SYF4481 against production: a pending vehicle
    // plus a live pass correctly read REGISTRATION PENDING, and the pass
    // then appeared nowhere on the CA screen. The driver already lists
    // it (alsoOnRecord carries every non-headline branch); the CA, which
    // had no composite block at all, would have dropped it. Showing the
    // protective verdict while hiding the other protective fact is a
    // smaller version of the bug this commit exists to fix.
    if (verdict.sourceBranch !== 'activeVeh' && activeVeh)
      history.push({ label: 'Authorized (resident vehicle)', plate: String(activeVeh.plate ?? clean) })
    if (verdict.sourceBranch !== 'pendingPc' && pendingPc)
      history.push({ label: 'Plate change under review', plate: String(pendingPc.new_plate ?? clean) })
    if (verdict.sourceBranch !== 'guestAuth' && guestAuth)
      history.push({ label: 'Guest authorized', plate: String(guestAuth.plate ?? clean) })
    if (verdict.sourceBranch !== 'livePass' && passData)
      history.push({ label: `Visitor pass · expires ${formatTimestamp(passData.expires_at as string)}`, plate: String(passData.plate ?? clean) })

    for (const row of inactiveRows) {
      if (row === pendingVehRow && verdict.sourceBranch === 'pendingVeh') continue
      const t = inactiveVehicleHistoryType(row.status as string | null)
      const label = t === 'vehicle_pending'  ? 'Registration pending'
                  : t === 'vehicle_declined' ? 'Registration declined'
                  : t === 'vehicle_expired'  ? 'Permit expired'
                  : 'Inactive record'
      if (history.some(h => h.label === label)) continue
      history.push({ label, plate: String(row.plate ?? clean) })
    }

    setSearching(false)
    setResult({ status: verdict.status, data: verdictData as Record<string, unknown> | null, history })
  }

  async function submitViolation() {
    if (!violation.type || !violation.property) { alert('Violation type and property are required'); return }
    // OTHER requires a describing note (min 10 chars) — the reason will
    // appear on the tow ticket and 'Other' alone is not defensible under
    // Chapter 2308. Server-side backstop via CHECK constraint on the
    // violations table (violations_other_requires_note).
    if (violation.type === 'other') {
      const noteLen = (violation.notes || '').trim().length
      if (noteLen < OTHER_NOTE_MIN_LENGTH) {
        alert(`When "Other" is selected, please describe the reason in Notes (minimum ${OTHER_NOTE_MIN_LENGTH} characters). This text appears on the tow ticket.`)
        return
      }
    }
    setSubmitting(true)
    // B18 Commit B: upload media first, then INSERT violation row with
    // is_confirmed=false, then INSERT photo rows into violation_photos.
    // The legacy violations.photos array is no longer written; reader
    // sites pull from violation_photos via the Commit A embed.
    const photoUrls: string[] = []
    for (const photo of photos) {
      const fileName = `${Date.now()}-${photo.name}`
      const { error: upErr } = await supabase.storage.from('violation-photos').upload(fileName, photo)
      if (!upErr) {
        const { data: urlData } = supabase.storage.from('violation-photos').getPublicUrl(fileName)
        photoUrls.push(urlData.publicUrl)
      }
    }
    let videoUrl: string | null = null
    if (violationVideo) {
      setUploadingVideo(true)
      setUploadProgress(0)
      const fileName = `${Date.now()}-${violationVideo.name}`
      const result = await uploadVideoResumable(
        'violation-videos',
        fileName,
        violationVideo,
        (pct) => setUploadProgress(pct),
      )
      if ('error' in result) {
        console.error('[video upload] failed:', result.error, 'file size:', violationVideo.size, 'mime:', violationVideo.type)
        alert(`Video upload failed: ${result.error}. Violation will be saved without video.`)
      } else {
        videoUrl = result.publicUrl
      }
      setUploadingVideo(false)
      setUploadProgress(0)
    }
    const normalizedPlate = normalizePlate(plate)
    const { data: newV, error: insErr } = await supabase.from('violations').insert([{
      plate: normalizedPlate, violation_type: violation.type,
      location: violation.location, notes: violation.notes,
      property: violation.property, driver_name: role?.email,
      video_url: videoUrl,
      vehicle_color: violation.vehicle_color || null,
      vehicle_make: violation.vehicle_make || null,
      vehicle_model: violation.vehicle_model || null,
      // B78: optional year capture. Mirrors driver portal.
      vehicle_year: violation.vehicle_year ? (parseInt(violation.vehicle_year) || null) : null,
      is_confirmed: false,
      // B71: authorized-plate override fields.
      was_authorized_at_time: pendingDecline !== null,
      decline_reason: pendingDecline?.reason || null,
      decline_reason_note: pendingDecline?.note || null,
    }]).select().single()
    if (insErr) {
      setSubmitting(false)
      alert('Error: ' + insErr.message); return
    }
    let insertedPhotoIds: number[] = []
    if (photoUrls.length > 0 && newV) {
      const photoRows = photoUrls.map(url => ({ violation_id: newV.id, photo_url: url }))
      // C1: .select('id, photo_url') so we can pair IDs with URLs for
      // the review screen's per-photo X buttons. Supabase returns rows
      // in insertion order, so insertedPhotoIds[i] pairs with photoUrls[i].
      const { data: photoData, error: phErr } = await supabase.from('violation_photos')
        .insert(photoRows).select('id, photo_url')
      if (phErr) {
        console.error('[violation_photos INSERT] failed:', phErr.message)
        alert('Some photos failed to attach: ' + phErr.message + '\nYou can still confirm; a manager can add photos later.')
      } else {
        insertedPhotoIds = (photoData || []).map(p => p.id)
      }
    }
    // C1: write video metadata to violation_videos alongside the
    // legacy violations.video_url (safety net per locked decision).
    let insertedVideoId: number | null = null
    if (videoUrl && newV) {
      const { data: videoData, error: vidErr } = await supabase.from('violation_videos')
        .insert([{ violation_id: newV.id, video_url: videoUrl }])
        .select('id').single()
      if (vidErr) {
        console.error('[violation_videos INSERT] failed:', vidErr.message)
        alert('Video metadata failed to attach: ' + vidErr.message + '\nYou can still confirm; a manager can re-attach the video later.')
      } else if (videoData) {
        insertedVideoId = videoData.id
      }
    }
    await auditLog('ADD_VIOLATION', 'violations', newV?.id, { plate: normalizedPlate, property: violation.property, violation_type: violation.type })
    setSubmitting(false)
    setReviewViolation({
      id: newV.id,
      plate: newV.plate,
      violation_type: newV.violation_type,
      property: newV.property,
      location: newV.location,
      notes: newV.notes,
      photos: photoUrls,
      photo_ids: insertedPhotoIds,
      video_url: newV.video_url,
      video_id: insertedVideoId,
      driver_name: newV.driver_name,
      created_at: newV.created_at,
      // B78 Path A — mirrors driver portal.
      vehicle_color: newV.vehicle_color,
      vehicle_make: newV.vehicle_make,
      vehicle_model: newV.vehicle_model,
      vehicle_year: newV.vehicle_year,
    })
    setViolationStage('review')
  }

  // C1: re-query the violation after a soft-delete on the review screen.
  async function refetchReviewViolation() {
    if (!reviewViolation) return
    // B78 Path A: SELECT widened + ReviewViolation construction carries vehicle_*.
    const { data, error } = await supabase.from('violations')
      .select(`id, plate, violation_type, property, location, notes, video_url, driver_name, created_at, observed_at, observed_at_corrected_at, corrected_at, notes_are_original_other_description, vehicle_color, vehicle_make, vehicle_model, vehicle_year, ${VIOLATION_PHOTO_SELECT}, ${VIOLATION_VIDEO_SELECT}`)
      .eq('id', reviewViolation.id)
      .single()
    if (error || !data) { console.error('[refetchReviewViolation] failed:', error?.message); return }
    const activePhotos = ((data.photo_rows as PhotoRow[] | null) || [])
      .filter(isPhotoVisible)
    const activeVideos = ((data.video_rows as { id: number; video_url: string; removed_at: string | null }[] | null) || [])
      .filter(v => !v.removed_at)
    setReviewViolation({
      id: data.id, plate: data.plate, violation_type: data.violation_type,
      property: data.property, location: data.location, notes: data.notes,
      photos: activePhotos.map(p => p.photo_url),
      photo_ids: activePhotos.map(p => p.id),
      video_url: activeVideos[0]?.video_url ?? null,
      video_id: activeVideos[0]?.id ?? null,
      driver_name: data.driver_name, created_at: data.created_at,
      vehicle_color: data.vehicle_color,
      vehicle_make: data.vehicle_make,
      vehicle_model: data.vehicle_model,
      vehicle_year: data.vehicle_year,
    })
  }

  async function confirmReviewedViolation() {
    if (!reviewViolation) return
    setReviewBusy(true)
    const { error } = await supabase.from('violations')
      .update({ is_confirmed: true })
      .eq('id', reviewViolation.id)
    setReviewBusy(false)
    if (error) { alert('Confirm failed: ' + error.message); return }
    await auditLog('VIOLATION_CONFIRMED', 'violations', String(reviewViolation.id), { plate: reviewViolation.plate, property: reviewViolation.property })
    const confirmed = reviewViolation
    setReviewViolation(null)
    setViolationStage('form')
    setShowViolation(false)
    setViolation({ type: '', location: '', notes: '', property: '', vehicle_color: '', vehicle_make: '', vehicle_model: '', vehicle_year: '' })
    setPendingDecline(null)
    setPhotos([])
    setViolationVideo(null)
    setVideoDuration(null)
    await loadUnconfirmedDrafts()
    // 2026-07-29 Activity scope fix: portfolio-wide refetch (see fetchViolations comment).
    fetchViolations((properties || []).map(p => p.name).filter(Boolean))
    setTicketTarget(confirmed); setSelectedStorage(''); setTowFee(''); setMileage('')
  }

  // B219 Layer 2a — change a violation's status via the DEFINER RPC.
  // Per Gate 3 (Jose 2026-06-24): REFETCH after mutation, not optimistic.
  // Reasons: one mutation pattern across the file (matches existing CA
  // convention `await rpc(); fetchViolations(prop)`); audit/legal-weight
  // display should be server-confirmed; avoids the rollback-flash when
  // a row marked Resolved drops out of the Open filter then snaps back
  // on an RPC error. Latency on a single property's list is negligible.
  //
  // RPC return-path coverage (every error surface gets a clean message,
  // none silently swallowed):
  //   unauthenticated / no_role_assigned / role_not_authorized
  //   / no_company_assigned / invalid_status / not_found
  //   / cross_company_denied / voided_row_immutable
  async function changeViolationStatus(violationId: number, newStatus: StatusValue) {
    const { data, error } = await supabase.rpc('set_violation_status', {
      p_violation_id: violationId,
      p_new_status:   newStatus,
    })
    if (error) {
      alert('Could not change status: ' + error.message)
      return
    }
    if (data?.error) {
      const messages: Record<string, string> = {
        unauthenticated:       'Session expired. Please log in again.',
        no_role_assigned:      'Your account has no role assigned. Contact your admin.',
        role_not_authorized:   'Only company admins can change violation status.',
        no_company_assigned:   'Your account has no company assigned. Contact your admin.',
        invalid_status:        data.hint || 'Invalid status value.',
        not_found:             'Violation not found (may have been deleted).',
        cross_company_denied:  'This violation belongs to a different company.',
        voided_row_immutable:  'Cannot change status of a voided violation.',
      }
      alert(messages[data.error] || `Error: ${data.error}`)
      return
    }
    // Server-confirmed refetch (Gate 3 — refetch, not optimistic).
    // 2026-07-29 Activity scope fix: portfolio-wide refetch (see fetchViolations comment).
    fetchViolations((properties || []).map(p => p.name).filter(Boolean))
  }

  async function editFromReview() {
    // Discard the unconfirmed row entirely so the user submits cleanly on
    // the next round. CASCADE drops photo rows. Storage objects orphan
    // until a Phase 2 cleanup cron. Form state is preserved so they don't
    // have to re-type everything.
    if (!reviewViolation) return
    setReviewBusy(true)
    await supabase.from('violations').delete().eq('id', reviewViolation.id)
    setReviewBusy(false)
    setReviewViolation(null)
    setViolationStage('form')
  }

  // Resume banner: drafts created by this CA within 24h that haven't been
  // confirmed. driver_name == role.email since that's what we wrote at
  // submit time.
  async function loadUnconfirmedDrafts() {
    if (!role?.email) { setUnconfirmedDrafts([]); return }
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    // B78 Path A: SELECT widened + draft array carries vehicle_*.
    const { data } = await supabase.from('violations')
      .select(`id, plate, violation_type, property, location, notes, driver_name, created_at, observed_at, observed_at_corrected_at, corrected_at, notes_are_original_other_description, vehicle_color, vehicle_make, vehicle_model, vehicle_year, ${VIOLATION_PHOTO_SELECT}, ${VIOLATION_VIDEO_SELECT}`)
      .eq('is_confirmed', false)
      .ilike('driver_name', role.email)
      .gte('created_at', since)
      .order('created_at', { ascending: true })
    const drafts = (data || []).map(v => {
      const activePhotos = ((v.photo_rows as PhotoRow[] | null) || [])
        .filter(isPhotoVisible)
      const activeVideos = ((v.video_rows as { id: number; video_url: string; removed_at: string | null }[] | null) || [])
        .filter(vid => !vid.removed_at)
      return {
        id: v.id, plate: v.plate, violation_type: v.violation_type,
        property: v.property, location: v.location, notes: v.notes,
        photos: activePhotos.map(p => p.photo_url),
        photo_ids: activePhotos.map(p => p.id),
        video_url: activeVideos[0]?.video_url ?? null,
        video_id: activeVideos[0]?.id ?? null,
        driver_name: v.driver_name, created_at: v.created_at,
        vehicle_color: v.vehicle_color,
        vehicle_make: v.vehicle_make,
        vehicle_model: v.vehicle_model,
        vehicle_year: v.vehicle_year,
      }
    }) as ReviewViolation[]
    setUnconfirmedDrafts(drafts)
  }

  async function reviewOldestDraft() {
    if (unconfirmedDrafts.length === 0) return
    setReviewViolation(unconfirmedDrafts[0])
    setShowViolation(true)
    setViolationStage('review')
  }

  async function discardAllUnconfirmedDrafts() {
    if (unconfirmedDrafts.length === 0) return
    if (!confirm(`Discard ${unconfirmedDrafts.length} unfinished violation${unconfirmedDrafts.length === 1 ? '' : 's'}? This cannot be undone.`)) return
    const ids = unconfirmedDrafts.map(d => d.id)
    await supabase.from('violations').delete().in('id', ids)
    setUnconfirmedDrafts([])
    setReviewViolation(null)
    setViolationStage('form')
    setShowViolation(false)
    setPendingDecline(null)
  }

  // B38: explicit discard from the review screen. Same DELETE as
  // editFromReview, but ALSO clears the form state and closes the
  // form so the user returns to portal home rather than the form.
  // Kept deliberately separate from editFromReview — 1 line of DELETE
  // duplication is cheaper than the indirection of a shared helper.
  async function discardFromReview() {
    if (!reviewViolation) return
    if (!confirm('Discard this draft? Cannot be undone.')) return
    setReviewBusy(true)
    await supabase.from('violations').delete().eq('id', reviewViolation.id)
    setReviewBusy(false)
    setReviewViolation(null)
    setViolationStage('form')
    setShowViolation(false)
    setViolation({ type: '', location: '', notes: '', property: '', vehicle_color: '', vehicle_make: '', vehicle_model: '', vehicle_year: '' })
    setPendingDecline(null)
    setPhotos([])
    setViolationVideo(null)
    setVideoDuration(null)
    await loadUnconfirmedDrafts()
  }

  // B38: discard a specific draft from the per-draft resume banner.
  async function discardSingleDraft(id: number) {
    if (!confirm('Discard this draft? Cannot be undone.')) return
    await supabase.from('violations').delete().eq('id', id)
    await loadUnconfirmedDrafts()
  }

  // B38: review a specific draft (not just the oldest).
  async function reviewDraft(d: ReviewViolation) {
    setReviewViolation(d)
    setShowViolation(true)
    setViolationStage('review')
  }

  // B38: relative-time formatter for resume banner per-draft rows.
  function timeAgo(iso: string | null): string {
    if (!iso) return ''
    const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000))
    if (mins < 1) return 'just now'
    if (mins < 60) return `${mins}m ago`
    return `${Math.floor(mins / 60)}h ago`
  }

  function filteredViolations() {
    const today = new Date(); today.setHours(0, 0, 0, 0)
    const week = new Date(); week.setDate(week.getDate() - 7)
    const sixmo = new Date(); sixmo.setMonth(sixmo.getMonth() - 6)
    return violations.filter(v => {
      // Date predicate (existing)
      const d = new Date(v.created_at)
      const inPeriod = violationFilter === 'today' ? d >= today : violationFilter === 'week' ? d >= week : d >= sixmo
      if (!inPeriod) return false

      // B219 Layer 2a status predicate. Voided rows excluded from
      // open/resolved/disputed; visible only in 'all' per Gate 4 lock.
      const status   = v.status || 'new'
      const isVoided = v.voided_at != null
      if (violationStatusFilter === 'open') {
        if (isVoided || !['new', 'tow_ticket'].includes(status)) return false
      } else if (violationStatusFilter === 'resolved') {
        if (isVoided || status !== 'resolved') return false
      } else if (violationStatusFilter === 'disputed') {
        if (isVoided || status !== 'disputed') return false
      }
      // 'all' — no status predicate; voided rows visible with VOIDED badge

      // Slice 4 — property + driver filters (Activity CRM). Empty state
      // = "All" so this is a no-op unless a CRM dropdown is set. Case-
      // insensitive exact-match on the stored value; both filters ANDed
      // with the existing time × status × search chain.
      if (crmActivityPropertyFilter && String(v.property || '').toLowerCase() !== crmActivityPropertyFilter.toLowerCase()) return false
      if (crmActivityDriverFilter && String(v.driver_name || '').toLowerCase() !== crmActivityDriverFilter.toLowerCase()) return false

      // Search predicate (existing)
      if (!violationSearch) return true
      const q = violationSearch.toLowerCase()
      return v.plate?.toLowerCase().includes(q) || displayTowReason(v.violation_type).toLowerCase().includes(q) || v.location?.toLowerCase().includes(q)
    })
  }

  function escapeCsv(val: any): string {
    const s = (val == null ? '' : String(val)).replace(/"/g, '""')
    return `"${s}"`
  }

  function exportTowbook() {
    const towRecords = filteredViolations().filter((v: any) => v.tow_ticket_generated)
    if (towRecords.length === 0) {
      setExportMsg('No tow ticket records found in current filter. Apply a date filter and try again.')
      return
    }
    setExportMsg(`Exporting ${towRecords.length} tow record${towRecords.length !== 1 ? 's' : ''}...`)
    setTimeout(() => setExportMsg(''), 4000)
    // B78: vehicle_year added between State and Color (mirrors history CSV).
    const headers = ['Date','Time','Plate','State','Year','Color','Make','Model','Violation Type','Location','Property','Storage Facility','Storage Address','Storage Phone','Tow Fee','Driver Name','Driver License','Notes']
    const rows = towRecords.map((v: any) => {
      const d = new Date(v.created_at)
      // TODO: custom format — CSV export cells must match spreadsheet spec (MM/DD/YYYY + 2-digit time); needs formatDate/formatTime variants
      const date = d.toLocaleDateString('en-US', { month:'2-digit', day:'2-digit', year:'numeric' })
      const time = d.toLocaleTimeString('en-US', { hour:'2-digit', minute:'2-digit', hour12: true })
      return [
        date, time, v.plate, v.state || '', v.vehicle_year || '', v.vehicle_color || '', v.vehicle_make || '', v.vehicle_model || '',
        displayTowReason(v.violation_type), v.location || '', v.property || '',
        v.tow_storage_name || '', v.tow_storage_address || '', v.tow_storage_phone || '',
        v.tow_fee || '', v.driver_name || '', v.driver_license || '', v.notes || '',
      ].map(escapeCsv).join(',')
    })
    const csv = [headers.map(escapeCsv).join(','), ...rows].join('\n')
    const today = new Date().toISOString().slice(0, 10)
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `tow_records_${today}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  // B219 Layer 2b — Insights tab data fetcher. Calls the
  // get_enforcement_insights DEFINER RPC (migration 20260625) and
  // sets insightsData with the returned jsonb payload (or
  // insightsError for any error path).
  //
  // Surfaces every RPC error path with a clean user-readable message
  // (no silent failures).
  async function fetchInsights() {
    setInsightsError('')
    setInsightsLoaded(false)

    // Compute date_from from the range filter (matches existing
    // analyticsRange shape; RPC computes its own defaults if either
    // arg is null, but we pass both for explicitness).
    const now = new Date()
    const dateFrom = new Date(now)
    if      (insightsRange === '30d') dateFrom.setDate(now.getDate() - 30)
    else if (insightsRange === '3mo') dateFrom.setMonth(now.getMonth() - 3)
    else if (insightsRange === '6mo') dateFrom.setMonth(now.getMonth() - 6)
    else if (insightsRange === '1yr') dateFrom.setFullYear(now.getFullYear() - 1)

    const { data, error } = await supabase.rpc('get_enforcement_insights', {
      p_property:  insightsPropertyFilter,
      p_date_from: dateFrom.toISOString(),
      p_date_to:   now.toISOString(),
    })

    if (error) {
      setInsightsError('Could not load insights: ' + error.message)
      setInsightsLoaded(true)
      return
    }
    if (data?.error) {
      const messages: Record<string, string> = {
        unauthenticated:        'Session expired. Please log in again.',
        no_role_assigned:       'Your account has no role assigned. Contact your admin.',
        role_not_authorized:    'Insights are available to company admins only.',
        no_company_assigned:    'Your account has no company assigned. Contact your admin.',
        no_properties_in_scope: 'No properties match this filter.',
      }
      setInsightsError(messages[data.error] || `Error: ${data.error}`)
      setInsightsLoaded(true)
      return
    }
    setInsightsData(data)
    setInsightsLoaded(true)
  }

  async function fetchCAAnalytics() {
    setAnalyticsLoaded(false)
    const propNames = properties.map((p: any) => p.name)
    if (propNames.length === 0) { setCAAnalytics(null); setAnalyticsLoaded(true); return }
    const now = new Date()
    const mk = (d: Date) => `${d.getFullYear()}-${d.getMonth()}`
    const numMonths = analyticsRange === '30d' ? 1 : analyticsRange === '3mo' ? 3 : analyticsRange === '1yr' ? 12 : 6
    const startDate = new Date(now.getFullYear(), now.getMonth() - numMonths, analyticsRange === '30d' ? now.getDate() - 30 : 1)

    // B210 (2026-06-24): dispute_requests pending-count query removed
    // from the insights Promise.all (dispute flow retired). Single-table
    // query now; drData no longer destructured.
    const [{ data: vData }] = await Promise.all([
      // B175 — analytics counter excludes voided violations.
      supabase.from('violations').select('property,created_at,tow_ticket_generated,violation_type,driver_name').eq('is_confirmed', true).is('voided_at', null).in('property', propNames).gte('created_at', startDate.toISOString()),
    ])

    // 🔴 LIVE TRUNCATION, MEASURED 2026-12-08. This read is
    // `.in('property', propNames)` across every A1 property over the
    // analytics window: 4,321 visitor passes for the 6-month default
    // against PostgREST's 1,000-row cap. It was returning 23% of the
    // data and `passCount = pData?.length` reported that as the total,
    // with the per-month histogram built from the same quarter.
    //
    // The filter named `property`, not `company`, which is why neither
    // I nor the gate's live-candidate list spotted it: a `.in()` over
    // every property IS a company-wide read wearing a property filter.
    let passCount: number | null = 0
    const passMonthMap: Record<string, number> = {}
    const passRead = await pageAll<{ created_at: string }>((from, to) =>
      supabase.from('visitor_passes')
        .select('created_at', { count: 'exact' })
        .in('property', propNames)
        .gte('created_at', startDate.toISOString())
        .range(from, to))
    if (passRead.error || passRead.incomplete) {
      console.error('[CA analytics passes] not complete —', {
        rows: passRead.rows.length, expected: passRead.expected, error: passRead.error,
      })
      // null, not the short number. A visitor-pass total is the kind of
      // figure an operator quotes to a client; a quarter of it looks
      // entirely plausible and nothing on the screen would contradict it.
      passCount = null
    } else {
      passCount = passRead.rows.length
      passRead.rows.forEach(p => { const k = mk(new Date(p.created_at)); passMonthMap[k] = (passMonthMap[k] || 0) + 1 })
    }

    const viols = vData || []
    const byProp: Record<string, { violations: number; tows: number }> = {}
    const byMonthMap: Record<string, number> = {}
    const byType: Record<string, number> = {}
    // B58: removed byDriver aggregate — was computed but never rendered.
    // Driver-performance UI was the orphan consumer of the now-deleted
    // DRIVER_PERFORMANCE_REPORTS flag. If a real driver-performance chart
    // gets built later, re-introduce the aggregate as part of that work.
    viols.forEach((v: any) => {
      const p = v.property || 'Unknown'
      byProp[p] = byProp[p] || { violations: 0, tows: 0 }
      byProp[p].violations++
      if (v.tow_ticket_generated) byProp[p].tows++
      const k = mk(new Date(v.created_at)); byMonthMap[k] = (byMonthMap[k] || 0) + 1
      // Analytics groupby — bucket by LABEL so old freetext "Fire Lane"
      // rows + new code "fire_lane" rows aggregate together (both resolve
      // to label "Fire Lane" via displayTowReason).
      const t = displayTowReason(v.violation_type); byType[t] = (byType[t] || 0) + 1
    })

    const monthLabels: { label: string; key: string }[] = []
    for (let i = numMonths - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      // TODO: custom format — chart month-short label; needs formatDate variant with month:short only
      monthLabels.push({ label: d.toLocaleString('en-US', { month: 'short' }), key: mk(d) })
    }

    const propertyChartData = Object.entries(byProp).map(([name, d]) => ({ name: name.length > 16 ? name.slice(0, 16) + '…' : name, violations: d.violations, tows: d.tows }))
    const trendData = monthLabels.map(m => ({ month: m.label, violations: byMonthMap[m.key] || 0, passes: passMonthMap[m.key] || 0 }))
    const typeChartData = Object.entries(byType).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => ({ name: name.length > 22 ? name.slice(0, 22) + '…' : name, count }))

    const totalViolations = viols.length
    const totalTows = viols.filter((v: any) => v.tow_ticket_generated).length
    const avgTowRate = totalViolations > 0 ? Math.round((totalTows / totalViolations) * 100) : 0
    // B210 (2026-06-24): pendingDisputes metric removed (dispute flow retired)
    const avgPerProp = totalViolations / Math.max(propertyChartData.length, 1)

    const insights: string[] = []
    propertyChartData.forEach(p => {
      if (propertyChartData.length > 1 && p.violations >= avgPerProp * 2)
        insights.push(`⚠ ${p.name} has ${Math.round(p.violations / avgPerProp)}x more violations than average. Consider adding driver coverage.`)
    })
    if (trendData.length >= 2) {
      const last = trendData[trendData.length - 1], prev = trendData[trendData.length - 2]
      if (prev.passes > 0 && last.passes >= prev.passes * 1.2)
        insights.push(`📈 Visitor traffic up ${Math.round(((last.passes - prev.passes) / prev.passes) * 100)}% — review pass limits.`)
      const lastKey = monthLabels[monthLabels.length - 1]?.key, prevKey = monthLabels[monthLabels.length - 2]?.key
      const lv = viols.filter((v: any) => mk(new Date(v.created_at)) === lastKey)
      const pv = viols.filter((v: any) => mk(new Date(v.created_at)) === prevKey)
      const ltr = lv.length > 0 ? lv.filter((v: any) => v.tow_ticket_generated).length / lv.length : null
      const ptr = pv.length > 0 ? pv.filter((v: any) => v.tow_ticket_generated).length / pv.length : null
      if (ltr !== null && ptr !== null && ptr > 0 && ltr < ptr * 0.9) insights.push('✅ Tow rate declining — enforcement is working!')
    }
    // B210 (2026-06-24): "Dispute rate elevated" insight + pendingDisputes
    // shorthand field removed (dispute flow retired).
    if (insights.length === 0) insights.push('✅ Everything looks normal. No anomalies detected.')

    setCAAnalytics({ propertyChartData, trendData, typeChartData, totalViolations, avgTowRate, passCount, insights })
    setAnalyticsLoaded(true)
  }

  function openTicketFor(v: any) {
    setTicketTarget(v); setExpandedTicketId(v.id)
    setSelectedStorage(''); setTowFee(''); setMileage(''); setVin('')
  }

  // B182 — replaces the legacy reprintTicket() that rendered a divergent
  // CA-portal popup (price-carrying) with a thin wrapper around the
  // canonical public capability URL. Mints a fresh 90-day token via
  // set_violation_view_token (B178 SECURITY DEFINER RPC) and either
  // opens the URL in a new tab (view) or copies it to the clipboard
  // (copy). The capability URL is the priced motorist + facility view —
  // same data the operator shared at issue time. PMs see the price-
  // stripped view at /ticket/pm/[id] (different route, different RPC,
  // separate auth path).
  async function viewOrCopyPublicTicket(v: { id: number }, mode: 'view' | 'copy') {
    try {
      const { data: tokenResult, error: tokenErr } = await supabase.rpc('set_violation_view_token', { p_violation_id: v.id })
      if (tokenErr) {
        alert('Failed to mint ticket link: ' + tokenErr.message)
        return
      }
      const result = tokenResult as { ok?: boolean; token?: string; error?: string } | null
      if (!result || !result.ok || !result.token) {
        alert('Failed to mint ticket link: ' + (result?.error ?? 'unknown'))
        return
      }
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://shieldmylot.com'
      const url = `${appUrl}/ticket/view/${result.token}`
      if (mode === 'view') {
        window.open(url, '_blank', 'noopener,noreferrer')
      } else {
        try {
          await navigator.clipboard.writeText(url)
        } catch {
          alert('Copy unavailable — public ticket URL: ' + url)
        }
      }
    } catch (e) {
      alert('Failed to mint ticket link: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  async function generateTicket() {
    if (!ticketTarget) return
    const storage = storageFacilities.find(s => String(s.id) === selectedStorage)
    const tw = window.open('', '_blank')
    if (!tw) return
    const v = ticketTarget
    const total = (parseFloat(towFee || '0') + parseFloat(mileage || '0')).toFixed(2)

    // B120 — resolve company TDLR for the licensing block. VSF comes
    // directly from the selected storage (already in scope).
    // driver_license: snapshot is set by the driver portal at insert;
    // for CA-issued tickets it's typically null → renders nothing.
    let companyTdlr: string | null = null
    try {
      if (role?.company) {
        const { data: c } = await supabase
          .from('companies')
          .select('tdlr_license_number')
          .ilike('name', role.company)
          .maybeSingle()
        companyTdlr = (c?.tdlr_license_number as string | null) || null
      }
    } catch (e) {
      console.error('[B120 live-ticket TDLR fetch]', (e as Error).message)
    }
    const facilityVsf: string | null = (storage?.vsf_license_number as string | null) || null
    // Capability-URL ticket view (mirrors driver/page.tsx generateTicket).
    // 90-day expiry; recipient clicks URL → /ticket/view/<token> →
    // sees rich hosted view. Failure non-fatal: Share / Copy buttons
    // and the mailto body's "View online" line are skipped.
    let viewUrl = ''
    if (ticketTarget?.id) {
      const { data: tokenResult, error: tokenErr } = await supabase.rpc('set_violation_view_token', { p_violation_id: ticketTarget.id })
      if (tokenErr) {
        console.error('[tow-ticket-view] set_violation_view_token failed:', tokenErr.message)
      } else if (tokenResult && typeof tokenResult === 'object' && 'token' in tokenResult) {
        viewUrl = `https://shieldmylot.com/ticket/view/${(tokenResult as { token: string }).token}`
      } else if (tokenResult && typeof tokenResult === 'object' && 'error' in tokenResult) {
        console.error('[tow-ticket-view] set_violation_view_token returned error:', (tokenResult as { error: string }).error)
      }
    }
    const storageEmail = storage?.email ? encodeURIComponent(storage.email) : ''
    const mailSubject = encodeURIComponent(`Tow Ticket - ${v.plate}`)
    const mailBody = encodeURIComponent([
      `TOW TICKET — ${role?.company || ''}`,
      `Date/Time: ${formatTimestamp(v.created_at)}`,
      `${observedRecordedFull(v.observed_at, v.created_at)}`,
      `Ticket #: ${String(v.id).substring(0, 8).toUpperCase()}`,
      ``,`VEHICLE`,`Plate: ${v.plate}`,
      // B78: Family-2 source + graceful omission, matches the HTML template
      // above. VIN line removed (never captured; the `vin` identifier wasn't
      // even a state var in CA portal — line was a latent ReferenceError).
      `Vehicle: ${[v.vehicle_year, v.vehicle_make, v.vehicle_model, v.vehicle_color].filter(Boolean).join(' ') || '—'}`,
      ``,`VIOLATION`,
      `Type: ${displayTowReason(v.violation_type)}`,`Location: ${v.location || '—'}`,
      `Property: ${v.property || '—'}`,`${correctionNotesLabel(v)}: ${v.notes || 'None'}`,
      ``,`STORAGE / IMPOUND`,`Facility: ${storage?.name || '—'}`,
      `Address: ${storage?.address || '—'}`,`Phone: ${storage?.phone || '—'}`,
      ``,`AUTHORIZED BY`,`Company: ${role?.company || '—'}`,
      ``,`FEES`,`Tow Fee: $${parseFloat(towFee || '0').toFixed(2)}`,
      `Mileage Fee: $${parseFloat(mileage || '0').toFixed(2)}`,`Total Due: $${total}`,
      // Capability-URL link (skipped if viewUrl empty — RPC failure).
      ...(viewUrl ? [``, `VIEW FULL TICKET ONLINE (with photos):`, viewUrl] : []),
    ].join('\n'))
    const photosHtml = v.photos?.length
      ? `<div style="margin-top:20px"><p style="font-weight:bold;margin-bottom:8px">EVIDENCE PHOTOS</p><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">${v.photos.map((u: string, pi: number) => {
          // "Added later by X on Y" prints on the paper ticket too. A
          // photo attached after the fact is a different kind of
          // evidence, and the printed ticket is the copy that ends up
          // in a file.
          const added = addedLaterLabel((v.photo_meta ?? [])[pi] ?? { id: pi, photo_url: u })
          return `<div><img src="${u}" style="width:100%;border-radius:4px;border:1px solid #ddd" onerror="this.style.display='none'">${added ? `<div style="font-size:9px;color:#666;margin-top:2px">${added}</div>` : ''}</div>`
        }).join('')}</div></div>`
      : ''
    tw.document.write(`<!DOCTYPE html><html><head><title>Tow Ticket — ${v.plate}</title><style>
      *{box-sizing:border-box;margin:0;padding:0}
      body{font-family:Arial,sans-serif;padding:28px;max-width:680px;margin:0 auto;color:#111;font-size:13px}
      .hdr{display:flex;align-items:center;gap:14px;margin-bottom:22px;padding-bottom:14px;border-bottom:3px solid #C9A227}
      .logo{width:64px;height:64px;border-radius:8px;border:2px solid #C9A227;object-fit:contain}
      .sec{margin-bottom:18px}.sh{font-size:10px;font-weight:bold;text-transform:uppercase;letter-spacing:.08em;color:#777;margin-bottom:8px;padding-bottom:3px;border-bottom:1px solid #eee}
      .g2{display:grid;grid-template-columns:1fr 1fr;gap:8px}
      .f label{font-size:10px;font-weight:bold;color:#555;text-transform:uppercase;letter-spacing:.05em;display:block}
      .f span{font-size:13px;color:#111;display:block;margin-top:1px}
      .plate{font-family:"Courier New",monospace;font-size:22px;font-weight:bold}
      .warn{background:#fff3cd;border:1px solid #e6b800;border-radius:5px;padding:9px 12px;font-size:11px;margin-bottom:16px}
      .sig-wrap{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:28px}
      .sig-line{border-top:1px solid #555;padding-top:5px;font-size:10px;color:#666;margin-top:36px}
      .ftr{margin-top:20px;padding-top:10px;border-top:2px solid #C9A227;font-size:10px;color:#888;text-align:center}
      @media print{.no-print{display:none}body{padding:18px}}
    </style></head><body>
      <div class="hdr">
        <img src="${getCachedLogoUrl(localStorage.getItem('company_logo'))}" class="logo" alt="" onerror="this.style.display='none'">
        <div>
          <div style="font-size:20px;font-weight:bold">${role?.company || 'Tow Service'}</div>
          <div style="font-size:15px;font-weight:bold;color:#C9A227;margin-top:3px">TOW TICKET</div>
        </div>
        <div style="margin-left:auto;text-align:right">
          <div style="font-size:10px;color:#888">Date / Time</div>
          <div style="font-weight:bold">${formatTimestamp(v.created_at)}</div>
          <div style="font-size:11px;color:#444">${observedRecordedFull(v.observed_at, v.created_at)}</div>
          <div style="font-size:10px;color:#888;margin-top:4px">Ticket #</div>
          <div style="font-weight:bold">${String(v.id).substring(0, 8).toUpperCase()}</div>
        </div>
      </div>
      <div class="warn">⚠ This vehicle has been towed pursuant to Texas Occupations Code Chapter 2308. Contact the storage facility below to recover your vehicle.</div>
      <div class="sec"><div class="sh">Vehicle Information</div><div class="g2">
        <div class="f"><label>License Plate</label><span class="plate">${v.plate}</span></div>
        <div class="f"><label>State</label><span>${v.state || '—'}</span></div>
        ${v.vehicle_year ? `<div class="f"><label>Year</label><span>${v.vehicle_year}</span></div>` : ''}
        ${[v.vehicle_make, v.vehicle_model, v.vehicle_color].filter(Boolean).length ? `<div class="f"><label>Make / Model / Color</label><span>${[v.vehicle_make, v.vehicle_model, v.vehicle_color].filter(Boolean).join('  ·  ')}</span></div>` : ''}
      </div></div>
      <div class="sec"><div class="sh">Violation</div><div class="g2">
        <div class="f"><label>Type</label><span>${displayTowReason(v.violation_type)}</span></div>
        <div class="f"><label>Location / Space</label><span>${v.location || '—'}</span></div>
        <div class="f" style="grid-column:span 2"><label>${correctionNotesLabel(v)}</label><span>${v.notes || 'No additional notes.'}</span></div>
      </div></div>
      <div class="sec"><div class="sh">Property</div><div class="g2">
        <div class="f"><label>Authorized By</label><span>${v.property || '—'}</span></div>
        <div class="f"><label>Company</label><span>${role?.company || '—'}</span></div>
      </div></div>
      <div class="sec"><div class="sh">Tow Operator</div><div class="g2">
        <div class="f"><label>Name</label><span>${v.driver_name || '—'}</span></div>
        ${v.driver_license ? `<div class="f"><label>License #</label><span>${v.driver_license}</span></div>` : ''}
        ${companyTdlr ? `<div class="f"><label>TDLR #</label><span>${companyTdlr}</span></div>` : ''}
      </div></div>
      <div class="sec"><div class="sh">Storage / Impound</div><div class="g2">
        <div class="f"><label>Facility</label><span>${storage?.name || '—'}</span></div>
        <div class="f"><label>Phone</label><span>${storage?.phone || '—'}</span></div>
        <div class="f" style="grid-column:span 2"><label>Address</label><span>${storage?.address || '—'}</span></div>
        ${facilityVsf ? `<div class="f" style="grid-column:span 2"><label>VSF #</label><span>${facilityVsf}</span></div>` : ''}
      </div></div>
      ${(parseFloat(towFee || '0') > 0 || parseFloat(mileage || '0') > 0) ? `
      <div class="sec"><div class="sh">Fees</div><div class="g2">
        ${parseFloat(towFee || '0') > 0 ? `<div class="f"><label>Tow Fee</label><span>$${parseFloat(towFee).toFixed(2)}</span></div>` : ''}
        ${parseFloat(mileage || '0') > 0 ? `<div class="f"><label>Mileage Fee</label><span>$${parseFloat(mileage).toFixed(2)}</span></div>` : ''}
        <div class="f"><label>Total Due</label><span style="font-size:16px;font-weight:bold">$${total}</span></div>
      </div></div>` : ''}
      ${photosHtml}
      <div class="sig-wrap"><div><div class="sig-line">Authorized Signature</div></div><div><div class="sig-line">Date</div></div></div>
      <div class="ftr">${role?.company || ''}<br>Generated ${formatTimestamp(new Date())}</div>
      <div class="no-print" style="margin-top:20px;display:flex;gap:10px;justify-content:center;flex-wrap:wrap">
        <button onclick="window.print()" style="padding:11px 22px;background:#C9A227;color:#0f1117;font-weight:bold;font-size:13px;border:none;border-radius:7px;cursor:pointer">Print Ticket</button>
        <a href="mailto:${storageEmail}?subject=${mailSubject}&body=${mailBody}" style="padding:11px 22px;background:#1e3a5f;color:#fff;font-weight:bold;font-size:13px;border-radius:7px;text-decoration:none;display:inline-flex;align-items:center">Email Ticket</a>
        ${viewUrl ? `<button onclick="if(navigator.share){navigator.share({title:'Tow Ticket',text:'Tow ticket for plate ${v.plate}',url:'${viewUrl}'}).catch(()=>{})}else{alert('Sharing not supported on this device. Use Email or Copy Link.')}" style="padding:11px 22px;background:#2e7d32;color:#fff;font-weight:bold;font-size:13px;border:none;border-radius:7px;cursor:pointer">Share</button>` : ''}
        ${viewUrl ? `<button onclick="navigator.clipboard.writeText('${viewUrl}').then(()=>{var b=event.target;var t=b.textContent;b.textContent='Copied!';setTimeout(function(){b.textContent=t},1500)})" style="padding:11px 22px;background:#555;color:#fff;font-weight:bold;font-size:13px;border:none;border-radius:7px;cursor:pointer">Copy Link</button>` : ''}
        <button onclick="window.close()" style="padding:11px 22px;background:#333;color:#fff;font-size:13px;border:none;border-radius:7px;cursor:pointer">Close</button>
      </div>
    </body></html>`)
    tw.document.close()
    if (ticketTarget?.id && storage) {
      // B178 — direct UPDATE of tow_* columns on a confirmed violation
      // is now denied by the tightened RLS (USING is_confirmed = false).
      // Route through stamp_tow_ticket SECURITY DEFINER RPC (mirrors
      // the driver-portal refactor; same body gate + canonical facility
      // lookup).
      const { data: stampResult, error: stampErr } = await supabase.rpc('stamp_tow_ticket', {
        p_violation_id: ticketTarget.id,
        p_storage_facility_id: storage.id,
        p_tow_fee: parseFloat(towFee || '0') || null,
      })
      if (stampErr) {
        console.error('[B178 stamp_tow_ticket] RPC error:', stampErr.message)
      } else {
        const result = stampResult as { ok?: boolean; violation?: Record<string, unknown>; error?: string }
        if (!result?.ok || !result.violation) {
          console.error('[B178 stamp_tow_ticket] refused:', result?.error)
        } else {
          const updated = result.violation as Record<string, unknown>
          setViolations((prev: any[]) => prev.map((v: any) => v.id === ticketTarget.id ? { ...v, ...updated } : v))
          setTicketTarget((prev: any) => prev ? { ...prev, ...updated } : null)
        }
      }
    }
  }

  function renderTicketForm() {
    if (!ticketTarget) return null
    return (
      <div style={{ background:'#0d1520', border:'2px solid #C9A227', borderRadius:'10px', padding:'16px', marginTop:'12px' }}>
        <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'14px', margin:'0 0 14px' }}>
          Generate Tow Ticket — <span style={{ fontFamily:'Courier New' }}>{ticketTarget.plate}</span>
        </p>
        <label style={lbl}>Storage Facility *</label>
        <select value={selectedStorage} onChange={e => setSelectedStorage(e.target.value)} style={inp}>
          <option value=''>Select storage facility...</option>
          {storageFacilities.map((s, i) => <option key={i} value={s.id}>{s.name} — {s.address}</option>)}
        </select>
        <label style={lbl}>VIN</label>
        <input value={vin} onChange={e => setVin(e.target.value)} placeholder="17-character VIN" style={inp} />
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px' }}>
          <div>
            <label style={lbl}>Tow Fee ($)</label>
            <input type="number" value={towFee} onChange={e => setTowFee(e.target.value)} placeholder="0.00" style={inp} />
          </div>
          <div>
            <label style={lbl}>Mileage Fee ($)</label>
            <input type="number" value={mileage} onChange={e => setMileage(e.target.value)} placeholder="0.00" style={inp} />
          </div>
        </div>
        {(towFee || mileage) && (
          <p style={{ color:'#C9A227', fontSize:'12px', margin:'-6px 0 10px', textAlign:'right', fontWeight:'bold' }}>
            Total: ${(parseFloat(towFee || '0') + parseFloat(mileage || '0')).toFixed(2)}
          </p>
        )}
        <div style={{ display:'flex', gap:'8px' }}>
          <button onClick={generateTicket} disabled={!selectedStorage}
            style={{ flex:1, padding:'11px', background:!selectedStorage ? '#2a2f3d' : '#C9A227', color:!selectedStorage ? '#555' : '#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:!selectedStorage ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
            Print Tow Ticket
          </button>
          <button onClick={() => { setTicketTarget(null); setExpandedTicketId(null) }}
            style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
            Close
          </button>
        </div>
      </div>
    )
  }

  // printQRSign extracted to app/lib/qr-print.ts (2026-07-16) so the
  // manager portal can share it. Both portals import from the same
  // module; a fix in one file benefits both surfaces.

  // CA CRM Slice 1: bulk print all per-property QR signs into a single
  // multi-page print doc. Reuses each per-property QR canvas dataURL
  // exactly like the single-QR printQRSign above; page-break-after
  // between cards gives the browser one page per property. No new
  // deps — browser Print dialog handles the PDF export.
  function printAllPropertyQRSigns() {
    // Bulk QR reads from the always-mounted hidden mount at the end of the
    // main render (id="qr-bulk-<propId>"). Prior code read `qr-<propId>`,
    // which never existed AND only mounted under the QR Codes tab —
    // double bug. Hidden mount keeps DOM stable regardless of activeTab.
    //
    // 2026-07-15 QR cluster — parity with printQRSign single-sign path
    // (Bug 3 fallback URL added). Bulk-print is visitor-only today; if
    // resident bulk-print gets added, parameterize the same way as
    // printQRSign (kind='resident' swaps header/subhead/note/no-warn).
    const cards: string[] = []
    for (const prop of properties || []) {
      const canvasId = `qr-bulk-${prop.id}`
      const container = document.getElementById(canvasId)
      const canvas = container?.querySelector('canvas') as HTMLCanvasElement | null
      if (!canvas) continue
      const dataUrl = canvas.toDataURL('image/png')
      // Reconstruct the URL so the fallback text matches what's encoded
      // in the QR. Mirrors the single-sign path (visitor QR URL shape).
      const url = `${BASE_URL}/visitor?property=${encodeURIComponent(prop.name)}`
      // 🔴 The card comes from buildQRCardHtml now, not a second copy of
      // the markup. This template had the visitor strings written out
      // ("Visitor Parking", "Required before parking", the tow warning)
      // while printQRSign read the same strings from qrSignCopy — two
      // sources for one sign, which is how the June cluster happened.
      cards.push(buildQRCardHtml({
        kind: 'visitor',
        company: role?.company || undefined,
        dataUrl,
        title: prop.name,
        subtitle: prop.address || '',
        url,
      }))
    }
    if (cards.length === 0) return
    const tw = window.open('', '_blank')
    if (!tw) return
    tw.document.write(`<!DOCTYPE html><html><head><title>All Property QR Signs</title><style>
      *{box-sizing:border-box;margin:0;padding:0}
      body{font-family:Arial,sans-serif;background:white;padding:20px}
      .card{max-width:380px;width:100%;text-align:center;border:3px solid #C9A227;border-radius:16px;padding:32px;margin:20px auto;page-break-after:always}
      .card:last-of-type{page-break-after:auto}
      .hdr{background:#0f1117;border-radius:8px;padding:12px;margin-bottom:20px}
      .note{background:#fff3cd;border:1px solid #ffc107;border-radius:6px;padding:10px;margin-top:14px}
      .warn{background:#f8d7da;border:1px solid #f5c6cb;border-radius:6px;padding:10px;margin-top:10px}
      @media print{body{padding:0}}
    </style></head><body>
      ${cards.join('')}
      <script>window.onload=function(){window.print()}</script>
    </body></html>`)
    tw.document.close()
  }

  const tab = (t: string): React.CSSProperties => ({
    flex:1, padding:'8px', border:'none', borderRadius:'6px',
    cursor:'pointer', fontWeight:'bold', fontSize:'11px',
    background: activeTab === t ? '#C9A227' : '#1e2535',
    color: activeTab === t ? '#0f1117' : '#888',
    fontFamily:'Arial, sans-serif'
  })

  const inp: React.CSSProperties = {
    display:'block', width:'100%', marginTop:'6px', marginBottom:'10px',
    padding:'9px 10px', background:'#1e2535', border:'1px solid #3a4055',
    borderRadius:'6px', color:'white', fontSize:'12px', boxSizing:'border-box'
  }

  const lbl: React.CSSProperties = {
    color:'#aaa', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.08em'
  }

  // ⚠ DEPRECATED 2026-08-08 — do NOT route new failure messages here.
  //
  // WHAT THE SNIFFER CONCEALED
  //   `isErr = msg.startsWith('Error') || msg.includes('failed')` is
  //   text sniffing. It rendered swift-handler's "User not found"
  //   response as GREEN for the life of the product — hiding TOTAL
  //   failure of user deactivation across three roles (mgr, LA, and
  //   via createUser rollback: resident). The auth ban never landed;
  //   the CA UI said it did. The bug was invisible to development,
  //   support, and every subscriber, and was only surfaced when
  //   toggleDriverActive (1d08135) was built with explicit severity
  //   and immediately raised RED "User not found" on the same
  //   handler-code the sniffer had been calling green.
  //
  // WHAT TO USE INSTEAD
  //   The `driverActionResult` / `userActionResult` pattern:
  //     const [xActionResult, setXActionResult] =
  //       useState<{ text: string; severity: 'ok' | 'error' } | null>(null)
  //   Rendered with color set explicitly from `severity`. Never a
  //   substring match on `text`. The CALLER passes the severity
  //   because only the caller knows what happened.
  //
  //   Pattern reference:
  //     - 1d08135 (toggleDriverActive) — first honest reporter
  //     - Aug 8 §6 Commit A — toggleUserActive + createUser rollback
  //
  // ACCEPTABLE USE
  //   Info-only, cannot-fail status text ("Loading…", "Saving…",
  //   informational counts). Never the outcome of a handler call
  //   that has a failure path.
  //
  // MIGRATION
  //   Remaining `setUserMsg` / `setDriverMsg` / `setFacilityMsg` /
  //   `setResetPwMsg` call sites are being swept per Option B —
  //   pair each family's msg state with an ActionResult state,
  //   route outcomes through the ActionResult banner, keep msgBox
  //   only for status text. See
  //   docs/backlog/ca-msgbox-severity-derived-from-text.md (RED).
  //
  // GENERAL RULE (memory: feedback_severity_from_text_hides_downstream_failures)
  //   "A UI that derives severity from message text will eventually
  //    show green on failure — and when it does, it hides the
  //    failure of whatever it reports on. The cost isn't a
  //    mislabeled banner; it's every defect downstream of that
  //    banner going unobserved."
  // ── 🔴 SEVERITY IS PASSED, NOT INFERRED FROM THE TEXT ────────────
  // 2026-09-16: the duplicate-name rejection —
  //   "A property named 'test add 3' already exists at Test-LEGACY."
  // — rendered GREEN, next to a 409 in the console, because it starts
  // with neither "Error" nor contains "failed". The words said rejected
  // and the colour said saved, and colour is what people read when they
  // are moving fast.
  //
  // Text-sniffing severity fails for every message written in plain
  // language, which is every message we deliberately rewrote to BE in
  // plain language — the friendlier the copy, the more likely it is
  // mis-styled. (feedback_severity_from_text_hides_downstream_failures)
  //
  // `kind` is explicit at the call site. The text heuristic remains
  // ONLY as the fallback for callers that have not been converted, so
  // this change cannot regress a site it did not touch.
  const msgBox = (msg: string, kind?: 'success' | 'error') => {
    const isErr = kind ? kind === 'error' : (msg.startsWith('Error') || msg.includes('failed'))
    return (
      <div style={{ background: isErr ? '#3a1a1a' : '#1a3a1a', border: `1px solid ${isErr ? '#b71c1c' : '#2e7d32'}`, borderRadius:'8px', padding:'10px 12px', marginBottom:'10px' }}>
        <p style={{ color: isErr ? '#f44336' : '#4caf50', fontSize:'12px', margin:'0', whiteSpace:'pre-wrap', wordBreak:'break-all' }}>{msg}</p>
      </div>
    )
  }

  const addBtn = (label: string, onClick: () => void) => (
    <button onClick={onClick}
      style={{ width:'100%', padding:'11px', background:'#1e2535', color:'#C9A227', border:'1px dashed #C9A227', borderRadius:'8px', cursor:'pointer', fontSize:'13px', fontWeight:'bold', fontFamily:'Arial', marginBottom:'12px' }}>
      {label}
    </button>
  )

  const logoUploadBtnStyle: React.CSSProperties = { background:'#1a1f2e', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'8px', padding:'8px 14px', fontSize:'12px', cursor:'pointer', whiteSpace:'nowrap', flexShrink:0, fontFamily:'Arial' }
  const logoField = (value: string, onChange: (url: string) => void, pathPrefix: string, slot: string) => (
    <div>
      <label style={lbl}>Logo URL — paste a URL or upload an image file</label>
      <div style={{ display:'flex', gap:'6px', alignItems:'center', marginTop:'6px', marginBottom:'4px' }}>
        <input value={value} onChange={e => onChange(e.target.value)} placeholder="https://..." style={{ ...inp, marginTop:0, marginBottom:0, flex:1 }} />
        <label style={logoUploadBtnStyle}>
          ↑ Upload Logo
          <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" style={{ display:'none' }}
            onChange={e => { const f = e.target.files?.[0]; if (f) uploadLogo(f, pathPrefix, slot, onChange); e.target.value = '' }} />
        </label>
      </div>
      {logoUploadMsg[slot] && <p style={{ color: logoUploadMsg[slot].includes('fail') || logoUploadMsg[slot].includes('exceed') ? '#f44336' : logoUploadMsg[slot] === 'Uploading...' ? '#C9A227' : '#4caf50', fontSize:'11px', margin:'2px 0 4px' }}>{logoUploadMsg[slot]}</p>}
      {value && <img src={value} alt="Logo preview" style={{ maxHeight:'60px', objectFit:'contain', display:'block', marginTop:'6px', marginBottom:'10px', borderRadius:'4px', border:'1px solid #2a2f3d' }} />}
      {!value && <div style={{ marginBottom:'10px' }} />}
    </div>
  )

  if (loading) return (
    <main style={{ minHeight:'100vh', background:'#0f1117', display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'Arial, sans-serif' }}>
      <p style={{ color:'#888' }}>Loading...</p>
    </main>
  )


  const fvs = filteredViolations()
  const isCA = role?.role === 'company_admin'

  return (
    <main style={{ minHeight:'100vh', background:'#0f1117', fontFamily:'Arial, sans-serif', padding:'20px' }}>
      {/* Desktop responsive Wave 1 (2026-06-26): swap inline
          maxWidth:540px+margin:auto for .portal-container utility class.
          Mobile (<1024px) byte-identical at 540px; lg+ widens to 1280px
          so wide desktop monitors use the screen real estate instead of
          pinning the subscriber-facing surface to a phone-width column. */}
      <div className="portal-container">

        {/* B66.5 commit 4.3: past_due banner (REPLACES the prior B65.2-era
            inline accountSuspended banner — suspended is now a hard redirect
            handled in mount logic; past_due is the new banner-only stage). */}
        {pastDueBanner && <PastDueBanner {...pastDueBanner} />}

        {/* Centered branding block — HIDDEN behind CA_CRM_REDESIGN per v4 IA.
            Company identity still surfaces via the box at :3248 below.
            Change-logo affordance moves to Audit/Settings surface (post-launch). */}
        {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
        {!CA_CRM_REDESIGN && <div style={{ marginBottom:'16px', textAlign:'center' }}>
          <img src={resolvedLogo} alt={role?.company || 'ShieldMyLot'}
            style={{ width:'60px', height:'60px', borderRadius:'10px', border:'2px solid #C9A227', display:'block', margin:'0 auto 8px' }}
            onError={e => { (e.target as HTMLImageElement).style.display = 'none' }} />
          <h1 style={{ color:'#C9A227', fontSize:'22px', fontWeight:'bold', margin:'0' }}>{role?.company || 'ShieldMyLot'}</h1>
          <p style={{ color:'#888', fontSize:'13px', margin:'4px 0 0' }}>Company Admin Portal</p>
          {/* Change-logo chip was previously nested here inside the
              !CA_CRM_REDESIGN wrapper AND gated on CA_CRM_REDESIGN —
              dead code since flag flip. Now lives in the compact
              company-info bar below (visible on every CRM tab). */}
        </div>}

        <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'12px 16px', marginBottom:'14px', display:'flex', justifyContent:'space-between', alignItems:'center', gap:'12px' }}>
          {/* Logo thumbnail — surfaces the company's uploaded logo on
              every tab and doubles as the entry-point for the Change
              logo affordance. Wiring mirrors the working `logoField`
              helper at :3271 verbatim: no htmlFor + no input id,
              native label-child association only; sync onChange that
              calls uploadLogo without await. Prior async + htmlFor
              shape had onChange never firing (picker opened but no
              change event landed). Load-bearing for A1 tow-ticket
              branding — driver/page.tsx:1036 reads
              localStorage.getItem('company_logo') on ticket render. */}
          {CA_CRM_REDESIGN && role?.company && (
            <label title="Click to change your company logo"
              style={{ position:'relative', flexShrink:0, cursor:'pointer', display:'block' }}>
              <img src={resolvedLogo} alt={role?.company || 'Company logo'}
                onError={e => { (e.target as HTMLImageElement).style.visibility = 'hidden' }}
                style={{ width:'40px', height:'40px', borderRadius:'8px', border:'1.5px solid #C9A227', background:'#0f1117', objectFit:'cover', display:'block' }} />
              <span style={{ position:'absolute', bottom:'-4px', right:'-4px', background:'#C9A227', color:'#0f1117', fontSize:'9px', fontWeight:'bold', borderRadius:'8px', padding:'1px 5px', fontFamily:'Arial', border:'1.5px solid #161b26' }}>Edit</span>
              <input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"
                style={{ display:'none' }}
                onChange={e => {
                  const f = e.target.files?.[0]
                  if (f) uploadLogo(f, `companies/${String(role.company).toLowerCase().replace(/\s+/g,'-')}-logo`, `ca_company_logo`, (url: string) => saveCompanyLogo(url))
                  e.target.value = ''
                }} />
            </label>
          )}
          <div style={{ flex:1, minWidth:0 }}>
            <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0' }}>{role?.company || 'Company Admin'}</p>
            <p style={{ color:'#aaa', fontSize:'11px', margin:'2px 0 0' }}>{user?.email}</p>
            {/* Tier badges — HIDDEN behind CA_CRM_REDESIGN per v4 IA
                (Plan strip carries tier). */}
            {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
            {!CA_CRM_REDESIGN && (() => {
              const tierType = typeof window !== 'undefined' ? localStorage.getItem('company_tier_type') : null
              const tier = typeof window !== 'undefined' ? localStorage.getItem('company_tier') : null
              if (!tierType && !tier) return null
              const showTheme = (tierType === 'enforcement' && (tier === 'growth' || tier === 'legacy')) ||
                                (tierType === 'property_management' && (tier === 'professional' || tier === 'enterprise'))
              const themeColor = showTheme ? getThemeColor() : null
              return (
                <div style={{ display:'flex', gap:'4px', marginTop:'5px', flexWrap:'wrap' as const, alignItems:'center' }}>
                  {tierType && <span style={{ fontSize:'9px', padding:'1px 6px', borderRadius:'10px', background: tierType === 'enforcement' ? '#1a1230' : '#0e1a2a', color: tierType === 'enforcement' ? '#b39ddb' : '#4fc3f7', border:`1px solid ${tierType === 'enforcement' ? '#7c4dff' : '#0288d1'}`, textTransform:'uppercase' as const, letterSpacing:'0.05em', fontWeight:'bold' }}>{tierType === 'enforcement' ? 'Enforcement' : 'Property Mgmt'}</span>}
                  {tier && <span style={{ fontSize:'9px', padding:'1px 6px', borderRadius:'10px', background:'#1a1f0e', color:'#C9A227', border:'1px solid #C9A227', textTransform:'uppercase' as const, letterSpacing:'0.05em', fontWeight:'bold' }}>{tier}</span>}
                  {themeColor && <span title="Theme color" style={{ width:'12px', height:'12px', borderRadius:'50%', background:themeColor, display:'inline-block', border:'1px solid rgba(255,255,255,0.25)', flexShrink:0 }} />}
                </div>
              )
            })()}
          </div>
          <button onClick={async () => { await supabase.auth.signOut(); window.location.href = '/login' }}
            style={{ padding:'6px 12px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>
            Sign Out
          </button>
        </div>

        {/* Property switcher + selected-property banner — HIDDEN behind
            CA_CRM_REDESIGN per v4 IA (each section has its own property
            filter; global switcher is redundant). */}
        {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
        {!CA_CRM_REDESIGN && properties.length > 1 && (
          <div style={{ marginBottom:'14px' }}>
            <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em' }}>Viewing Property</label>
            <select onChange={e => switchProperty(e.target.value)} value={selectedProperty?.name || ''} style={{ ...inp, marginTop:'6px', fontSize:'13px' }}>
              {properties.map((p, i) => <option key={i} value={p.name}>{p.name}</option>)}
            </select>
          </div>
        )}

        {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
        {!CA_CRM_REDESIGN && selectedProperty && (
          <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'12px 16px', marginBottom:'14px' }}>
            <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0' }}>{selectedProperty.name}</p>
            <p style={{ color:'#aaa', fontSize:'12px', margin:'3px 0 0' }}>{selectedProperty.address || ''}{selectedProperty.pm_name ? ` · ${selectedProperty.pm_name}` : ''}</p>
          </div>
        )}

        {/* Stat tiles — HIDDEN behind CA_CRM_REDESIGN per v4 IA
            (Insights carries the operational metrics). */}
        {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
        {!CA_CRM_REDESIGN && <div style={{ display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:'8px', marginBottom:'14px' }}>
          {[
            { label:'Vehicles', value: stats.total_vehicles === null ? '—' : stats.total_vehicles, color:'#C9A227' },
            { label:'Today', value:stats.violations_today, color:'#f44336' },
            { label:'This Week', value:stats.violations_week, color:'#ff9800' },
            { label:'Visitors', value:stats.active_passes, color:'#4caf50' },
          ].map((s, i) => (
            <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'12px', textAlign:'center' }}>
              <p style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0' }}>{s.label}</p>
              <p style={{ color:s.color, fontSize:'24px', fontWeight:'bold', margin:'4px 0 0', fontFamily:'Courier New' }}>{s.value}</p>
            </div>
          ))}
        </div>}

        {/* B18 resume banner — unfinished drafts from prior tab-closes.
            B38: per-draft Review + Discard controls when N > 1; the
            original two-button shape stays for N == 1. */}
        {unconfirmedDrafts.length > 0 && violationStage !== 'review' && (
          <div style={{ background: '#1a1f2e', border: '1px solid #C9A227', borderRadius: '10px', padding: '12px 14px', marginBottom: '12px' }}>
            <p style={{ color: '#C9A227', fontWeight: 'bold', fontSize: '13px', margin: '0 0 4px' }}>
              {unconfirmedDrafts.length} unfinished violation{unconfirmedDrafts.length === 1 ? '' : 's'}
            </p>
            <p style={{ color: '#aaa', fontSize: '11px', margin: '0 0 10px', lineHeight: '1.5' }}>
              You submitted but didn&apos;t confirm. Review or discard before they expire (24h).
            </p>
            {unconfirmedDrafts.length === 1 ? (
              <div style={{ display: 'flex', gap: '8px' }}>
                <button onClick={reviewOldestDraft}
                  style={{ flex: 1, padding: '8px 12px', background: '#C9A227', color: '#0f1117', fontWeight: 'bold', fontSize: '12px', border: 'none', borderRadius: '6px', cursor: 'pointer', fontFamily: 'Arial' }}>
                  Review oldest
                </button>
                <button onClick={discardAllUnconfirmedDrafts}
                  style={{ padding: '8px 12px', background: '#3a1a1a', color: '#f44336', fontSize: '12px', border: '1px solid #b71c1c', borderRadius: '6px', cursor: 'pointer', fontFamily: 'Arial' }}>
                  Discard all
                </button>
              </div>
            ) : (
              <>
                <div style={{ background: '#0f1117', border: '1px solid #2a2f3d', borderRadius: '6px', padding: '4px', marginBottom: '8px' }}>
                  {unconfirmedDrafts.map(d => (
                    <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 8px', borderBottom: '1px solid #1e2535' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <span style={{ color: '#C9A227', fontFamily: 'Courier New', fontSize: '12px', fontWeight: 'bold', letterSpacing: '0.06em' }}>{d.plate || '—'}</span>
                        <span style={{ color: '#555', fontSize: '11px', marginLeft: '8px' }}>{timeAgo(d.created_at)}</span>
                      </div>
                      <button onClick={() => reviewDraft(d)}
                        style={{ padding: '4px 10px', background: '#C9A227', color: '#0f1117', fontWeight: 'bold', fontSize: '11px', border: 'none', borderRadius: '5px', cursor: 'pointer', fontFamily: 'Arial' }}>
                        Review
                      </button>
                      <button onClick={() => discardSingleDraft(d.id)}
                        style={{ padding: '4px 10px', background: '#3a1a1a', color: '#f44336', fontSize: '11px', border: '1px solid #b71c1c', borderRadius: '5px', cursor: 'pointer', fontFamily: 'Arial' }}>
                        Discard
                      </button>
                    </div>
                  ))}
                </div>
                <button onClick={discardAllUnconfirmedDrafts}
                  style={{ width: '100%', padding: '8px 12px', background: '#3a1a1a', color: '#f44336', fontSize: '12px', border: '1px solid #b71c1c', borderRadius: '6px', cursor: 'pointer', fontFamily: 'Arial' }}>
                  Discard all {unconfirmedDrafts.length}
                </button>
              </>
            )}
          </div>
        )}

        {/* B18 review screen — replaces tabs when active */}
        {violationStage === 'review' && reviewViolation && (
          <ViolationReviewScreen
            violation={reviewViolation}
            videoFileName={violationVideo?.name || null}
            videoDuration={videoDuration}
            busy={reviewBusy}
            onEdit={editFromReview}
            onConfirm={confirmReviewedViolation}
            onDiscard={discardFromReview}
            userRole="company_admin"
            userEmail={role?.email || user?.email || ''}
            onMediaRemoved={refetchReviewViolation}
          />
        )}

        {/* Tabs + tab content — hidden in review mode so the review screen owns focus */}
        {violationStage !== 'review' && (<>
        {/* CA CRM Slice 5 — 6-section top nav behind CA_CRM_REDESIGN.
            Properties · People · Partners · Activity · Insights · Billing.
            Overview stays as its own tab (stat tiles landing surface).
            Track-gated Partners + Activity + PM-specific tabs preserve the
            behavior seen post-ENF_LEGACY-all-on (Legacy sees everything;
            enforcement_only + pm_only see their track-specific set).
            QR Codes / Plan / Bulk Upload / Plate Lookup omitted from new
            nav (their functions re-homed elsewhere or standalone).
            Legacy nav preserved behind `!CA_CRM_REDESIGN`. */}
        {CA_CRM_REDESIGN && (() => {
          const ctx = getCompanyContext()
          const showActivity = hasFeature(FEATURE_FLAGS.VIOLATION_DOCUMENTATION, ctx) === true
          const showPartners = hasFeature(FEATURE_FLAGS.STORAGE_FACILITY_MANAGEMENT, ctx) === true
          const showPMExtras = hasFeature(FEATURE_FLAGS.PROPERTY_MANAGEMENT, ctx) === true
          // Route helper — sets both activeTab and manageSection when needed.
          const goto = (t: string, ms?: string) => {
            setActiveTab(t)
            if (ms) setManageSection(ms as any)
            if (t === 'manage' && !manageLoaded) loadManageData()
          }
          const partnerSelected = activeTab === 'manage' && manageSection === 'storage'
          const propertiesSelected = activeTab === 'manage' && manageSection === 'properties'
          const peopleSelected = activeTab === 'manage' && manageSection === 'users'
          const isSelected = (t: string) => activeTab === t
          const styleFor = (selected: boolean) => ({
            flex:1, padding:'8px 2px', border:'none', borderRadius:'6px',
            cursor:'pointer', fontWeight:'bold' as const, fontSize:'11px',
            background: selected ? '#C9A227' : 'transparent',
            color: selected ? '#0f1117' : '#888',
            fontFamily: 'Arial, sans-serif',
          })
          return (
            <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'14px', flexWrap:'wrap' }}>
              <button style={styleFor(isSelected('overview'))} onClick={() => goto('overview')}>Overview</button>
              <button style={styleFor(propertiesSelected)} onClick={() => goto('manage', 'properties')}>Properties</button>
              <button style={styleFor(peopleSelected)} onClick={() => goto('manage', 'users')}>People</button>
              {showPartners && (
                <button style={styleFor(partnerSelected)} onClick={() => goto('manage', 'storage')}>Storage</button>
              )}
              {showActivity && (
                <button style={styleFor(isSelected('violations'))} onClick={() => goto('violations')}>Activity</button>
              )}
              {/* PM extras — visitor + guest-auth + spaces surface only on
                  PM-track (Legacy also shows post-ENF_LEGACY-all-on). Match the
                  existing tier==='pm_only' gate for now; a Legacy-inclusive
                  gate could use hasFeature(VISITOR_PASS_SELF_SERVICE) but
                  the current gate compiles behavior — leave as-is until the
                  Bar-2 catalog-facing tier-picker rewrite. */}
              {/* 2026-09-04 (Mateo Sep 4 §4) — PM extras key on tier_type
                  not the specific pm_only value. pm_starter is PM too
                  and its subscribers need these tabs (residents, visitors,
                  guest auth, spaces are the tier's core proposition). */}
              {showPMExtras && ctx.tier_type === 'property_management' && (
                <button style={styleFor(isSelected('visitors'))} onClick={() => goto('visitors')}>Visitors</button>
              )}
              {showPMExtras && ctx.tier_type === 'property_management' && (
                <button style={styleFor(isSelected('guest-auth'))} onClick={() => goto('guest-auth')}>Guests</button>
              )}
              {showPMExtras && ctx.tier_type === 'property_management' && (
                <button style={styleFor(isSelected('spaces'))} onClick={() => goto('spaces')}>Spaces</button>
              )}
              {/* Plate activity — CA only. 🔴 MOUNTED IN THE LIVE NAV.
                  The first attempt put it in the !CA_CRM_REDESIGN legacy
                  nav below, which is dead while the flag is true — the
                  SECOND feature lost that way in two days, after the
                  assign-drivers panel on 09-16. Hidden for non-CAs as a
                  courtesy, NOT as the control: ca_plate_activity()
                  refuses a non-CA server-side and E2 proves it. */}
              {isCA && (
                <button style={styleFor(isSelected('plate-activity'))} onClick={() => goto('plate-activity')}>Plate Activity</button>
              )}
              {/* Phase A resident onboarding upload. 🔴 MOUNTED IN THE
                  LIVE NAV, deliberately. The legacy nav below is dead
                  while CA_CRM_REDESIGN is true, and it is where the
                  B113 "Bulk Upload →" link still sits — so that link
                  renders nowhere today and /company_admin/bulk-upload
                  is reachable only by typing the URL. Filed, not fixed
                  here. Two features were already lost to that branch in
                  two days.
                  Shown only when the tenant's flag is on, because a
                  link every CA can see and no CA can use is noise. That
                  is a render decision: the bucket policy, the RPC and
                  both routes each read the flag themselves. */}
              {bulkOnboardingEnabled && (
                <button
                  onClick={() => { window.location.href = '/company_admin/resident-upload' }}
                  style={{ ...styleFor(false), border: '1px solid #C9A227', color: '#C9A227' }}>
                  Resident Upload →
                </button>
              )}
              <button style={styleFor(isSelected('insights'))} onClick={() => goto('insights')}>Insights</button>
              <button style={styleFor(isSelected('billing'))} onClick={() => goto('billing')}>Billing</button>
              {/* Audit — 8th section per Jose's placement lock. Routes to
                  the existing audit-log render (activeTab='manage' +
                  manageSection='auditlog') so no content duplication. */}
              <button style={styleFor(activeTab === 'manage' && manageSection === 'auditlog')}
                onClick={() => goto('manage', 'auditlog')}>Your Activity</button>
            </div>
          )
        })()}
        {/* Legacy nav — preserved behind !CA_CRM_REDESIGN */}
        {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
        {!CA_CRM_REDESIGN && (
        <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'14px' }}>
          <button style={tab('overview')} onClick={() => setActiveTab('overview')}>Overview</button>
          <button style={tab('lookup')} onClick={() => setActiveTab('lookup')}>Plate Lookup</button>
          <button style={tab('violations')} onClick={() => setActiveTab('violations')}>Violations</button>
          {/* 2026-07-02 (per-screen polish #1) — Visitors, Authorized
              Guests, and Spaces are PM-track surfaces. Hidden for
              enforcement_only + legacy CAs. Render-side only; server-
              side track-guards deferred to post-launch pass. */}
          {/* 2026-09-04 (Mateo Sep 4 §4) — legacy-nav PM extras key on
              tier_type not tier. pm_starter is PM and gets these tabs. */}
          {getCompanyContext().tier_type === 'property_management' && (
            <button style={tab('visitors')} onClick={() => setActiveTab('visitors')}>Visitors</button>
          )}
          {/* B214 — manager-vetted multi-week guest authorizations. CA-portal
              variant scans cross-property (all company properties). Form's
              property dropdown sources from CA's own company's ACTIVE
              properties only (Jose lock 2026-06-20). */}
          {getCompanyContext().tier_type === 'property_management' && (
            <button style={tab('guest-auth')} onClick={() => setActiveTab('guest-auth')}>Authorized Guests</button>
          )}
          {/* Spaces v1 commit 4 — CA cross-property single-view tab with
              property selector. Sibling to manager Spaces tab; uses the same
              app/lib/spaces.ts helpers + same 6 RPC mutation surfaces. */}
          {getCompanyContext().tier_type === 'property_management' && (
            <button style={tab('spaces')} onClick={() => setActiveTab('spaces')}>Spaces</button>
          )}
          <button style={tab('qrcodes')} onClick={() => setActiveTab('qrcodes')}>QR Codes</button>
          <button style={tab('manage')} onClick={() => { setActiveTab('manage'); if (!manageLoaded) loadManageData() }}>Manage</button>
          {/* B219 Layer 2b (2026-06-25): Analytics tab button HIDDEN.
              The dashboard moves to the new Insights tab below (always
              visible for CA). JSX block for activeTab==='analytics' is
              intentionally left in place for now — flip the false back
              on or delete the block entirely in a follow-up commit
              after one UAT cycle confirms Insights covers everything.
              Two metrics from Analytics were ported to Insights
              summary chips (avg_tow_rate + visitor_passes); no other
              metric was orphaned. */}
          {false && (role?.role === 'admin' || hasFeature(FEATURE_FLAGS.ADVANCED_ANALYTICS, getCompanyContext()) === true) && (
            <button style={tab('analytics')} onClick={() => setActiveTab('analytics')}>Analytics</button>
          )}
          {/* B219 Layer 2b Insights tab — always visible for CA
              (intentionally NOT tier-gated; insights are the
              operational view every CA should see). */}
          <button style={tab('insights')} onClick={() => setActiveTab('insights')}>Insights</button>
          <button style={tab('plan')} onClick={() => setActiveTab('plan')}>Plan</button>
          <button style={tab('billing')} onClick={() => setActiveTab('billing')}>Billing</button>
          {/* B113: Bulk Upload nav. Tier-gated (Growth+/Professional+) via
              hasFeature; navigates to the standalone /company_admin/bulk-upload
              page rather than setting a tab (the upload flow is a heavier
              interaction that doesn't fit the always-visible tab content
              pattern). Locked at greenlight per Jose's "separate page"
              recommendation.
              B122: styled as a navigation link (gold outline + arrow) rather
              than tab('') which always rendered as a permanently-inactive
              tab and read as "disabled" beside real tab toggles. */}
          {hasFeature(FEATURE_FLAGS.BULK_UPLOAD, getCompanyContext()) === true && (
            <button
              onClick={() => { window.location.href = '/company_admin/bulk-upload' }}
              style={{
                flex: 1, padding: '8px', border: '1px solid #C9A227', borderRadius: '6px',
                cursor: 'pointer', fontWeight: 'bold', fontSize: '11px',
                background: 'transparent', color: '#C9A227', fontFamily: 'Arial, sans-serif',
              }}>
              Bulk Upload →
            </button>
          )}
        </div>
        )}

        {/* ── OVERVIEW ── Behind CA_CRM_REDESIGN: lean to Plan strip only.
             Legacy render preserved behind !flag. */}
        {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
        {activeTab === 'overview' && !CA_CRM_REDESIGN && (
          <div>
            <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
              <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Recent Violations</p>
              {violations.slice(0, 5).length === 0
                ? <p style={{ color:'#555', fontSize:'12px', margin:'0' }}>No violations found</p>
                : violations.slice(0, 5).map((v, i) => (
                  <div key={i} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'8px 0', borderBottom:'1px solid #1e2535' }}>
                    <span style={{ color:'#f44336', fontFamily:'Courier New', fontSize:'13px', fontWeight:'bold' }}>{v.plate}</span>
                    <span style={{ color:'#aaa', fontSize:'12px' }}>{displayTowReason(v.violation_type)}</span>
                    <span style={{ color:'#555', fontSize:'11px' }}>{formatDate(v.created_at)}</span>
                  </div>
                ))
              }
            </div>
            <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px' }}>
              <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Active Visitor Passes</p>
              {passes.length === 0
                ? <p style={{ color:'#555', fontSize:'12px', margin:'0' }}>No active visitor passes</p>
                : passes.map((p, i) => (
                  <div key={i} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'8px 0', borderBottom:'1px solid #1e2535' }}>
                    <span style={{ color:'#f59e0b', fontFamily:'Courier New', fontSize:'13px', fontWeight:'bold' }}>{p.plate}</span>
                    <span style={{ color:'#aaa', fontSize:'12px' }}>{p.visiting_unit}</span>
                    <span style={{ color:'#4caf50', fontSize:'11px' }}>Exp {formatTime(p.expires_at)}</span>
                  </div>
                ))
              }
            </div>
          </div>
        )}

        {/* ── PLATE LOOKUP ── */}
        {activeTab === 'lookup' && (
          <div>
            <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'12px', padding:'22px', marginBottom:'14px' }}>
              <label style={{ color:'#aaa', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.1em' }}>License Plate</label>
              <button onClick={openCamera}
                style={{ width:'100%', padding:'12px', background:'#1a1f2e', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'8px', cursor:'pointer', fontSize:'14px', fontWeight:'bold', marginTop:'8px', marginBottom:'8px', display:'flex', alignItems:'center', justifyContent:'center', gap:'8px', fontFamily:'Arial' }}>
                📷 Scan License Plate
              </button>
              <input value={plate} onChange={e => { setPlate(normalizePlate(e.target.value)); setResult(null); setTicketTarget(null); setScanMsg('') }}
                onKeyDown={e => e.key === 'Enter' && searchPlate()} placeholder="ABC1234" maxLength={10}
                style={{ display:'block', width:'100%', padding:'16px', fontSize:'28px', fontFamily:'Courier New', fontWeight:'bold', letterSpacing:'0.12em', background:'#1e2535', border:'2px solid #3a4055', borderRadius:'10px', color:'white', textAlign:'center', outline:'none', boxSizing:'border-box', textTransform:'uppercase' }}
              />
              {scanMsg && (
                <p style={{ color:'#C9A227', fontSize:'12px', margin:'4px 0 0', fontStyle:'italic' }}>{scanMsg}</p>
              )}
              <button onClick={() => searchPlate()} disabled={searching || !plate}
                style={{ marginTop:'12px', width:'100%', padding:'14px', background:!plate ? '#2a2f3d' : '#C9A227', color:!plate ? '#555' : '#0f1117', fontWeight:'bold', fontSize:'15px', border:'none', borderRadius:'8px', cursor:!plate ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
                {searching ? 'Searching...' : 'Search Plate'}
              </button>

              {result && (() => {
                // B230 Part B — background/border now derived from shared
                // PLATE_STATUS_META so pending + plate_under_review render
                // as amber "under review" (not red) — matches driver
                // enforcement semantics. Prior logic collapsed anything
                // outside authorized/visitor/guest_authorized to red.
                const meta = PLATE_STATUS_META[result.status as PlateStatus]
                return (
                <div style={{ marginTop:'16px', padding:'16px', borderRadius:'10px',
                  background: meta?.bg ?? '#140404',
                  border:`1px solid ${meta?.border ?? '#991b1b'}`
                }}>
                  {result.status === 'authorized' && (
                    <>
                      {/* Spaces v1 PII sweep (Jose 2026-06-21): Unit REMOVED
                          for CA parity with driver. CA users access PII via
                          dedicated tabs (Residents, Manage); the plate-lookup
                          surface is consistent across portals — space and
                          vehicle, not identity. Modal detail emptied. */}
                      <p style={{ color:'#4caf50', fontWeight:'bold', fontSize:'16px', margin:'0 0 12px' }}>✓ AUTHORIZED</p>
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'14px' }}>
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Space</span><br /><span style={{ color:'white', fontSize:'13px' }}>{result.data.space || '—'}</span></div>
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Property</span><br /><span style={{ color:'#4caf50', fontSize:'13px' }}>{result.data.property}</span></div>
                        <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Vehicle</span><br /><span style={{ color:'white', fontSize:'13px' }}>{[result.data.year, result.data.color, result.data.make, result.data.model].filter(Boolean).join(' ') || '—'}</span></div>
                      </div>
                      {/* B71: authorized-plate override. Same flow as driver portal. */}
                      <button onClick={() => setDeclineModal({ authorizedAsList: ['resident'] })}
                        style={{ width:'100%', padding:'11px', background:'#1e2535', color:'#f59e0b', fontWeight:'bold', fontSize:'13px', border:'1px solid #f59e0b', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
                        Cite anyway (reason required)
                      </button>
                    </>
                  )}
                  {/* AP-CASCADE branch 1.5 render: standing authorization.
                      Mirrors CA's resident card shape ("behaves like a
                      resident"). Vehicle + Space show '—' — AP rows carry
                      neither. label is PORTAL-ONLY per RPC role-conditional
                      return; driver never receives it, CA does because
                      this surface is portal-side. Same green + headline +
                      button as resident. authorizedAs:'resident' on the
                      button is safe (modal display context only; not
                      persisted to violations — traced 2026-07-23).
                      PLATE_STATUS_META lookup at line ~3892 supplies the
                      container bg/border via the shared AUTHORIZED_META
                      constant. */}
                  {result.status === 'authorized_plate' && (
                    <>
                      <p style={{ color:'#4caf50', fontWeight:'bold', fontSize:'16px', margin:'0 0 12px' }}>✓ AUTHORIZED</p>
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'14px' }}>
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Space</span><br /><span style={{ color:'white', fontSize:'13px' }}>—</span></div>
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Property</span><br /><span style={{ color:'#4caf50', fontSize:'13px' }}>{result.data.property}</span></div>
                        <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Vehicle</span><br /><span style={{ color:'white', fontSize:'13px' }}>—</span></div>
                        {result.data.label && (
                          <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Label (portal-only)</span><br /><span style={{ color:'#aaa', fontSize:'13px', fontStyle:'italic' }}>{result.data.label}</span></div>
                        )}
                      </div>
                      <button onClick={() => setDeclineModal({ authorizedAsList: ['resident'] })}
                        style={{ width:'100%', padding:'11px', background:'#1e2535', color:'#f59e0b', fontWeight:'bold', fontSize:'13px', border:'1px solid #f59e0b', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
                        Cite anyway (reason required)
                      </button>
                    </>
                  )}
                  {result.status === 'guest_authorized' && (
                    <>
                      {/* B214: vetted multi-week guest authorization. LOUD
                          "DO NOT TOW" banner per Jose 2026-06-20 — same shape
                          as driver portal so CA + driver see identical
                          unambiguous copy when a guest-authorized plate is
                          scanned. */}
                      <p style={{ color:'#3b82f6', fontWeight:'bold', fontSize:'17px', margin:'0 0 8px' }}>✓ AUTHORIZED GUEST</p>
                      <div style={{ background:'#1e3a5f', borderLeft:'4px solid #3b82f6', padding:'12px 14px', borderRadius:'6px', marginBottom:'14px' }}>
                        <p style={{ color:'white', fontSize:'16px', fontWeight:'bold', margin:'0 0 4px', letterSpacing:'0.02em' }}>DO NOT TOW</p>
                        <p style={{ color:'#bfdbfe', fontSize:'12px', margin:'0', lineHeight:'1.5' }}>Manager-authorized guest. Valid through <strong style={{ color:'white' }}>{result.data.end_date}</strong>.</p>
                      </div>
                      {/* Spaces v1 PII sweep (Jose 2026-06-21, STRICT): CA
                          mirror of driver block — Guest name + Visiting Unit
                          + Approved-by REMOVED. non_resident_reason KEPT
                          (why-authorized context). Property kept (operational,
                          not PII). Dates kept. Modal detail keeps only
                          non_resident_reason. */}
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'14px' }}>
                        {result.data.non_resident_reason && (
                          <div style={{ gridColumn:'span 2' }}>
                            <span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Type</span><br />
                            <span style={{ color:'white', fontSize:'13px' }}>{result.data.non_resident_reason}</span>
                          </div>
                        )}
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Property</span><br /><span style={{ color:'#3b82f6', fontSize:'13px', fontWeight:'bold' }}>{result.data.property}</span></div>
                        <div></div>
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Authorized From</span><br /><span style={{ color:'white', fontSize:'13px' }}>{result.data.start_date}</span></div>
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Authorized Through</span><br /><span style={{ color:'#3b82f6', fontSize:'13px', fontWeight:'bold' }}>{result.data.end_date}</span></div>
                      </div>
                      <button onClick={() => setDeclineModal({ authorizedAsList: ['guest'] })}
                        style={{ width:'100%', padding:'11px', background:'#1e2535', color:'#f59e0b', fontWeight:'bold', fontSize:'13px', border:'1px solid #f59e0b', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
                        Cite anyway (reason required)
                      </button>
                    </>
                  )}
                  {/* B230 Part B — pending permit (do-not-tow oversight). */}
                  {result.status === 'pending' && (
                    <>
                      <p style={{ color:'#fbbf24', fontWeight:'bold', fontSize:'16px', margin:'0 0 8px' }}>⏳ UNDER REVIEW — DO NOT TREAT AS UNAUTHORIZED</p>
                      <p style={{ color:'#fef3c7', fontSize:'13px', margin:'0 0 12px', lineHeight:'1.5' }}>{PLATE_STATUS_META['pending' as PlateStatus].pmSubtitle}</p>
                      <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'14px' }}>
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Unit</span><br /><span style={{ color:'white', fontSize:'13px' }}>{result.data.unit ?? '—'}</span></div>
                        <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Property</span><br /><span style={{ color:'#fbbf24', fontSize:'13px' }}>{result.data.property}</span></div>
                        <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Vehicle</span><br /><span style={{ color:'white', fontSize:'13px' }}>{[result.data.year, result.data.color, result.data.make, result.data.model].filter(Boolean).join(' ') || '—'}</span></div>
                      </div>
                    </>
                  )}
                  {/* B230 Part B — plate change under review (do-not-tow oversight). */}
                  {result.status === 'plate_under_review' && (
                    <>
                      <p style={{ color:'#fbbf24', fontWeight:'bold', fontSize:'16px', margin:'0 0 8px' }}>🔁 PLATE CHANGE UNDER REVIEW — DO NOT TREAT AS UNAUTHORIZED</p>
                      <p style={{ color:'#fef3c7', fontSize:'13px', margin:'0 0 12px', lineHeight:'1.5' }}>{PLATE_STATUS_META['plate_under_review' as PlateStatus].pmSubtitle}</p>
                      <div style={{ background:'#0f1117', border:'1px solid #a16207', borderRadius:'8px', padding:'10px 12px', marginBottom:'14px' }}>
                        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', fontSize:'12px' }}>
                          <div>
                            <span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Prior plate</span><br />
                            <span style={{ color:'#aaa', fontFamily:'Courier New', fontSize:'14px' }}>{result.data.old_plate}</span>
                          </div>
                          <div>
                            <span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Requested plate</span><br />
                            <span style={{ color:'#fbbf24', fontFamily:'Courier New', fontSize:'14px', fontWeight:'bold' }}>{result.data.new_plate}</span>
                          </div>
                        </div>
                        {result.data.submitted_at && (
                          <p style={{ color:'#888', fontSize:'11px', margin:'8px 0 0' }}>Submitted {formatDate(result.data.submitted_at)}</p>
                        )}
                      </div>
                    </>
                  )}
                  {/* B230 Part B — declined permit (unauthorized, may tow —
                      but distinct from "expired" so oversight sees the
                      registration-denied context). */}
                  {/* 🔴 The 'declined' and 'expired' headline cards were
                      REMOVED 2026-12-19. Neither can be a verdict any
                      more: an inactive vehicle row is history, and the
                      only inactive status that still ranks is 'pending'.
                      A plate holding nothing but a dead row now reads
                      NO PERMIT FOUND with the registration's fate on the
                      history line below it. Left as dead render branches
                      they would have been two more places capable of
                      printing "⚠ PERMIT EXPIRED" over a live pass. */}
                  {result.status === 'visitor' && (
                    <>
                      {/* Spaces v1 PII sweep (Jose 2026-06-21): Visiting Unit
                          + Visitor Name REMOVED for CA parity with driver.
                          Modal detail emptied. */}
                      <p style={{ color:'#f59e0b', fontWeight:'bold', fontSize:'16px', margin:'0 0 12px' }}>✓ VISITOR PASS ACTIVE</p>
                      <div style={{ marginBottom:'14px' }}>
                        <span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Expires</span><br />
                        <span style={{ color:'#f59e0b', fontWeight:'bold', fontSize:'13px' }}>{formatTimestamp(result.data.expires_at)}</span>
                      </div>
                      <p style={{ color:'#f59e0b', fontSize:'11px', margin:'0 0 12px', fontWeight:'bold' }}>Do not tow for unauthorized status — active visitor pass.</p>
                      {/* B71: location/manner override on active visitor pass. */}
                      <button onClick={() => setDeclineModal({ authorizedAsList: ['visitor'] })}
                        style={{ width:'100%', padding:'11px', background:'#1e2535', color:'#f59e0b', fontWeight:'bold', fontSize:'13px', border:'1px solid #f59e0b', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
                        Cite anyway (reason required)
                      </button>
                    </>
                  )}
                  {result.status === 'otherproperty' && (
                    <>
                      <p style={{ color:'#ff9800', fontWeight:'bold', fontSize:'16px', margin:'0 0 6px' }}>⚠ DIFFERENT PROPERTY</p>
                      <p style={{ color:'#aaa', fontSize:'13px', margin:'0' }}>This plate is registered to <strong style={{ color:'white' }}>{result.data.property}</strong>, not the currently selected property.</p>
                    </>
                  )}
                  {result.status === 'notfound' && (
                    <>
                      <p style={{ color:'#f44336', fontWeight:'bold', fontSize:'16px', margin:'0 0 6px' }}>✗ NO PERMIT FOUND</p>
                      <p style={{ color:'#aaa', fontSize:'13px', margin:'0 0 12px' }}>Plate is not registered. Vehicle may be towed.</p>
                      <button onClick={() => setShowViolation(true)}
                        style={{ width:'100%', padding:'11px', background:'#991b1b', color:'white', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
                        Issue Violation
                      </button>
                    </>
                  )}
                  {/* ── Also on record ───────────────────────────
                      History, never a verdict. Rendered under whatever
                      the verdict was, including under a live visitor
                      pass: the point of the Dec 19 fix is that both
                      facts are visible and the LIVE one is on top. */}
                  {Array.isArray(result.history) && result.history.length > 0 && (
                    <div style={{ marginTop:'12px', paddingTop:'10px', borderTop:'1px solid #2a2f3d' }}>
                      <span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em' }}>Also on record</span>
                      {result.history.map((h: { label: string; plate: string }) => (
                        <div key={h.label} style={{ display:'flex', justifyContent:'space-between', gap:'10px', marginTop:'6px', opacity:0.7 }}>
                          <span style={{ color:'white', fontFamily:'Courier New', fontSize:'13px', fontWeight:'bold' }}>{h.plate}</span>
                          <span style={{ color:'#888', fontSize:'11px' }}>{h.label}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {/* Fallback for unrecognized status. Without this, an
                      unknown status renders blank inside the container.
                      PLATE_STATUS_META lookup at line ~3892 returns
                      undefined for unknown status → bg/border fall back
                      to red defaults (harmless). Body text needs an
                      explicit fallback. Derived from PLATE_STATUS_META
                      keys so adding a status removes it from the fallback
                      set automatically. hasOwnProperty is prototype-safe
                      (`in` matches inherited); `as string` sidesteps TS
                      narrowing the branch to `never` — the value can
                      arrive from an RPC at runtime regardless of compile-
                      time type, which is why the fallback exists. */}
                  {!Object.prototype.hasOwnProperty.call(PLATE_STATUS_META, result.status as string) && (
                    <>
                      <p style={{ color:'#fbbf24', fontWeight:'bold', fontSize:'16px', margin:'0 0 6px' }}>⚠ UNKNOWN RESULT</p>
                      <p style={{ color:'#aaa', fontSize:'13px', margin:'0' }}>Status: <span style={{ fontFamily:'Courier New' }}>{result.status}</span>. Screenshot this and report to support.</p>
                    </>
                  )}
                </div>
                )
              })()}

              {showViolation && (
                <div style={{ marginTop:'14px', background:'#0f0505', border:'1px solid #991b1b', borderRadius:'10px', padding:'16px' }}>
                  <p style={{ color:'#f44336', fontWeight:'bold', fontSize:'14px', margin:'0 0 14px' }}>
                    Issue Violation — <span style={{ fontFamily:'Courier New' }}>{plate}</span>
                  </p>
                  <label style={lbl}>Property *</label>
                  <select value={violation.property} onChange={e => setViolation({ ...violation, property: e.target.value })} style={inp}>
                    <option value=''>Select property...</option>
                    {properties.map((p, i) => <option key={i} value={p.name}>{p.name}</option>)}
                  </select>
                  {/* B71: locked decline-reason banner — symmetric to driver portal.
                      2026-08-04 — copy widened from "Authorized-plate" to
                      "Protected plate" per Finding 3 to match the modal
                      (f4b7d28) + driver banner. Copy honesty across
                      the widened override-gate states. */}
                  {pendingDecline && (
                    <div style={{ background:'#1e1800', border:'1px solid #C9A227', borderRadius:'8px', padding:'10px 12px', marginBottom:'12px' }}>
                      <p style={{ color:'#C9A227', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 4px', fontWeight:'bold' }}>Protected plate override</p>
                      <p style={{ color:'#fbbf24', fontSize:'12px', margin:'0', lineHeight:'1.5' }}>
                        {DECLINE_REASON_LABELS[pendingDecline.reason]}
                      </p>
                      {pendingDecline.note && (
                        <p style={{ color:'#aaa', fontSize:'11px', margin:'4px 0 0', lineHeight:'1.5' }}>“{pendingDecline.note}”</p>
                      )}
                    </div>
                  )}

                  <label style={lbl}>Violation Type *</label>
                  {/* Tow-reason standardization (2026-06-22): inline list
                      REMOVED; renders from app/lib/tow-reasons.ts. Option
                      value = code. RESTRICTED_ON_OVERRIDE filter replaces
                      the old !pendingDecline conditional. */}
                  <select value={violation.type} onChange={e => setViolation({ ...violation, type: e.target.value })} style={inp}>
                    <option value=''>Select type...</option>
                    {TOW_REASONS
                      .filter(r => !(pendingDecline && RESTRICTED_ON_OVERRIDE.has(r.code as TowReasonCode)))
                      .map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
                  </select>
                  {/* pickerHint — form-only helper text, NEVER prints on ticket. */}
                  {(() => {
                    const hint = TOW_REASONS.find(r => r.code === violation.type)?.pickerHint
                    return hint ? <p style={{ color:'#fbbf24', fontSize:'11px', margin:'4px 0 0' }}>{hint}</p> : null
                  })()}
                  <label style={lbl}>Space / Location</label>
                  <input value={violation.location} onChange={e => setViolation({ ...violation, location: e.target.value })} placeholder="e.g. Space A-14, North lot" style={inp} />
                  <label style={lbl}>Notes</label>
                  <textarea value={violation.notes} onChange={e => setViolation({ ...violation, notes: e.target.value })}
                    placeholder="Additional details..." style={{ ...inp, minHeight:'60px', resize:'vertical' as const }} />
                  <label style={lbl}>Vehicle Color (optional)</label>
                  <input value={violation.vehicle_color} onChange={e => setViolation({ ...violation, vehicle_color: e.target.value })} placeholder="e.g. White, Black, Red" style={inp} />
                  <label style={lbl}>Vehicle Make (optional)</label>
                  <input value={violation.vehicle_make} onChange={e => setViolation({ ...violation, vehicle_make: e.target.value })} placeholder="e.g. Toyota, Honda" style={inp} />
                  <label style={lbl}>Vehicle Model (optional)</label>
                  <input value={violation.vehicle_model} onChange={e => setViolation({ ...violation, vehicle_model: e.target.value })} placeholder="e.g. Camry, Civic" style={inp} />
                  <label style={lbl}>Vehicle Year (optional)</label>
                  <input type="number" min={1900} max={new Date().getFullYear() + 1} step={1} value={violation.vehicle_year} onChange={e => setViolation({ ...violation, vehicle_year: e.target.value })} placeholder="e.g. 2020" style={inp} />
                  {(() => {
                    // B42: photo count cap from tier. -1 = unlimited.
                    // Fallback: Starter (3) when localStorage tier is empty — same
                    // asymmetric most-restrictive policy as the driver portal. See
                    // driver/page.tsx for the full rationale.
                    const hasLocalStorageTier = typeof window !== 'undefined' && !!localStorage.getItem('company_tier')
                    const rawCap = Number(getLimit(FEATURE_FLAGS.MAX_PHOTOS_PER_VIOLATION, getCompanyContext()))
                    const photoCap = (hasLocalStorageTier && !isNaN(rawCap)) ? rawCap : 3
                    const photoLabel = photoCap < 0
                      ? 'Photos (optional) — 10MB each'
                      : `Photos (optional) — max ${photoCap} photos, 10MB each`
                    return (
                      <>
                        <label style={lbl}>{photoLabel}</label>
                        <input type="file" accept="image/*" multiple
                          onChange={e => {
                            const newFiles = Array.from(e.target.files || [])
                            for (const f of newFiles) {
                              if (f.size > 10 * 1024 * 1024) { alert(`Photo "${f.name}" exceeds 10MB limit. Please use standard camera mode.`); e.target.value = ''; return }
                            }
                            // B42: batch-reject if adding this batch would exceed the cap.
                            if (photoCap >= 0 && photos.length + newFiles.length > photoCap) {
                              alert(`Photo limit: ${photoCap} max per violation. You have ${photos.length} attached; this batch of ${newFiles.length} would exceed the cap.`)
                              e.target.value = ''
                              return
                            }
                            setPhotos(prev => [...prev, ...newFiles])
                            e.target.value = ''
                          }}
                          style={{ display:'block', width:'100%', marginBottom:'8px', color:'#aaa', fontSize:'12px' }} />
                      </>
                    )
                  })()}
                  {photos.length > 0 && (
                    <div style={{ display:'flex', flexWrap:'wrap', gap:'6px', marginBottom:'10px' }}>
                      {photos.map((f, i) => (
                        <span key={i} style={{ position: 'relative', display: 'inline-block' }}>
                          <img src={URL.createObjectURL(f)} alt={f.name}
                            style={{ width:'60px', height:'60px', objectFit:'cover', borderRadius:'6px', border:'1px solid #3a4055', display:'block' }} />
                          <button onClick={() => setPhotos(prev => prev.filter((_, idx) => idx !== i))}
                            aria-label={`Remove photo ${f.name}`}
                            style={{ position:'absolute', top:'2px', right:'2px', width:'18px', height:'18px', background:'rgba(15,17,23,0.85)', border:'1px solid #3a4055', borderRadius:'50%', color:'#f44336', cursor:'pointer', fontSize:'11px', padding:'0', lineHeight:'1', display:'flex', alignItems:'center', justifyContent:'center' }}>
                            ✕
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                  {(() => {
                    // Phase 2a: video duration cap pulled from tier.
                    const videoMaxSec = Number(getLimit(FEATURE_FLAGS.VIDEO_MAX_DURATION_SECONDS, getCompanyContext())) || 60
                    return (
                      <>
                        <label style={lbl}>Video (optional) — max {videoMaxSec} sec, 150MB</label>
                        <input type="file" accept="video/*"
                          onChange={e => {
                            const file = e.target.files?.[0]
                            if (!file) { setViolationVideo(null); setVideoDuration(null); return }
                            if (file.size > 150 * 1024 * 1024) { alert('Video exceeds 150MB limit. Please use standard camera mode or reduce video quality in camera settings.'); setViolationVideo(null); e.target.value = ''; return }
                            const url = URL.createObjectURL(file)
                            const vid = document.createElement('video')
                            vid.src = url
                            vid.onloadedmetadata = () => {
                              URL.revokeObjectURL(url)
                              if (vid.duration > videoMaxSec) { alert(`Video must be ${videoMaxSec} seconds or less`); setViolationVideo(null); setVideoDuration(null); e.target.value = ''; return }
                              setViolationVideo(file)
                              setVideoDuration(Math.round(vid.duration))
                            }
                          }}
                          style={{ display:'block', width:'100%', marginBottom:'8px', color:'#aaa', fontSize:'12px' }} />
                      </>
                    )
                  })()}
                  {violationVideo && (
                    <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'5px', padding:'6px 10px', marginBottom:'10px' }}>
                      <span style={{ color:'#aaa', fontSize:'11px' }}>🎥 {violationVideo.name.length > 22 ? violationVideo.name.substring(0, 22) + '…' : violationVideo.name}{videoDuration !== null ? ` (${videoDuration}s)` : ''}</span>
                      <button onClick={() => setViolationVideo(null)} style={{ background:'none', border:'none', color:'#f44336', cursor:'pointer', fontSize:'12px', padding:'0 2px' }}>✕</button>
                    </div>
                  )}
                  <div style={{ display:'flex', gap:'8px' }}>
                    <button onClick={submitViolation} disabled={submitting}
                      style={{ flex:1, padding:'11px', background:submitting ? '#555' : '#991b1b', color:'white', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:submitting ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
                      {submitting ? (uploadingVideo ? `Uploading video... ${uploadProgress}%` : 'Submitting...') : 'Submit Violation'}
                    </button>
                    <button onClick={() => { setShowViolation(false); setPendingDecline(null) }}
                      style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
            {ticketTarget && activeTab === 'lookup' && renderTicketForm()}
          </div>
        )}

        {/* ── VIOLATIONS ── */}
        {activeTab === 'violations' && (
          <div>
            {/* CA CRM Slice 4 — Activity CRM filter strip additions
                (property × driver), behind CA_CRM_REDESIGN. Layered on top
                of the existing time × status × search chain via the shared
                filteredViolations() predicate — one source of truth. Voided-
                only-in-all rule (Gate 4 lock) preserved by construction:
                the existing voided predicate runs first, so a voided row
                that would drop under status='open' still drops here even
                if it matches the new property/driver values. All existing
                controls (regenerate / void / view / manage media / export)
                render unchanged below — no new mutation. */}
            {CA_CRM_REDESIGN && (() => {
              // Distinct properties + driver names sourced from the current
              // violations list itself — zero new fetches, exact match with
              // what's filterable. Sorted client-side.
              const propOpts = Array.from(new Set(
                violations.map((v: any) => String(v.property || '').trim()).filter(Boolean)
              )).sort()
              const driverOpts = Array.from(new Set(
                violations.map((v: any) => String(v.driver_name || '').trim()).filter(Boolean)
              )).sort()
              const selectStyle: React.CSSProperties = {
                flex:1, padding:'8px 10px', background:'#1e2535', border:'1px solid #3a4055',
                borderRadius:'8px', color:'white', fontSize:'12px', fontFamily:'Arial',
                boxSizing:'border-box' as const, cursor:'pointer',
              }
              return (
                <div style={{ display:'flex', gap:'8px', marginBottom:'10px', flexWrap:'wrap' }}>
                  <select value={crmActivityPropertyFilter} onChange={e => setCrmActivityPropertyFilter(e.target.value)} style={selectStyle}>
                    <option value="">All properties</option>
                    {propOpts.map(p => <option key={p} value={p}>{p}</option>)}
                  </select>
                  <select value={crmActivityDriverFilter} onChange={e => setCrmActivityDriverFilter(e.target.value)} style={selectStyle}>
                    <option value="">All drivers</option>
                    {driverOpts.map(d => <option key={d} value={d}>{d}</option>)}
                  </select>
                  {(crmActivityPropertyFilter || crmActivityDriverFilter) && (
                    <button onClick={() => { setCrmActivityPropertyFilter(''); setCrmActivityDriverFilter('') }}
                      style={{ padding:'8px 12px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'8px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial' }}>
                      Clear
                    </button>
                  )}
                </div>
              )
            })()}
            <input value={violationSearch} onChange={e => setViolationSearch(e.target.value)}
              placeholder="Search plate, violation type, location..."
              style={{ ...inp, fontSize:'13px', padding:'11px 12px', marginBottom:'10px' }}
            />
            <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'8px' }}>
              {[{k:'today',l:'Today'},{k:'week',l:'This Week'},{k:'sixmonths',l:'6 Months'}].map(f => (
                <button key={f.k} onClick={() => setViolationFilter(f.k)}
                  style={{ flex:1, padding:'8px', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', background:violationFilter === f.k ? '#C9A227' : 'transparent', color:violationFilter === f.k ? '#0f1117' : '#888', fontFamily:'Arial' }}>
                  {f.l}
                </button>
              ))}
            </div>
            {/* B219 Layer 2a status filter strip. Defaults to 'open' per
                A1's "see what's pending" ask. AND-ed with the date strip
                above + search. Voided rows visible only in 'All'. */}
            <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'12px' }}>
              {STATUS_FILTER_OPTIONS.map(f => (
                <button key={f.k} onClick={() => setViolationStatusFilter(f.k)}
                  style={{ flex:1, padding:'8px', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', background:violationStatusFilter === f.k ? '#3b82f6' : 'transparent', color:violationStatusFilter === f.k ? '#fff' : '#888', fontFamily:'Arial' }}>
                  {f.l}
                </button>
              ))}
            </div>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'10px' }}>
              <p style={{ color:'#444', fontSize:'11px', margin:'0' }}>{fvs.length} result{fvs.length !== 1 ? 's' : ''}</p>
              <div style={{ display:'flex', flexDirection:'column', alignItems:'flex-end', gap:'4px' }}>
                {/* Phase 2a: tow records CSV export tier-gated (Growth+ on enforcement; not
                    available on PM). Admin always sees it. Internal flag name kept
                    (TOWBOOK_CSV_EXPORT) to minimize churn; user-facing surfaces de-branded
                    2026-06-17 — see comment header on tier-display.ts. */}
                {(role?.role === 'admin' || hasFeature(FEATURE_FLAGS.TOWBOOK_CSV_EXPORT, getCompanyContext()) === true) && (
                  <button onClick={exportTowbook} style={{ background:'#1a1f2e', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'8px', padding:'8px 14px', fontSize:'12px', cursor:'pointer', fontFamily:'Arial' }}>
                    ↓ Export tow records (CSV)
                  </button>
                )}
                {exportMsg && (
                  <p style={{ color: exportMsg.startsWith('No') ? '#f44336' : '#C9A227', fontSize:'11px', margin:'0' }}>{exportMsg}</p>
                )}
              </div>
            </div>
            {fvs.length === 0 ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center' }}>
                <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No violations found for this period</p>
              </div>
            ) : fvs.map((v, i) => (
              <div key={i} style={{ background:'#161b26', border: v.voided_at ? '1px solid #b71c1c' : '1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'8px', opacity: v.voided_at ? 0.78 : 1 }}>
                {/* B175 — voided marker (CA sees same visible+marked as
                    manager/admin/driver for forensic clarity). */}
                {v.voided_at && (
                  <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'6px', padding:'6px 10px', marginBottom:'10px', display:'flex', alignItems:'center', gap:'8px' }}>
                    <span style={{ fontSize:'14px' }}>🚫</span>
                    <span style={{ color:'#f44336', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.06em' }}>VOIDED</span>
                    <span style={{ color:'#888', fontSize:'10px', marginLeft:'auto' }}>
                      {formatDate(v.voided_at as string)}
                      {v.void_reason ? ` · ${v.void_reason}` : ''}
                    </span>
                  </div>
                )}
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'10px' }}>
                  <div>
                    <p style={{ color:'#f44336', fontFamily:'Courier New', fontSize:'20px', fontWeight:'bold', margin:'0' }}>{v.plate}</p>
                    <p style={{ color:'#aaa', fontSize:'11px', margin:'3px 0 0' }}>{displayTowReason(v.violation_type)}</p>
                  </div>
                  <div style={{ textAlign:'right', display:'flex', flexDirection:'column', alignItems:'flex-end', gap:'6px' }}>
                    <div>
                      {/* Observed vs recorded (Jose 2026-12-20, made
                          UNCONDITIONAL 2026-12-21). It used to render only
                          when the two differed by a minute or more, so on the
                          ordinary same-breath violation the CA saw no
                          observed line and could not tell whether the stamp
                          had been captured or had silently failed — which is
                          exactly the state the 2026-12-21 issuing-driver bug
                          produced. An absent observed time now SAYS it is
                          absent rather than looking identical to a captured
                          one. */}
                      {v.observed_at ? (
                        <p style={{ color:'#fbbf24', fontSize:'10px', margin:'0 0 2px' }}>
                          Observed {formatDateTimeShort(v.observed_at as string)}
                          {v.observed_at_corrected_at ? <span style={{ color:'#888' }}> · {TIME_CORRECTED_LABEL}</span> : null}
                          {v.corrected_at ? <span style={{ color:'#fbbf24' }}> · {DETAILS_CORRECTED_LABEL}</span> : null}
                        </p>
                      ) : (
                        <p style={{ color:'#555', fontSize:'10px', margin:'0 0 2px' }}>Observed not captured</p>
                      )}
                      <p style={{ color:'#555', fontSize:'11px', margin:'0' }}>{formatDate(v.created_at)}</p>
                      <p style={{ color:'#444', fontSize:'10px', margin:'2px 0 0' }}>{formatTime(v.created_at)}</p>
                      <p style={{ color:'#555', fontSize:'9px', margin:'1px 0 0' }}>recorded</p>
                      {/* 🔴 THE COMMENT HERE WAS FALSE, MEASURED 2026-12-21.
                          It said this was gated to submitted rows because
                          "the RPC refuses a draft (the driver still owns
                          it)". correct_violation_observed_at has NO
                          is_confirmed check -- it refuses only a voided row.
                          Canaried as a real company admin against a real
                          draft: it succeeded and returned
                          {"ok":true,"previous":null,...}.

                          The gate it justified created a dead end. A draft
                          whose stamp failed cannot be fixed by the driver
                          either -- set_violation_observed_at closes 10
                          minutes after creation -- so violations #666 and
                          #667 had NO path to an observed time at all: the
                          only role the server allows was the one role the
                          UI did not offer it to.

                          Now gated on `!voided_at` alone, which is what the
                          server actually enforces. A CA who sets a draft's
                          time before the driver submits is still logged with
                          a reason, and the driver's later stamp returns
                          `already_set`, which now has copy that says so. */}
                      {/* Part B. The correction panel lives inside the
                          Manage Media modal, which is where a CA looking
                          to fix a REASON would never think to look. This
                          opens the same modal with the form already open,
                          beside the observed-time button because the two
                          are the same kind of act: fixing what was
                          recorded without voiding the violation. Hidden on
                          voided rows, exactly like its neighbour -- the
                          RPC refuses a voided row and an action the
                          backend rejects should not be offered. */}
                      {!v.voided_at && (
                        <button
                          onClick={() => { setCorrectOnOpen(true); setEditMediaViolationId(v.id) }}
                          style={{ background:'transparent', border:'1px solid #2a2f3d', borderRadius:'4px', color:'#C9A227', fontSize:'9px', padding:'2px 6px', marginTop:'3px', marginLeft:'4px', cursor:'pointer' }}
                        >
                          Correct violation
                        </button>
                      )}
                      {!v.voided_at && (
                        <button
                          onClick={() => setCorrectingObserved({
                            id: v.id, recorded_at: v.created_at,
                            observed_at: (v.observed_at as string | null) ?? null,
                          })}
                          style={{ background:'transparent', border:'1px solid #2a2f3d', borderRadius:'4px', color:'#888', fontSize:'9px', padding:'2px 6px', marginTop:'3px', cursor:'pointer' }}
                        >
                          {/* "Set" when there is nothing to correct yet --
                              calling it "Correct" on a row with no observed
                              time asks the CA to fix something that was
                              never recorded. */}
                          {v.observed_at ? 'Correct observed time' : 'Set observed time'}
                        </button>
                      )}
                    </div>
                    {/* B219 Layer 2a status control. NOT rendered on voided
                        rows — the VOIDED badge above already overrides
                        (and the RPC would return voided_row_immutable
                        anyway; don't offer an action the backend rejects). */}
                    {!v.voided_at && (() => {
                      const cfg = getStatusConfig(v.status)
                      return (
                        <select
                          value={(v.status || 'new') as StatusValue}
                          onChange={e => changeViolationStatus(v.id, e.target.value as StatusValue)}
                          style={{
                            background: cfg.bg,
                            color: cfg.color,
                            border: `1px solid ${cfg.color}`,
                            borderRadius: '6px',
                            padding: '4px 8px',
                            fontSize: '10px',
                            fontWeight: 'bold',
                            textTransform: 'uppercase',
                            letterSpacing: '0.06em',
                            cursor: 'pointer',
                            fontFamily: 'Arial',
                          }}>
                          {STATUS_OPTIONS.map(o => (
                            <option key={o.value} value={o.value} style={{ background:'#1e2535', color:'#fff' }}>
                              {o.label}
                            </option>
                          ))}
                        </select>
                      )
                    })()}
                  </div>
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px', fontSize:'12px', marginBottom:'10px' }}>
                  <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Location</span><br /><span style={{ color:'#aaa' }}>{v.location || '—'}</span></div>
                  {v.driver_name && <div><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Issued By</span><br /><span style={{ color:'#aaa' }}>{v.driver_name}</span></div>}
                  {v.notes && <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555', fontSize:'10px', textTransform:'uppercase' }}>Notes</span><br /><span style={{ color:'#aaa' }}>{v.notes}</span></div>}
                </div>
                {(v.vehicle_color || v.vehicle_make || v.vehicle_model) && (
                  <p style={{ color:'#555', fontSize:'11px', margin:'0 0 10px' }}>🚗 {[v.vehicle_color, v.vehicle_make, v.vehicle_model].filter(Boolean).join(' ')}</p>
                )}
                {/* The ONLY surface that passes `hidden`. A company
                    admin sees hidden photos greyed, with the reason and
                    an Unhide button; nobody else sees them at all. */}
                <ViolationPhotoGrid
                  photos={v.photos ?? []}
                  meta={v.photo_meta}
                  hidden={v.photo_hidden}
                  onHide={row => setHidingPhoto({ row, violationId: v.id })}
                  onUnhide={row => void unhidePhoto(row, v.id)}
                />

                {/* A company admin can add a photo at ANY time — no
                    window. Still refused on a voided violation, by the
                    RPC as well as here. */}
                {v.is_confirmed && !v.voided_at && (
                  <AddViolationPhotoButton
                    violationId={v.id}
                    onAdded={() => fetchViolations((properties || []).map(p => p.name).filter(Boolean))}
                  />
                )}
                {/* ── Towed to, with no tow ticket (A1, Nov 30) ──
                    The company admin can record or update it on any of
                    their company's violations, and is the only role
                    that sees the change history. */}
                <TowReferenceBlock violation={v} />
                {v.is_confirmed && canSetTowReference(v).ok && (
                  <button onClick={() => setTowRefFor(v.id)}
                    style={{ width:'100%', padding:'7px', background:'#0f1620', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold', fontFamily:'Arial', marginBottom:'10px' }}>
                    🚚 {hasTowReference(v) ? 'Update where it was towed' : 'Record where it was towed'}
                  </button>
                )}

                {v.video_url && (
                  <button onClick={() => window.open(v.video_url, '_blank')}
                    style={{ width:'100%', padding:'7px', background:'#0f1620', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold', fontFamily:'Arial', marginBottom:'10px' }}>
                    ▶ Play Video
                  </button>
                )}
                {v.tow_ticket_generated && !v.voided_at && (
                  <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', paddingBottom:'8px', borderBottom:'1px solid #2a2f3d', marginBottom:'6px' }}>
                    <span style={{ background:'#1a1500', border:'1px solid #C9A227', color:'#C9A227', fontSize:'10px', fontWeight:'bold', padding:'3px 8px', borderRadius:'4px', letterSpacing:'0.05em' }}>🎫 TOW TICKET ISSUED</span>
                    {/* B182 — replaces the divergent CA reprint template (which
                        carried prices) with the canonical public capability URL.
                        View opens it in a new tab; Copy puts the URL on the
                        clipboard for forwarding. Each click mints a fresh 90-day
                        token via set_violation_view_token. */}
                    <div style={{ display:'flex', gap:'6px' }}>
                      <button onClick={() => viewOrCopyPublicTicket(v, 'view')}
                        style={{ padding:'6px 10px', background:'#0f1620', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial' }}>
                        🌐 View
                      </button>
                      <button onClick={() => viewOrCopyPublicTicket(v, 'copy')}
                        style={{ padding:'6px 10px', background:'#0f1620', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', fontFamily:'Arial' }}>
                        📋 Copy Link
                      </button>
                    </div>
                  </div>
                )}
                {v.voided_at && (
                  <div style={{ display:'flex', alignItems:'center', paddingBottom:'8px', borderBottom:'1px solid #2a2f3d', marginBottom:'6px' }}>
                    <span style={{ background:'#3a1a1a', border:'1px solid #b71c1c', color:'#f44336', fontSize:'10px', fontWeight:'bold', padding:'3px 8px', borderRadius:'4px', letterSpacing:'0.05em' }}>🚫 TICKET VOIDED</span>
                  </div>
                )}
                <a href={TOWED_CAR_LOOKUP_URL} target="_blank" rel="noopener noreferrer"
                  style={{ color:'#C9A227', fontSize:'11px', textDecoration:'underline', padding:'2px 0', display:'block', marginBottom:'8px' }}>
                  🔍 Search FindMyTowedCar.org
                </a>
                {/* B210 (2026-06-24): dispute pill on violation card removed
                    (CA dispute_requests display retired). Disputed state is
                    now expressed via the B219 status='disputed' chip in the
                    card header, not via a separate resident-dispute pill. */}
                <button onClick={() => setEditMediaViolationId(v.id)}
                  style={{ width:'100%', padding:'9px', background:'#0f1620', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'7px', cursor:'pointer', fontSize:'12px', fontWeight:'bold', fontFamily:'Arial', marginBottom:'6px' }}>
                  Manage Media
                </button>
                <button onClick={() => expandedTicketId === v.id ? (setExpandedTicketId(null), setTicketTarget(null)) : openTicketFor(v)}
                  style={{ width:'100%', padding:'9px', background:expandedTicketId === v.id ? '#1a1200' : '#0f1620', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'7px', cursor:'pointer', fontSize:'12px', fontWeight:'bold', fontFamily:'Arial' }}>
                  {expandedTicketId === v.id ? '▲ Close Ticket' : 'Generate Tow Ticket'}
                </button>
                {expandedTicketId === v.id && renderTicketForm()}
              </div>
            ))}
          </div>
        )}

        {/* ── VISITORS ── */}
        {activeTab === 'visitors' && (
          <div>
            {/* An incomplete read must not render as "no active visitor
                passes" — that is the sentence a CA would act on. */}
            {passesIncomplete ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center' }}>
                <p style={{ color:'#d08770', fontSize:'13px', margin:'0' }}>The visitor pass list could not be read in full. Please refresh.</p>
              </div>
            ) : passes.length === 0 ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center' }}>
                <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No active visitor passes</p>
              </div>
            ) : passes.map((p, i) => (
              <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'8px' }}>
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:'10px' }}>
                  <p style={{ color:'#f59e0b', fontFamily:'Courier New', fontSize:'18px', fontWeight:'bold', margin:'0' }}>{p.plate}</p>
                  <span style={{ background:'#1a3a1a', color:'#4caf50', padding:'3px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>Active</span>
                </div>
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px', fontSize:'12px' }}>
                  <div><span style={{ color:'#555' }}>Visiting</span><br /><span style={{ color:'#aaa' }}>{p.visiting_unit}</span></div>
                  <div><span style={{ color:'#555' }}>Visitor</span><br /><span style={{ color:'#aaa' }}>{p.visitor_name || '—'}</span></div>
                  <div><span style={{ color:'#555' }}>Vehicle</span><br /><span style={{ color:'#aaa' }}>{p.vehicle_desc || '—'}</span></div>
                  <div><span style={{ color:'#555' }}>Duration</span><br /><span style={{ color:'#aaa' }}>{p.duration_hours} hours</span></div>
                  <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555' }}>Expires</span><br /><span style={{ color:'#f59e0b' }}>{formatTimestamp(p.expires_at)}</span></div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* AUTHORIZED GUESTS (B214) — CA cross-property variant. List spans
            ALL company properties; form's property dropdown sources from the
            CA's own company's active properties only (Jose lock 2026-06-20:
            RPC rejects out-of-company properties, but the UI shouldn't offer
            one it'll then reject). */}
        {activeTab === 'guest-auth' && (
          <div>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'10px' }}>
              <p style={{ color:'#888', fontSize:'12px', margin:'0' }}>Multi-week guest authorizations across all properties. Auto-expire on end date.</p>
              <button onClick={() => setShowAddGuestAuth(s => !s)}
                style={{ padding:'7px 13px', background:'#C9A227', color:'#0f1117', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                {showAddGuestAuth ? '× Close' : '+ New Authorization'}
              </button>
            </div>

            {showAddGuestAuth && (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                <p style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 12px', fontWeight:'bold' }}>New guest authorization</p>

                <label style={lbl}>Property *</label>
                <select value={newGuestAuth.property}
                  onChange={e => setNewGuestAuth({ ...newGuestAuth, property: e.target.value, visiting_unit: '', resident_email: '' })}
                  style={inp}>
                  <option value=''>— Select property —</option>
                  {/* CA-company active properties only (Jose lock 2 2026-06-20) */}
                  {properties.filter(p => p.is_active).map(p => (
                    <option key={p.id} value={p.name}>{p.name}</option>
                  ))}
                </select>

                <label style={lbl}>Guest name *</label>
                <input value={newGuestAuth.guest_name} onChange={e => setNewGuestAuth({ ...newGuestAuth, guest_name: e.target.value })} style={inp} placeholder="Sarah Chen" />

                <div style={{ display:'grid', gridTemplateColumns:'2fr 1fr', gap:'10px' }}>
                  <div>
                    <label style={lbl}>Plate *</label>
                    <input value={newGuestAuth.plate}
                      onChange={e => setNewGuestAuth({ ...newGuestAuth, plate: e.target.value.toUpperCase() })}
                      onBlur={() => { setNewGuestAuth(n => ({ ...n, plate: normalizePlate(n.plate) })); checkGuestAuthOverlap() }}
                      style={{ ...inp, fontFamily:'Courier New' }} placeholder="ABC1234" />
                  </div>
                  <div>
                    <label style={lbl}>State</label>
                    <PlateStateSelect value={newGuestAuth.state} onChange={v => setNewGuestAuth({ ...newGuestAuth, state: v })} style={inp} />
                  </div>
                </div>

                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:'10px' }}>
                  <div><label style={lbl}>Make</label><input value={newGuestAuth.make} onChange={e => setNewGuestAuth({ ...newGuestAuth, make: e.target.value })} style={inp} placeholder="Toyota" /></div>
                  <div><label style={lbl}>Model</label><input value={newGuestAuth.model} onChange={e => setNewGuestAuth({ ...newGuestAuth, model: e.target.value })} style={inp} placeholder="Camry" /></div>
                  <div><label style={lbl}>Color</label><input value={newGuestAuth.color} onChange={e => setNewGuestAuth({ ...newGuestAuth, color: e.target.value })} style={inp} placeholder="Silver" /></div>
                </div>

                <label style={lbl}>Authorization type</label>
                <div style={{ display:'flex', gap:'8px', marginTop:'6px', marginBottom:'10px' }}>
                  <button type="button" onClick={() => setNewGuestAuth({ ...newGuestAuth, visiting_type: 'resident' })}
                    style={{ flex:1, padding:'8px', background: newGuestAuth.visiting_type === 'resident' ? '#C9A227' : '#1e2535', color: newGuestAuth.visiting_type === 'resident' ? '#0f1117' : '#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                    Resident&apos;s guest
                  </button>
                  <button type="button" onClick={() => setNewGuestAuth({ ...newGuestAuth, visiting_type: 'non_resident' })}
                    style={{ flex:1, padding:'8px', background: newGuestAuth.visiting_type === 'non_resident' ? '#C9A227' : '#1e2535', color: newGuestAuth.visiting_type === 'non_resident' ? '#0f1117' : '#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                    Non-resident (vendor / contractor)
                  </button>
                </div>

                {newGuestAuth.visiting_type === 'resident' && (
                  <>
                    <label style={lbl}>Visiting unit *</label>
                    <select value={newGuestAuth.visiting_unit}
                      onChange={e => {
                        const u = e.target.value
                        const atUnit = caGuestAuthResidents.filter((r: any) => r.unit === u && r.is_active !== false)
                        const email = atUnit.length === 1 ? atUnit[0].email : ''
                        setNewGuestAuth({ ...newGuestAuth, visiting_unit: u, resident_email: email })
                      }}
                      disabled={!newGuestAuth.property || caGuestAuthResidentsLoading}
                      style={inp}>
                      <option value=''>
                        {!newGuestAuth.property ? 'Select a property first'
                          : caGuestAuthResidentsLoading ? 'Loading residents…'
                          : '— Select unit —'}
                      </option>
                      {/* B221 (2026-06-26): natural-numeric sort — parity with
                          manager/page.tsx fix. Inline localeCompare with
                          numeric:true so unit "10" doesn't sort before "2".
                          Null-safe via ?? ''. */}
                      {Array.from(new Set(caGuestAuthResidents.filter((r: any) => r.is_active !== false).map((r: any) => r.unit))).sort((a: any, b: any) => (a ?? '').localeCompare(b ?? '', undefined, { numeric: true, sensitivity: 'base' })).map((u: any) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </select>
                    {newGuestAuth.visiting_unit && caGuestAuthResidents.filter((r: any) => r.unit === newGuestAuth.visiting_unit && r.is_active !== false).length > 1 && (
                      <>
                        <label style={lbl}>Hosting resident *</label>
                        <select value={newGuestAuth.resident_email}
                          onChange={e => setNewGuestAuth({ ...newGuestAuth, resident_email: e.target.value })} style={inp}>
                          <option value=''>— Select resident —</option>
                          {caGuestAuthResidents.filter((r: any) => r.unit === newGuestAuth.visiting_unit && r.is_active !== false).map((r: any) => (
                            <option key={r.email} value={r.email}>{r.name || r.email} ({r.email})</option>
                          ))}
                        </select>
                      </>
                    )}
                  </>
                )}

                {newGuestAuth.visiting_type === 'non_resident' && (
                  <>
                    <label style={lbl}>Reason *</label>
                    <textarea value={newGuestAuth.non_resident_reason} onChange={e => setNewGuestAuth({ ...newGuestAuth, non_resident_reason: e.target.value })}
                      placeholder="e.g., HVAC contractor — weekly service; Property landscaper — May-July contract"
                      style={{ ...inp, minHeight:'60px', resize:'vertical', fontFamily:'Arial' }} />
                  </>
                )}

                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px' }}>
                  <div>
                    <label style={lbl}>Start date *</label>
                    <input type="date" value={newGuestAuth.start_date}
                      min={todayIso()}
                      onChange={e => { setNewGuestAuth({ ...newGuestAuth, start_date: e.target.value }); setGuestAuthOverlapWarning(null) }}
                      onBlur={checkGuestAuthOverlap}
                      style={inp} />
                  </div>
                  <div>
                    <label style={lbl}>End date *</label>
                    <input type="date" value={newGuestAuth.end_date}
                      min={newGuestAuth.start_date || todayIso()}
                      max={newGuestAuth.start_date ? addDays(newGuestAuth.start_date, GUEST_AUTH_MAX_DAYS) : undefined}
                      onChange={e => { setNewGuestAuth({ ...newGuestAuth, end_date: e.target.value }); setGuestAuthOverlapWarning(null) }}
                      onBlur={checkGuestAuthOverlap}
                      style={inp} />
                  </div>
                </div>
                <p style={{ color:'#555', fontSize:'10px', margin:'0 0 10px' }}>Maximum {GUEST_AUTH_MAX_DAYS} days per grant. Use Renew for longer stays (preserves audit chain).</p>

                {guestAuthOverlapWarning && (
                  <div style={{ background:'#3a2a08', border:'1px solid #f59e0b', borderRadius:'8px', padding:'10px 12px', marginBottom:'10px' }}>
                    <p style={{ color:'#fbbf24', fontSize:'12px', margin:'0 0 4px', fontWeight:'bold' }}>⚠ Overlapping active authorization</p>
                    <p style={{ color:'#fde68a', fontSize:'11px', margin:'0', lineHeight:'1.5' }}>
                      An active authorization for plate <strong>{guestAuthOverlapWarning.plate}</strong> at this property already exists (guest: {guestAuthOverlapWarning.guest_name}, through {guestAuthOverlapWarning.end_date}). Submitting this form will create a second authorization alongside it.
                    </p>
                  </div>
                )}

                {guestAuthError && (
                  <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'8px', padding:'10px 12px', marginBottom:'10px' }}>
                    <p style={{ color:'#f44336', fontSize:'12px', margin:'0' }}>{guestAuthError}</p>
                  </div>
                )}

                <div style={{ display:'flex', gap:'8px' }}>
                  <button onClick={() => { setShowAddGuestAuth(false); setGuestAuthError(''); setGuestAuthOverlapWarning(null) }}
                    style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                    Cancel
                  </button>
                  <button onClick={submitGuestAuth} disabled={guestAuthSubmitting}
                    style={{ flex:1, padding:'10px', background: guestAuthSubmitting ? '#555' : '#C9A227', color: guestAuthSubmitting ? '#888' : '#0f1117', border:'none', borderRadius:'6px', cursor: guestAuthSubmitting ? 'not-allowed' : 'pointer', fontSize:'12px', fontWeight:'bold' }}>
                    {guestAuthSubmitting ? 'Creating…' : 'Create authorization'}
                  </button>
                </div>
              </div>
            )}

            {/* ACTIVE LIST — cross-property; each card shows the property name */}
            {guestAuths.length === 0 ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'32px', textAlign:'center' }}>
                <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No active guest authorizations across your company&apos;s properties</p>
              </div>
            ) : guestAuths.map(g => {
              const expSoon = isExpiringSoon(g.end_date)
              const daysLeft = daysUntilExpiry(g.end_date)
              return (
                <div key={g.id} style={{ background:'#161b26', border:`1px solid ${expSoon ? '#f59e0b' : '#2a2f3d'}`, borderRadius:'10px', padding:'14px', marginBottom:'8px' }}>
                  <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'8px' }}>
                    <div>
                      <p style={{ color:'#3b82f6', fontFamily:'Courier New', fontSize:'18px', fontWeight:'bold', margin:'0' }}>{g.plate}</p>
                      <p style={{ color:'#888', fontSize:'11px', margin:'2px 0 0' }}>{g.property}</p>
                    </div>
                    <span style={{ background: expSoon ? '#3a2a08' : '#0a1628', color: expSoon ? '#fbbf24' : '#3b82f6', padding:'3px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>
                      {expSoon ? `Expires in ${daysLeft}d` : 'Active'}
                    </span>
                  </div>
                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px', fontSize:'12px', marginBottom:'10px' }}>
                    <div><span style={{ color:'#555' }}>Guest</span><br/><span style={{ color:'#aaa' }}>{g.guest_name}</span></div>
                    <div><span style={{ color:'#555' }}>{g.visiting_unit ? 'Visiting Unit' : 'Type'}</span><br/><span style={{ color:'#aaa' }}>{g.visiting_unit || g.non_resident_reason}</span></div>
                    <div><span style={{ color:'#555' }}>From</span><br/><span style={{ color:'#aaa' }}>{g.start_date}</span></div>
                    <div><span style={{ color:'#555' }}>Through</span><br/><span style={{ color: expSoon ? '#fbbf24' : '#3b82f6', fontWeight:'bold' }}>{g.end_date}</span></div>
                    <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555' }}>Approved by</span><br/><span style={{ color:'#888', fontSize:'11px' }}>{g.created_by_email}</span></div>
                  </div>
                  <div style={{ display:'flex', gap:'8px' }}>
                    <button onClick={() => {
                        // Continuous coverage default (Jose lock 2026-06-20)
                        setRenewGuestAuthTarget(g)
                        setRenewDates({ start_date: g.end_date, end_date: addDays(g.end_date, 14) })
                        setGuestAuthError('')
                      }}
                      style={{ flex:1, padding:'8px', background:'#1e2535', color:'#3b82f6', border:'1px solid #3b82f6', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                      Renew
                    </button>
                    <button onClick={() => { setRevokeGuestAuthTarget(g); setRevokeReason(''); setGuestAuthError('') }}
                      style={{ flex:1, padding:'8px', background:'#1e2535', color:'#f44336', border:'1px solid #991b1b', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                      Revoke
                    </button>
                  </div>
                </div>
              )
            })}

            {/* ── RENEWAL PATTERNS (B214 commit 4, Q6 oversight) ──
                Collapsible CA-only sub-section. Surfaces plates that have
                been renewed 2+ times (3+ grants total = 90+ days possible).
                Chain-aware: a single plate renewed 3x reads as ONE chain
                with renewal_count_excl_root=3, NOT as 4 overlapping grants
                (the intentional renewal-window overlap that the cascade
                handles via order-by-end-date-desc).

                Manager portal does NOT show this — it's a cross-property
                oversight tool, belongs at company-admin altitude. Lazy fetch
                on first expand. */}
            <div style={{ marginTop:'16px', borderTop:'1px solid #2a2f3d', paddingTop:'14px' }}>
              <button onClick={() => {
                  const nextOpen = !showRenewalPatterns
                  setShowRenewalPatterns(nextOpen)
                  if (nextOpen && !longChainsLoaded) loadLongChains()
                }}
                style={{ width:'100%', padding:'10px 14px', background:'#1e2535', color:'#aaa', border:'1px solid #2a2f3d', borderRadius:'8px', cursor:'pointer', fontSize:'12px', fontWeight:'bold', textAlign:'left' }}>
                {showRenewalPatterns ? '▼' : '▸'} Renewal patterns (oversight)
                {longChainsLoaded && longChains.length > 0 && (
                  <span style={{ marginLeft:'8px', background:'#3a2a08', color:'#fbbf24', padding:'2px 8px', borderRadius:'10px', fontSize:'10px' }}>
                    {longChains.length}
                  </span>
                )}
              </button>

              {showRenewalPatterns && (
                <div style={{ marginTop:'10px', background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px' }}>
                  <p style={{ color:'#888', fontSize:'11px', margin:'0 0 12px', lineHeight:'1.5' }}>
                    Plates with <strong>3+ total grants</strong> (root + 2 or more renewals) across all your company&apos;s properties. Chain-aware — a single guest renewed multiple times reads as one chain, not multiple overlapping grants. Surfaces the &quot;guest authorization as fake residency&quot; pattern if it ever happens.
                  </p>

                  {longChainsLoading ? (
                    <p style={{ color:'#555', fontSize:'12px', margin:'0', textAlign:'center', padding:'14px' }}>Loading renewal chains…</p>
                  ) : longChains.length === 0 ? (
                    <p style={{ color:'#555', fontSize:'12px', margin:'0', textAlign:'center', padding:'14px' }}>No long renewal chains found. Clean.</p>
                  ) : (
                    <div style={{ overflowX:'auto' }}>
                      <table style={{ width:'100%', borderCollapse:'collapse', fontSize:'12px' }}>
                        <thead>
                          <tr style={{ background:'#0f1117', color:'#888', textTransform:'uppercase', fontSize:'10px', letterSpacing:'0.05em' }}>
                            <th style={{ padding:'8px', textAlign:'left' }}>Plate</th>
                            <th style={{ padding:'8px', textAlign:'left' }}>Property</th>
                            <th style={{ padding:'8px', textAlign:'left' }}>Current guest</th>
                            <th style={{ padding:'8px', textAlign:'right' }}>Renewals</th>
                            <th style={{ padding:'8px', textAlign:'right' }}>Total days</th>
                            <th style={{ padding:'8px', textAlign:'left' }}>Window</th>
                            <th style={{ padding:'8px', textAlign:'left' }}>Approved by</th>
                          </tr>
                        </thead>
                        <tbody>
                          {longChains.map((c: any) => (
                            <tr key={c.root_id} style={{ borderTop:'1px solid #2a2f3d' }}>
                              <td style={{ padding:'8px', fontFamily:'Courier New', color:'#3b82f6', fontWeight:'bold' }}>{c.plate}</td>
                              <td style={{ padding:'8px', color:'#aaa' }}>{c.property}</td>
                              <td style={{ padding:'8px', color:'#aaa' }}>{c.current_guest_name}</td>
                              <td style={{ padding:'8px', color:'#fbbf24', fontWeight:'bold', textAlign:'right' }}>{c.renewal_count_excl_root}</td>
                              <td style={{ padding:'8px', color:'#aaa', textAlign:'right' }}>{c.total_days_authorized}</td>
                              <td style={{ padding:'8px', color:'#888', fontSize:'11px' }}>{c.first_grant_start} → {c.latest_end}</td>
                              <td style={{ padding:'8px', color:'#888', fontSize:'11px' }}>
                                {(c.creator_emails as string[]).join(', ')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* RENEW MODAL */}
            {renewGuestAuthTarget && (
              <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:'20px' }}>
                <div className="modal-card" style={{ background:'#161b26', border:'1px solid #3b82f6', borderRadius:'14px', padding:'22px', maxWidth:'440px', width:'100%' }}>
                  <p style={{ color:'#3b82f6', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>Renew authorization</p>
                  <p style={{ color:'white', fontSize:'14px', margin:'0 0 4px' }}>
                    <strong style={{ fontFamily:'Courier New', color:'#3b82f6' }}>{renewGuestAuthTarget.plate}</strong> — {renewGuestAuthTarget.guest_name}
                  </p>
                  <p style={{ color:'#888', fontSize:'12px', margin:'0 0 14px' }}>{renewGuestAuthTarget.property} · Current: {renewGuestAuthTarget.start_date} → {renewGuestAuthTarget.end_date}</p>

                  <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px' }}>
                    <div>
                      <label style={lbl}>New start *</label>
                      <input type="date" value={renewDates.start_date}
                        onChange={e => setRenewDates({ ...renewDates, start_date: e.target.value })}
                        style={inp} />
                    </div>
                    <div>
                      <label style={lbl}>New end *</label>
                      <input type="date" value={renewDates.end_date}
                        min={renewDates.start_date}
                        max={renewDates.start_date ? addDays(renewDates.start_date, GUEST_AUTH_MAX_DAYS) : undefined}
                        onChange={e => setRenewDates({ ...renewDates, end_date: e.target.value })}
                        style={inp} />
                    </div>
                  </div>
                  <p style={{ color:'#555', fontSize:'10px', margin:'0 0 10px' }}>Defaults to continuous coverage from current end. Max {GUEST_AUTH_MAX_DAYS} days per renewal.</p>

                  {guestAuthError && (
                    <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'8px', padding:'8px 10px', marginBottom:'10px' }}>
                      <p style={{ color:'#f44336', fontSize:'12px', margin:'0' }}>{guestAuthError}</p>
                    </div>
                  )}

                  <div style={{ display:'flex', gap:'8px' }}>
                    <button onClick={() => { setRenewGuestAuthTarget(null); setGuestAuthError('') }}
                      style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                      Cancel
                    </button>
                    <button onClick={submitRenewGuestAuth}
                      style={{ flex:1, padding:'10px', background:'#3b82f6', color:'white', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                      Renew
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* REVOKE MODAL */}
            {revokeGuestAuthTarget && (
              <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:'20px' }}>
                <div className="modal-card" style={{ background:'#161b26', border:'1px solid #991b1b', borderRadius:'14px', padding:'22px', maxWidth:'440px', width:'100%' }}>
                  <p style={{ color:'#f44336', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>Revoke authorization</p>
                  <p style={{ color:'white', fontSize:'14px', margin:'0 0 4px' }}>
                    <strong style={{ fontFamily:'Courier New', color:'#f59e0b' }}>{revokeGuestAuthTarget.plate}</strong> — {revokeGuestAuthTarget.guest_name}
                  </p>
                  <p style={{ color:'#888', fontSize:'12px', margin:'0 0 14px' }}>{revokeGuestAuthTarget.property} · This immediately strips the vehicle&apos;s authorization. Re-instatement requires a new create or renew.</p>

                  <label style={lbl}>Reason (optional, recorded in audit log)</label>
                  <textarea value={revokeReason} onChange={e => setRevokeReason(e.target.value)}
                    placeholder="e.g., Guest left early; Resident relocated; Vehicle no longer at property"
                    style={{ ...inp, minHeight:'60px', resize:'vertical', fontFamily:'Arial' }} />

                  {guestAuthError && (
                    <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'8px', padding:'8px 10px', marginBottom:'10px' }}>
                      <p style={{ color:'#f44336', fontSize:'12px', margin:'0' }}>{guestAuthError}</p>
                    </div>
                  )}

                  <div style={{ display:'flex', gap:'8px' }}>
                    <button onClick={() => { setRevokeGuestAuthTarget(null); setRevokeReason(''); setGuestAuthError('') }}
                      style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                      Cancel
                    </button>
                    <button onClick={submitRevokeGuestAuth}
                      style={{ flex:1, padding:'10px', background:'#991b1b', color:'white', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                      Revoke
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── SPACES v1 commit 4 — CA cross-property single-view ── */}
        {activeTab === 'spaces' && (
          <div>
            {/* Property selector (CA's company's active properties only) */}
            <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'12px 14px', marginBottom:'14px' }}>
              <label style={lbl}>Property</label>
              <select value={caSelectedSpacesProperty}
                onChange={e => { setCaSelectedSpacesProperty(e.target.value); setCaSpacesPage(0) }}
                style={inp}>
                <option value=''>— Select a property —</option>
                {properties.filter(p => p.is_active).map(p => (
                  <option key={p.id} value={p.name}>{p.name}</option>
                ))}
              </select>
            </div>

            {!caSelectedSpacesProperty ? (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'32px', textAlign:'center' }}>
                <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>Select a property above to view its spaces.</p>
              </div>
            ) : (
              <>
                {/* Dashboard cards */}
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'14px' }}>
                  <p style={{ color:'#888', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 10px' }}>Reserved spaces</p>
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(100px, 1fr))', gap:'8px' }}>
                    {SPACE_TYPES.map(t => {
                      const c = caOccupancy?.byType[t] ?? { total:0, assigned:0, available:0 }
                      return (
                        <div key={t} style={{ background:'#0f1117', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'10px' }}>
                          <p style={{ color:'#aaa', fontSize:'11px', margin:'0 0 4px', textTransform:'uppercase', letterSpacing:'0.05em' }}>{TYPE_LABELS[t]}</p>
                          <p style={{ color:'white', fontSize:'18px', fontWeight:'bold', margin:'0 0 2px' }}>{c.assigned}/{c.total}</p>
                          <p style={{ color:'#666', fontSize:'10px', margin:'0 0 6px' }}>assigned</p>
                          {c.total > 0 && (
                            <>
                              <button onClick={() => { setCaSpacesFilters({ ...caSpacesFilters, type:t, status:'assigned' }); setCaSpacesPage(0) }}
                                style={{ display:'block', width:'100%', padding:'4px 0', background:'transparent', color:'#3b82f6', border:'none', cursor:'pointer', fontSize:'10px', textAlign:'left' }}>{c.assigned} assigned ↓</button>
                              <button onClick={() => { setCaSpacesFilters({ ...caSpacesFilters, type:t, status:'available' }); setCaSpacesPage(0) }}
                                style={{ display:'block', width:'100%', padding:'4px 0', background:'transparent', color:c.available > 0 ? '#4caf50' : '#555', border:'none', cursor:'pointer', fontSize:'10px', textAlign:'left' }}>{c.available} open ↓</button>
                            </>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>

                {/* 🟢 2026-08-31 Commit 4b — SpacePaymentsReport (CA mount).
                    Mirrors manager mount. onOpenSpace uses caSpacesList
                    (same pattern as manager's spacesList lookup) to find
                    the full Space object and open the CA SpaceDetailModal. */}
                {caSelectedSpacesProperty && (
                  <SpacePaymentsReport
                    property={caSelectedSpacesProperty}
                    onOpenSpace={(spaceId) => {
                      const s = caSpacesList.find(row => row.id === spaceId)
                      if (s) setCaTargetSpaceDetail(s)
                    }}
                  />
                )}

                {/* Visitor metric */}
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'12px 14px', marginBottom:'14px' }}>
                  <p style={{ color:'#888', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 4px' }}>Visitor</p>
                  <p style={{ color:'white', fontSize:'15px', margin:'0' }}>
                    <strong>{caOccupancy?.activeVisitorPasses ?? 0}</strong>
                    <span style={{ color:'#888' }}> / {caOccupancy?.visitorCapacity ?? '—'} in use</span>
                    {caOccupancy?.visitorCapacity != null && caOccupancy.visitorCapacity > 0 && (
                      <span style={{ color:'#666', fontSize:'11px', marginLeft:'8px' }}>({Math.round((caOccupancy.activeVisitorPasses / caOccupancy.visitorCapacity) * 100)}%)</span>
                    )}
                  </p>
                </div>

                {/* Migration banner (inert in v1) */}
                {caFlaggedMigrationCount > 0 && (
                  <div style={{ background:'#3a2a08', border:'1px solid #f59e0b', borderRadius:'10px', padding:'10px 14px', marginBottom:'14px' }}>
                    <p style={{ color:'#fbbf24', fontSize:'12px', margin:'0', fontWeight:'bold' }}>⚠ {caFlaggedMigrationCount} spaces need manual assignment.</p>
                  </div>
                )}

                {/* Filters + list */}
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px' }}>
                  <div style={{ display:'flex', gap:'8px', marginBottom:'10px', alignItems:'center', flexWrap:'wrap' }}>
                    <input value={caSpacesFilters.search}
                      onChange={e => { setCaSpacesFilters({ ...caSpacesFilters, search: e.target.value }); setCaSpacesPage(0) }}
                      placeholder="🔍 Search label or resident name..." style={{ ...inp, marginBottom:0, flex:'1 1 200px' }} />
                    <button onClick={() => { setCaTargetAdd(true); setCaSpacesError('') }}
                      style={{ padding:'8px 14px', background:'#C9A227', color:'#0f1117', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold', whiteSpace:'nowrap' }}>+ New space</button>
                  </div>
                  <div style={{ display:'flex', gap:'8px', marginBottom:'12px', alignItems:'center', flexWrap:'wrap', fontSize:'12px' }}>
                    <span style={{ color:'#666', fontSize:'10px', textTransform:'uppercase' }}>Type:</span>
                    <select value={caSpacesFilters.type ?? ''}
                      onChange={e => { setCaSpacesFilters({ ...caSpacesFilters, type: (e.target.value || null) as SpaceType | null }); setCaSpacesPage(0) }}
                      style={{ ...inp, marginBottom:0, padding:'5px 8px', width:'auto' }}>
                      <option value=''>All</option>
                      {SPACE_TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                    </select>
                    <span style={{ color:'#666', fontSize:'10px', textTransform:'uppercase', marginLeft:'8px' }}>Status:</span>
                    <select value={caSpacesFilters.status ?? ''}
                      onChange={e => { setCaSpacesFilters({ ...caSpacesFilters, status: (e.target.value || null) as 'available'|'assigned'|null }); setCaSpacesPage(0) }}
                      style={{ ...inp, marginBottom:0, padding:'5px 8px', width:'auto' }}>
                      <option value=''>All</option><option value='available'>Available</option><option value='assigned'>Assigned</option>
                    </select>
                    <label style={{ display:'flex', alignItems:'center', gap:'5px', marginLeft:'8px', cursor:'pointer' }}>
                      <input type='checkbox' checked={caSpacesFilters.showInactive}
                        onChange={e => { setCaSpacesFilters({ ...caSpacesFilters, showInactive: e.target.checked }); setCaSpacesPage(0) }} />
                      <span style={{ color:'#aaa', fontSize:'11px' }}>Show inactive</span>
                    </label>
                  </div>

                  {caSpacesListLoading ? (
                    <p style={{ color:'#555', fontSize:'12px', textAlign:'center', padding:'24px' }}>Loading spaces…</p>
                  ) : caSpacesList.length === 0 ? (
                    <p style={{ color:'#555', fontSize:'12px', textAlign:'center', padding:'24px' }}>No spaces match the current filter.</p>
                  ) : (
                    <>
                      <div style={{ overflowX:'auto' }}>
                        <table style={{ width:'100%', borderCollapse:'collapse', fontSize:'12px' }}>
                          <thead>
                            <tr style={{ background:'#0f1117', color:'#666', textTransform:'uppercase', fontSize:'10px', letterSpacing:'0.05em' }}>
                              <th style={{ padding:'8px', textAlign:'left' }}>Label</th>
                              <th style={{ padding:'8px', textAlign:'left' }}>Type</th>
                              <th style={{ padding:'8px', textAlign:'left' }}>Status</th>
                              <th style={{ padding:'8px', textAlign:'left' }}>Assigned to</th>
                              <th style={{ padding:'8px', textAlign:'right' }}>Actions</th>
                            </tr>
                          </thead>
                          <tbody>
                            {caSpacesList.map(s => (
                              <tr key={s.id} style={{ borderTop:'1px solid #2a2f3d', opacity: s.is_active ? 1 : 0.55 }}>
                                <td style={{ padding:'8px', fontFamily:'Courier New', color:'#C9A227', fontWeight:'bold' }}>{s.label}</td>
                                <td style={{ padding:'8px', color:'#aaa' }}>{TYPE_LABELS[s.type] ?? s.type}</td>
                                <td style={{ padding:'8px' }}>
                                  <span style={{ fontSize:'10px', fontWeight:'bold', padding:'2px 7px', borderRadius:'8px',
                                    background: s.status === 'assigned' ? '#0a1e3a' : s.status === 'available' ? '#0a3a1e' : '#1a1a1a',
                                    color: s.status === 'assigned' ? '#3b82f6' : s.status === 'available' ? '#4caf50' : '#888',
                                  }}>{s.status}</span>
                                  {!s.is_active && <span style={{ marginLeft:'4px', fontSize:'10px', color:'#666' }}>(inactive)</span>}
                                </td>
                                <td style={{ padding:'8px', color:'#aaa' }}>
                                  {residentDisplayList(s.residents)}
                                  {/* 2026-08-19 designated-vehicle Commit 4 — CA parity.
                                      Chip after resident name when a designation is set.
                                      Same reference-only styling as the manager side. */}
                                  {s.designated_vehicle_plate && (
                                    <span title="Designated vehicle (for your records — does not affect enforcement)" style={{
                                      marginLeft:'8px', fontSize:'10px', padding:'2px 6px',
                                      borderRadius:'8px', background:'#1a1400', color:'#C9A227',
                                      border:'1px solid #3a2a00', fontFamily:'Courier New', fontWeight:'bold',
                                    }}>
                                      ★ {s.designated_vehicle_plate}
                                    </span>
                                  )}
                                </td>
                                <td style={{ padding:'8px', textAlign:'right' }}>
                                  {/* v1.1: cap-aware Assign (set < 2). Reassign DROPPED.
                                      Free shown when residents.length > 0. Matches commit-3 manager shape. */}
                                  {s.residents.length < 2 && s.is_active && (
                                    <button onClick={() => { setCaTargetAssign(s); setCaAssignFormEmail(''); setCaSpacesError('') }}
                                      style={{ padding:'4px 8px', background:'#3b82f6', color:'white', border:'none', borderRadius:'5px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', marginLeft:'4px' }}>
                                      {s.residents.length === 0 ? 'Assign' : '+ Add resident'}
                                    </button>
                                  )}
                                  {s.residents.length > 0 && s.is_active && (
                                    <button onClick={() => { setCaTargetFree(s); setCaFreeResidentEmail(null); setCaSpacesError('') }}
                                      style={{ padding:'4px 8px', background:'#1e2535', color:'#f59e0b', border:'1px solid #f59e0b', borderRadius:'5px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', marginLeft:'4px' }}>Free</button>
                                  )}
                                  {/* v1.1 commit 6 — CA View opens SpaceDetailModal (same component
                                      as manager portal). Available on every row regardless of state. */}
                                  <button onClick={() => setCaTargetSpaceDetail(s)}
                                    style={{ padding:'4px 8px', background:'#0a1e3a', color:'#3b82f6', border:'1px solid #3b82f6', borderRadius:'5px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', marginLeft:'4px' }}>View</button>
                                  <button onClick={() => { setCaTargetEdit(s); setCaEditForm({ label:s.label, description:s.description ?? '', type:s.type, is_bundled:s.is_bundled, monthly_fee:s.monthly_fee ?? null }); setCaSpacesError('') }}
                                    style={{ padding:'4px 8px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'5px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', marginLeft:'4px' }}>Edit</button>
                                  {s.status === 'available' && s.is_active && (
                                    <button onClick={() => { setCaTargetDecommission(s); setCaSpacesError('') }}
                                      style={{ padding:'4px 8px', background:'#1e2535', color:'#f44336', border:'1px solid #991b1b', borderRadius:'5px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', marginLeft:'4px' }}>Decommission</button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {caSpacesListTotal > caSpacesPageSize && (
                        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginTop:'12px', fontSize:'11px' }}>
                          <span style={{ color:'#888' }}>Page {caSpacesPage + 1} of {Math.max(1, Math.ceil(caSpacesListTotal / caSpacesPageSize))} · {caSpacesListTotal} total</span>
                          <div style={{ display:'flex', gap:'6px' }}>
                            <button onClick={() => setCaSpacesPage(Math.max(0, caSpacesPage - 1))} disabled={caSpacesPage === 0}
                              style={{ padding:'5px 10px', background:'#1e2535', color: caSpacesPage === 0 ? '#444' : '#aaa', border:'1px solid #3a4055', borderRadius:'5px', cursor: caSpacesPage === 0 ? 'not-allowed' : 'pointer', fontSize:'11px' }}>← Prev</button>
                            <button onClick={() => setCaSpacesPage(caSpacesPage + 1)} disabled={(caSpacesPage + 1) * caSpacesPageSize >= caSpacesListTotal}
                              style={{ padding:'5px 10px', background:'#1e2535', color: (caSpacesPage + 1) * caSpacesPageSize >= caSpacesListTotal ? '#444' : '#aaa', border:'1px solid #3a4055', borderRadius:'5px', cursor: (caSpacesPage + 1) * caSpacesPageSize >= caSpacesListTotal ? 'not-allowed' : 'pointer', fontSize:'11px' }}>Next →</button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* 6 modals — same shape as manager Spaces tab, ca-prefixed state */}
                {caTargetAdd && (
                  <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:'20px' }}>
                    <div className="modal-card" style={{ background:'#161b26', border:'1px solid #C9A227', borderRadius:'14px', padding:'22px', maxWidth:'400px', width:'100%' }}>
                      <p style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 12px', fontWeight:'bold' }}>Add new space</p>
                      <label style={lbl}>Type *</label>
                      <select value={caAddForm.type} onChange={e => setCaAddForm({ type: e.target.value as SpaceType })} style={inp}>
                        {SPACE_TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                      </select>
                      <p style={{ color:'#666', fontSize:'11px', margin:'0 0 14px', lineHeight:'1.4' }}>Label auto-generates. Rename via Edit after.</p>
                      {caSpacesError && <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}><p style={{ color:'#f44336', fontSize:'12px', margin:'0' }}>{caSpacesError}</p></div>}
                      <div style={{ display:'flex', gap:'8px' }}>
                        <button onClick={() => { setCaTargetAdd(false); setCaSpacesError('') }} style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Cancel</button>
                        <button onClick={caSubmitAddSingleSpace} style={{ flex:1, padding:'10px', background:'#C9A227', color:'#0f1117', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Add space</button>
                      </div>
                    </div>
                  </div>
                )}
                {/* ASSIGN modal — v1.1 multi-resident: SearchableResidentPicker
                    + chips for existing ties (cap=2 advisory, server enforces).
                    INVARIANT: assigning a resident only adds a tie; it does
                    NOT touch the resident's vehicles or authorization. */}
                {caTargetAssign && (
                  <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:'20px' }}>
                    <div className="modal-card" style={{ background:'#161b26', border:'1px solid #3b82f6', borderRadius:'14px', padding:'22px', maxWidth:'460px', width:'100%' }}>
                      <p style={{ color:'#3b82f6', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>{caTargetAssign.residents.length === 0 ? 'Assign space' : '+ Add resident to space'}</p>
                      <p style={{ color:'white', fontSize:'14px', margin:'0 0 12px' }}><strong style={{ fontFamily:'Courier New', color:'#C9A227' }}>{caTargetAssign.label}</strong> · {TYPE_LABELS[caTargetAssign.type] ?? caTargetAssign.type}</p>

                      {caTargetAssign.residents.length > 0 && (
                        <div style={{ marginBottom:'14px' }}>
                          <p style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 6px' }}>Currently tied ({caTargetAssign.residents.length}/2)</p>
                          <div style={{ display:'flex', flexWrap:'wrap', gap:'6px' }}>
                            {caTargetAssign.residents.map(r => (
                              <span key={r.email} style={{ background:'#0a1e3a', color:'#3b82f6', padding:'4px 8px', borderRadius:'12px', fontSize:'11px', display:'inline-flex', alignItems:'center', gap:'5px' }}>
                                {r.name || r.email}{r.unit ? ` · ${r.unit}` : ''}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {caTargetAssign.residents.length >= 2 ? (
                        <p style={{ color:'#fbbf24', fontSize:'12px', margin:'0 0 14px', padding:'10px', background:'#1a1400', border:'1px solid #a16207', borderRadius:'6px' }}>
                          This space is at the 2-resident cap. Remove one resident before adding another (via the row&apos;s Free button → per-resident).
                        </p>
                      ) : (
                        <>
                          <label style={lbl}>{caTargetAssign.residents.length === 0 ? 'Resident *' : 'Add another resident *'}</label>
                          <SearchableResidentPicker
                            property={caTargetAssign.property}
                            excludeEmails={caTargetAssign.residents.map(r => r.email)}
                            onSelect={(r: SearchableResidentPickerResult) => setCaAssignFormEmail(r.email)}
                            placeholder="Search name, unit, or plate…"
                            autoFocus
                          />
                          {caAssignFormEmail && (
                            <p style={{ color:'#4caf50', fontSize:'11px', margin:'8px 0 0' }}>
                              Selected: <strong>{caAssignFormEmail}</strong>
                            </p>
                          )}
                        </>
                      )}

                      {caSpacesError && <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'6px', padding:'8px 10px', marginTop:'10px', marginBottom:'10px' }}><p style={{ color:'#f44336', fontSize:'12px', margin:'0' }}>{caSpacesError}</p></div>}
                      <div style={{ display:'flex', gap:'8px', marginTop:'14px' }}>
                        <button onClick={() => { setCaTargetAssign(null); setCaAssignFormEmail(''); setCaSpacesError('') }} style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>{caTargetAssign.residents.length >= 2 ? 'Close' : 'Cancel'}</button>
                        {caTargetAssign.residents.length < 2 && (
                          <button onClick={caSubmitAssignSpace} disabled={!caAssignFormEmail} style={{ flex:1, padding:'10px', background: caAssignFormEmail ? '#3b82f6' : '#555', color:'white', border:'none', borderRadius:'6px', cursor: caAssignFormEmail ? 'pointer' : 'not-allowed', fontSize:'12px', fontWeight:'bold' }}>Add</button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* REASSIGN modal — DROPPED (v1.1 multi-resident).
                    Manager UX = 2 explicit clicks (per-resident free + add). */}

                {/* FREE modal — v1.1 multi-resident: whole-space OR per-resident.
                    INVARIANT: removing a tie NEVER touches vehicles or the
                    resident's authorization. */}
                {caTargetFree && (
                  <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:'20px' }}>
                    <div className="modal-card" style={{ background:'#161b26', border:'1px solid #f59e0b', borderRadius:'14px', padding:'22px', maxWidth:'440px', width:'100%' }}>
                      <p style={{ color:'#f59e0b', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>Free space</p>
                      <p style={{ color:'white', fontSize:'14px', margin:'0 0 12px' }}><strong style={{ fontFamily:'Courier New', color:'#C9A227' }}>{caTargetFree.label}</strong></p>

                      {caTargetFree.residents.length === 0 ? (
                        <p style={{ color:'#aaa', fontSize:'12px', margin:'0 0 14px' }}>This space already has no residents tied.</p>
                      ) : caTargetFree.residents.length === 1 ? (
                        <p style={{ color:'#aaa', fontSize:'12px', margin:'0 0 14px' }}>
                          Free this space from <strong style={{ color:'white' }}>{caTargetFree.residents[0].name || caTargetFree.residents[0].email}</strong>?
                          Space returns to available. Resident&apos;s vehicles + authorization are untouched.
                        </p>
                      ) : (
                        <>
                          <p style={{ color:'#aaa', fontSize:'12px', margin:'0 0 10px' }}>This space has multiple residents tied. Pick one to remove, or free the whole space.</p>
                          <div style={{ marginBottom:'14px' }}>
                            {caTargetFree.residents.map(r => (
                              <label key={r.email} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'7px 10px', background: caFreeResidentEmail === r.email ? '#1e3a5f' : '#0f1117', border: `1px solid ${caFreeResidentEmail === r.email ? '#3b82f6' : '#2a2f3d'}`, borderRadius:'6px', marginBottom:'4px', cursor:'pointer' }}>
                                <input type="radio" name="ca-free-resident" checked={caFreeResidentEmail === r.email} onChange={() => setCaFreeResidentEmail(r.email)} />
                                <span style={{ color:'white', fontSize:'13px' }}>{r.name || r.email}</span>
                                {r.unit && <span style={{ color:'#666', fontSize:'11px' }}>· Unit {r.unit}</span>}
                              </label>
                            ))}
                            <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'7px 10px', background: caFreeResidentEmail === null ? '#3a2a08' : '#0f1117', border: `1px solid ${caFreeResidentEmail === null ? '#f59e0b' : '#2a2f3d'}`, borderRadius:'6px', marginTop:'6px', cursor:'pointer' }}>
                              <input type="radio" name="ca-free-resident" checked={caFreeResidentEmail === null} onChange={() => setCaFreeResidentEmail(null)} />
                              <span style={{ color:'#fbbf24', fontSize:'13px', fontWeight:'bold' }}>Free entire space (remove all {caTargetFree.residents.length} residents)</span>
                            </label>
                          </div>
                        </>
                      )}

                      {caSpacesError && <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}><p style={{ color:'#f44336', fontSize:'12px', margin:'0' }}>{caSpacesError}</p></div>}
                      <div style={{ display:'flex', gap:'8px' }}>
                        <button onClick={() => { setCaTargetFree(null); setCaFreeResidentEmail(null); setCaSpacesError('') }} style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Cancel</button>
                        {caTargetFree.residents.length > 0 && (
                          <button
                            onClick={() => {
                              // 1-resident state: auto-pick that resident for per-resident free
                              // (UX equivalent to "free outright" but writes the per-resident audit).
                              // N-resident state: respect the radio selection.
                              if (caTargetFree.residents.length === 1 && caFreeResidentEmail === null) {
                                setCaFreeResidentEmail(caTargetFree.residents[0].email)
                              }
                              caSubmitFreeSpace()
                            }}
                            style={{ flex:1, padding:'10px', background:'#f59e0b', color:'#0f1117', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>
                            {caFreeResidentEmail === null && caTargetFree.residents.length > 1 ? 'Free entire space' : 'Remove'}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
                {caTargetDecommission && (
                  <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:'20px' }}>
                    <div className="modal-card" style={{ background:'#161b26', border:'1px solid #991b1b', borderRadius:'14px', padding:'22px', maxWidth:'400px', width:'100%' }}>
                      <p style={{ color:'#f44336', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>Decommission space</p>
                      <p style={{ color:'white', fontSize:'14px', margin:'0 0 4px' }}><strong style={{ fontFamily:'Courier New', color:'#C9A227' }}>{caTargetDecommission.label}</strong></p>
                      <p style={{ color:'#aaa', fontSize:'12px', margin:'0 0 14px' }}>Mark inactive (history-only). Row + audit trail remain.</p>
                      {caSpacesError && <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}><p style={{ color:'#f44336', fontSize:'12px', margin:'0' }}>{caSpacesError}</p></div>}
                      <div style={{ display:'flex', gap:'8px' }}>
                        <button onClick={() => { setCaTargetDecommission(null); setCaSpacesError('') }} style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Cancel</button>
                        <button onClick={caSubmitDecommissionSpace} style={{ flex:1, padding:'10px', background:'#991b1b', color:'white', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Decommission</button>
                      </div>
                    </div>
                  </div>
                )}

                {/* SPACE-DETAIL modal (v1.1 commit 6) — same component as
                    manager portal. onMutate refetches both CA dashboard +
                    list so the parent's `s.residents` cap-aware buttons
                    stay in sync. */}
                {caTargetSpaceDetail && (
                  <SpaceDetailModal
                    space={caTargetSpaceDetail}
                    property={caTargetSpaceDetail.property}
                    onClose={() => setCaTargetSpaceDetail(null)}
                    onMutate={async () => {
                      await caRefetchSpacesDashboard()
                      // Finding B v3 root-cause fix (Mateo Aug 20):
                      // read fresh rows from the return, not the
                      // stale caSpacesList closure. Same shape as
                      // manager/page.tsx onMutate.
                      const freshRows = await caRefetchSpacesList()
                      const refreshed = freshRows.find(s => s.id === caTargetSpaceDetail.id)
                      if (refreshed) setCaTargetSpaceDetail(refreshed)
                    }}
                    // 2026-08-19 designated-vehicle Commit 4 — CA parity.
                    // CA has no isReadOnly concept within its scope; the
                    // RPC's role gate accepts both manager + company_admin.
                    showDesignation={true}
                    canEditDesignation={true}
                    // 🟢 2026-08-30 Reserved-space payments Commit 3b —
                    // CA has full access (record + void). Server (Commit
                    // 3a RPC role gates) allows CA on both.
                    showPayments={true}
                    canRecordPayment={true}
                    canVoidPayment={true}
                  />
                )}

                {/* House-rules CA modal was originally placed here on
                    2026-08-20 (0-len block deleted). It sat inside
                    the manageSection === 'spaces' block; the trigger
                    is on the PROPERTIES tab → modal never mounted →
                    "View rules" click produced no visible change (Aug
                    20 defect). Modal now lives at page root before
                    </main> per Mateo's guidance: "mount the modal at
                    the page root rather than inside the property
                    card." Keeping this pointer so nobody re-nests it. */}

                {caTargetEdit && (
                  <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:'20px' }}>
                    <div className="modal-card" style={{ background:'#161b26', border:'1px solid #C9A227', borderRadius:'14px', padding:'22px', maxWidth:'440px', width:'100%' }}>
                      <p style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 12px', fontWeight:'bold' }}>Edit space metadata</p>
                      <label style={lbl}>Label *</label>
                      <input value={caEditForm.label} onChange={e => setCaEditForm({ ...caEditForm, label: e.target.value })} style={inp} />
                      <label style={lbl}>Type *</label>
                      <select value={caEditForm.type} onChange={e => setCaEditForm({ ...caEditForm, type: e.target.value as SpaceType })} style={inp}>
                        {SPACE_TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
                      </select>
                      <label style={lbl}>Description (location + notes)</label>
                      <textarea value={caEditForm.description} onChange={e => setCaEditForm({ ...caEditForm, description: e.target.value })}
                        placeholder="e.g. North lot row 3 · covered · near mailroom"
                        style={{ ...inp, minHeight:'50px', resize:'vertical', fontFamily:'Arial' }} />
                      {/* 🟢 2026-08-29 Reserved-space payment tracking Commit 1 —
                          mirrors manager form. NULL = no fee. Not billed by us. */}
                      <label style={lbl}>Monthly fee (USD, optional — property tracks; not billed by us)</label>
                      <input
                        type='number'
                        step='0.01'
                        min='0'
                        value={caEditForm.monthly_fee ?? ''}
                        onChange={e => setCaEditForm({ ...caEditForm, monthly_fee: e.target.value === '' ? null : parseFloat(e.target.value) })}
                        placeholder='e.g. 25.00 (leave blank if none)'
                        style={inp}
                      />
                      <label style={{ display:'flex', alignItems:'center', gap:'6px', cursor:'pointer', margin:'4px 0 12px' }}>
                        <input type='checkbox' checked={caEditForm.is_bundled} onChange={e => setCaEditForm({ ...caEditForm, is_bundled: e.target.checked })} />
                        <span style={{ color:'#aaa', fontSize:'12px' }}>Bundled / paid (reference flag)</span>
                      </label>
                      {caSpacesError && <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}><p style={{ color:'#f44336', fontSize:'12px', margin:'0' }}>{caSpacesError}</p></div>}
                      <div style={{ display:'flex', gap:'8px' }}>
                        <button onClick={() => { setCaTargetEdit(null); setCaSpacesError('') }} style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Cancel</button>
                        <button onClick={caSubmitEditMetadata} style={{ flex:1, padding:'10px', background:'#C9A227', color:'#0f1117', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Save</button>
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Spaces v1 commit 4 — per-type pool results modal (Promise.allSettled
            outcome from property create/edit form). Surfaces per-type success/
            skip/fail with retry-failed-only action. */}
        {spacePoolResults && (
          <div style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'center', justifyContent:'center', padding:'20px' }}>
            <div className="modal-card" style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'14px', padding:'22px', maxWidth:'480px', width:'100%' }}>
              <p style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>Space pool results</p>
              <p style={{ color:'white', fontSize:'14px', margin:'0 0 14px' }}>Property: <strong>{spacePoolResults.property}</strong></p>
              <div style={{ background:'#0f1117', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'10px 14px', marginBottom:'14px' }}>
                {spacePoolResults.results.map((r) => (
                  <div key={r.type} style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', padding:'4px 0', borderBottom:'1px solid #1e2535' }}>
                    <span style={{ color:'#aaa', fontSize:'12px', minWidth:'80px' }}>{TYPE_LABELS[r.type]}</span>
                    {r.status === 'success' && <span style={{ color:'#4caf50', fontSize:'12px' }}>✓ {r.count} generated</span>}
                    {r.status === 'skipped' && <span style={{ color:'#666', fontSize:'12px' }}>— skipped (count was 0)</span>}
                    {r.status === 'failed' && <span style={{ color:'#f44336', fontSize:'11px', maxWidth:'280px', textAlign:'right' }}>✗ {r.error}</span>}
                  </div>
                ))}
              </div>
              <div style={{ display:'flex', gap:'8px' }}>
                <button onClick={() => setSpacePoolResults(null)}
                  style={{ flex:1, padding:'10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Close</button>
                {spacePoolResults.results.some(r => r.status === 'failed') && (
                  <button onClick={async () => {
                      const failedTypes = spacePoolResults.results.filter(r => r.status === 'failed').map(r => r.type)
                      const propertyName = spacePoolResults.property
                      setSpacePoolResults(null)
                      await runSpacePoolGenerate(propertyName, failedTypes)
                    }}
                    style={{ flex:1, padding:'10px', background:'#C9A227', color:'#0f1117', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold' }}>Retry failed</button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ── QR CODES ── */}
        {/* Gate repeated here so a stale activeTab — a role change mid
            session — cannot render the panel without the tab. */}
        {/* 🔴 A LOG AT THE RENDER DECISION. The assign-drivers panel got
            one on 09-16 for exactly this reason: absence is the least
            informative thing a screen can report, and without this the
            only available fact is "the tab isn't there" — which is true
            of a dead branch, a failed gate and a stale role alike.
            Fires whenever the tab is selected, and says which of them
            it is. */}
        {activeTab === 'plate-activity' && (() => {
          console.info('[plate-activity] render decision', {
            active_tab: activeTab,
            role: role?.role ?? null,
            isCA,
            gate_passed: isCA,
            branch: 'CA_CRM_REDESIGN=' + String(CA_CRM_REDESIGN),
            properties_loaded: (properties ?? []).length,
            active_properties: (properties ?? []).filter((p: any) => p.is_active).length,
          })
          return null
        })()}
        {activeTab === 'plate-activity' && isCA && (
          <CaPlateActivityTab properties={(properties ?? []).filter((p: any) => p.is_active).map((p: any) => ({ name: p.name }))} />
        )}

        {activeTab === 'qrcodes' && (
          <div>
            <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Individual Property QR Codes</p>

            {properties.map((prop, i) => {
              const url = `${BASE_URL}/visitor?property=${encodeURIComponent(prop.name)}`
              const canvasId = `qr-prop-${i}`
              return (
                <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'20px', marginBottom:'12px', textAlign:'center' }}>
                  <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0 0 16px' }}>{prop.name}</p>
                  <div id={canvasId} style={{ display:'flex', justifyContent:'center', marginBottom:'12px' }}>
                    <QRCodeCanvas value={url} size={160} level="H" includeMargin={true} />
                  </div>
                  <QRLinkAffordance url={url} />
                  <button onClick={() => printQRSign({ canvasId, title: prop.name, subtitle: prop.address || '', kind: 'visitor', url, company: role?.company })}
                    style={{ width:'100%', padding:'10px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'7px', cursor:'pointer', fontFamily:'Arial' }}>
                    Print This Sign
                  </button>
                </div>
              )
            })}

            {properties.length === 0 && (
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center', marginBottom:'12px' }}>
                <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No properties assigned</p>
              </div>
            )}

            <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'20px 0 4px' }}>Multi-Property QR Code</p>
            <p style={{ color:'#888', fontSize:'12px', margin:'0 0 12px', lineHeight:'1.5' }}>Use this QR code when visitors need to choose which property they are visiting.</p>

            {(() => {
              const companyUrl = `${BASE_URL}/visitor-select?company=${encodeURIComponent(role?.company || '')}`
              return (
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'20px', marginBottom:'12px', textAlign:'center' }}>
                  <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0 0 4px' }}>Company Visitor Pass — Visitor Selects Property</p>
                  <p style={{ color:'#888', fontSize:'12px', margin:'0 0 16px', lineHeight:'1.5' }}>Visitors scan this once and then pick which property they are visiting.</p>
                  <div id="qr-company" style={{ display:'flex', justifyContent:'center', marginBottom:'12px' }}>
                    <QRCodeCanvas value={companyUrl} size={160} level="H" includeMargin={true} />
                  </div>
                  <QRLinkAffordance url={companyUrl} />
                  <button onClick={() => printQRSign({ canvasId: 'qr-company', title: role?.company || '', subtitle: 'Select your property after scanning', kind: 'visitor', url: companyUrl, company: role?.company })}
                    style={{ width:'100%', padding:'10px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'7px', cursor:'pointer', fontFamily:'Arial' }}>
                    Print This Sign
                  </button>
                </div>
              )
            })()}

            {/* Registration QR Codes */}
            <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'20px 0 4px' }}>Resident Registration QR Codes</p>
            <p style={{ color:'#888', fontSize:'12px', margin:'0 0 12px', lineHeight:'1.5' }}>Share these with new residents so they can self-register. Their account requires manager approval before login.</p>

            {properties.map((prop, i) => {
              const regUrl = `${BASE_URL}/register?property=${encodeURIComponent(prop.name)}&company=${encodeURIComponent(role?.company || '')}`
              const canvasId = `qr-reg-${i}`
              return (
                <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'20px', marginBottom:'12px', textAlign:'center' }}>
                  <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0 0 4px' }}>{prop.name}</p>
                  <p style={{ color:'#555', fontSize:'11px', margin:'0 0 14px' }}>New Resident Registration</p>
                  <div id={canvasId} style={{ display:'flex', justifyContent:'center', marginBottom:'12px' }}>
                    <QRCodeCanvas value={regUrl} size={160} level="H" includeMargin={true} />
                  </div>
                  <QRLinkAffordance url={regUrl} />
                  {/* 2026-07-15 QR cluster — was an inline tw.document.write
                      template with its own copy (kind='resident' shape). Now
                      folded into printQRSign so all six call sites share one
                      parameterized template + the fallback URL affordance. */}
                  <button onClick={() => printQRSign({ canvasId, title: prop.name, subtitle: 'New resident self-registration', kind: 'resident', url: regUrl, company: role?.company })}
                    style={{ width:'100%', padding:'10px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'7px', cursor:'pointer', fontFamily:'Arial' }}>
                    Print This Sign
                  </button>
                </div>
              )
            })}

            {/* ════════════════════════════════════════════════════════
                Login-setup QR — the SECOND flyer, for a bulk-loaded
                property. Ruled 2026-10-15.
                ════════════════════════════════════════════════════════
                🔴 GATED ON bulk_onboarding_enabled, SO FLAG OFF = THIS
                SCREEN UNCHANGED. A company that never uploaded a
                resident file has nobody to claim an account, so a
                second flyer would be one more thing to explain at every
                property for no reason.

                🔴 AND IT IS A SECOND FLYER, NOT A REPLACEMENT. The
                registration QR above stays exactly as it is, for
                everyone. A property that was bulk-loaded still gets new
                residents who were never in the file, and they need the
                normal three-step signup. The two flyers answer two
                different questions:
                  "I just moved in"            → Registration (above)
                  "my office says I'm set up"  → Login setup (here)
                and /claim itself carries a "Register here →" link, so a
                resident who picks the wrong flyer is not stuck. */}
            {showClaimFlyer({ bulkOnboardingEnabled, residentPortal: hasFeature(FEATURE_FLAGS.RESIDENT_PORTAL, getCompanyContext()) === true }) && (
              <>
                <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'20px 0 4px' }}>Resident Login Setup QR Codes</p>
                <p style={{ color:'#888', fontSize:'12px', margin:'0 0 12px', lineHeight:'1.5' }}>
                  For properties where you uploaded a resident file. Residents already on file enter
                  their email and get a setup link — no forms, and no manager approval needed, because
                  you already approved them when you uploaded them.
                </p>
                {properties.map((prop, i) => {
                  const claimUrl = claimFlyerUrl(BASE_URL, prop.name, role?.company || '')
                  const canvasId = `qr-claim-${i}`
                  return (
                    <div key={`claim-${i}`} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'20px', marginBottom:'12px', textAlign:'center' }}>
                      <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0 0 4px' }}>{prop.name}</p>
                      <p style={{ color:'#555', fontSize:'11px', margin:'0 0 14px' }}>Set Up Your Login</p>
                      <div id={canvasId} style={{ display:'flex', justifyContent:'center', marginBottom:'12px' }}>
                        <QRCodeCanvas value={claimUrl} size={160} level="H" includeMargin={true} />
                      </div>
                      <QRLinkAffordance url={claimUrl} />
                      <button onClick={() => printQRSign({ canvasId, title: prop.name, subtitle: 'Already on file — set up your login', kind: 'claim', url: claimUrl, company: role?.company })}
                        style={{ width:'100%', padding:'10px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'7px', cursor:'pointer', fontFamily:'Arial' }}>
                        Print This Sign
                      </button>
                    </div>
                  )
                })}
              </>
            )}
          </div>
        )}

        {/* ── MANAGE ── */}
        {activeTab === 'manage' && (
          <div>
            {/* SECTION 1 — Properties (CA CRM Slice 2) — two-panel list+detail
                behind CA_CRM_REDESIGN. Reuses existing state + handlers:
                  · properties (already fetched at reloadProperties)
                  · companyUsers (managers derivable — no new fetch)
                  · updateProperty / togglePropertyActive (existing)
                  · printQRSign (existing)
                  · hasFeature(RESIDENT_PORTAL) to gate the resident-signup QR
                Old flat-list render preserved behind !CA_CRM_REDESIGN for rollback. */}
            {manageSection === 'properties' && CA_CRM_REDESIGN && (() => {
              const ctx = getCompanyContext()
              const showResidentQR = hasFeature(FEATURE_FLAGS.RESIDENT_PORTAL, ctx) === true
              const q = crmPropertySearch.trim().toLowerCase()
              const filtered = properties
                .filter(p => crmPropertiesShowActive ? p.is_active : true)
                .filter(p =>
                  !q || String(p.name || '').toLowerCase().includes(q) || String(p.address || '').toLowerCase().includes(q)
                )
              const selected = properties.find(p => p.id === selectedPropertyId)
                ?? filtered[0]
                ?? null
              const selectedName = selected?.name || ''
              // Assigned managers — derive from companyUsers by role + property.
              // Client-side filter, zero new fetches. Comparison lowercased on
              // both sides for robustness against case drift in user_roles.property.
              const assignedManagers = selected
                ? companyUsers.filter((u: any) =>
                    (u.role === 'manager' || u.role === 'leasing_agent')
                    && Array.isArray(u.property)
                    && u.property.some((p: string) => String(p).toLowerCase() === String(selectedName).toLowerCase())
                  )
                : []
              return (
                <div>
                  {propMsg && msgBox(propMsg, propMsgKind)}
                  {/* Driver assignment step — mounted in BOTH properties
                      branches. It was inlined in the !CA_CRM_REDESIGN
                      block only, which is dead code while the flag is
                      true, so it never rendered. */}
                  {renderAssignDriversPanel()}
                  {/* CA CRM refactor 2026-07-05 — Add Property affordance carried
                      into the Slice-2 CRM so it works under the redesign flag.
                      Button + form fields inline; existing saveProperty handler. */}
                  {isCA && !showAddProperty && (() => {
                    const activeCount = properties.filter(p => p.is_active).length
                    const limit = getLimit(FEATURE_FLAGS.MAX_PROPERTIES, ctx)
                    const atLimit = limit >= 0 && activeCount >= limit
                    if (atLimit) return null
                    return addBtn('+ Add Property', () => { setShowAddProperty(true); setPropMsg('') })
                  })()}
                  {showAddProperty && isCA && (
                    <div style={{ background:'#0d1520', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                      <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Property</p>
                      {[
                        { key:'name', label:'Property Name *', placeholder:'Sunset Apartments' },
                        { key:'address', label:'Address', placeholder:'123 Main St' },
                        { key:'city', label:'City', placeholder:'Houston' },
                        { key:'state', label:'State', placeholder:'TX' },
                        { key:'zip', label:'ZIP Code', placeholder:'77001' },
                        { key:'visitor_capacity', label:'Visitor parking spaces', placeholder:'e.g. 20' },
                        { key:'pm_name', label:'Property Manager Name', placeholder:'John Smith' },
                        { key:'pm_phone', label:'PM Phone', placeholder:'(713) 555-0123' },
                        { key:'pm_email', label:'PM Email', placeholder:'pm@example.com' },
                      ].map(f => (
                        <div key={f.key}>
                          <label style={lbl}>{f.label}</label>
                          <input value={(newProperty as any)[f.key]} onChange={e => setNewProperty({ ...newProperty, [f.key]: e.target.value })} placeholder={f.placeholder} style={inp} />
                          {/* Naming the thing it ISN'T, because one live
                              property already looks like it was set on
                              that assumption (Summerset, 180). */}
                          {f.key === 'visitor_capacity' && (
                            <p style={{ color:'#555', fontSize:'10px', margin:'2px 0 0', lineHeight:1.5 }}>
                              How many visitor spaces the property has. This does <strong>not</strong> limit visitor passes — use the pass limit below for that.
                            </p>
                          )}
                        </div>
                      ))}
                      {/* ── Visitor pass limit (2026-09-17) ───────────────
                          🔴 TWO SIMILARLY-NAMED COLUMNS, AND ONLY ONE OF
                          THEM LIMITS ANYTHING:
                            visitor_capacity   — how many visitor parking
                                                 SPACES exist. A spaces
                                                 metric (app/lib/spaces.ts:19).
                                                 Limits nothing.
                            visitor_pass_limit — what
                                                 enforce_visitor_pass_limit()
                                                 actually reads.
                          The add form exposed only the first, labelled
                          "Visitor Capacity", and 8 of 16 live properties
                          have it set against 1 with a real pass limit —
                          including A1's Summerset at 180, which is the
                          shape of a number someone picks believing it
                          caps passes. Hence the explicit "does not limit"
                          line on that field and this one being added.

                          🔴 THE SEMANTIC IS PER-VEHICLE-PER-30-DAYS, and
                          nobody guesses that. 20260729_visitor_pass_
                          rolling_30_semantics.sql:95-98 counts passes
                          WHERE property = this property AND normalized
                          plate = this plate AND created_at > now() - 30
                          days. So 3-5 is the sane range and the old
                          placeholder of 120 was thirty times any
                          sensible value.

                          Blank → NULL → unlimited, explicitly, at
                          20260729:77. No migration, no backfill. */}
                      <div style={{ marginTop:'8px', padding:'10px 12px', background:'#0d1520', border:'1px solid #3a4055', borderRadius:'8px' }}>
                        <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 6px' }}>Visitor pass limit (optional)</p>
                        <p style={{ color:'#888', fontSize:'10px', margin:'0 0 8px', lineHeight:1.6 }}>
                          How many passes <strong>one vehicle</strong> can be issued at this property in any 30 days.
                          Leave blank for no limit. Most properties use 3&ndash;5.
                          The property manager can change this later.
                        </p>
                        <input
                          type="number"
                          min={1}
                          value={newProperty.visitor_pass_limit}
                          onChange={e => setNewProperty({ ...newProperty, visitor_pass_limit: e.target.value })}
                          placeholder="e.g. 4"
                          style={inp} />
                      </div>
                      <div style={{ marginTop:'8px', padding:'10px 12px', background:'#0d1520', border:'1px solid #3a4055', borderRadius:'8px' }}>
                        <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 6px' }}>Towing Authorization (optional)</p>
                        <p style={{ color:'#555', fontSize:'10px', margin:'0 0 8px', fontStyle:'italic' }}>Upload the signed authorization PDF after saving — via Edit once the property exists.</p>
                        <label style={lbl}>Expiration Date</label>
                        <input type="date" value={newProperty.authorization_expiration_date} onChange={e => setNewProperty({ ...newProperty, authorization_expiration_date: e.target.value })} style={inp} />
                        <label style={lbl}>Notes</label>
                        <textarea value={newProperty.authorization_notes} maxLength={1000} onChange={e => setNewProperty({ ...newProperty, authorization_notes: e.target.value })} placeholder="Renewal terms, contact info, special conditions" style={{ ...inp, minHeight:'56px', resize:'vertical' as const }} />
                      </div>
                      {/* Spaces v1 commit 4 — per-type reserved space pool (optional).
                          Restored here after 4b071a6 dropped it from the new Add
                          form. saveProperty already calls runSpacePoolGenerate
                          off spacePoolCounts — this JSX just feeds that state.
                          Add-only per Jose lock #3: lowering a count does NOT
                          remove existing spaces — use Decommission for that. */}
                      <div style={{ marginTop:'8px', padding:'10px 12px', background:'#0d1520', border:'1px solid #3a4055', borderRadius:'8px' }}>
                        <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 4px' }}>Reserved space pool (optional)</p>
                        <p style={{ color:'#555', fontSize:'10px', margin:'0 0 8px', fontStyle:'italic' }}>Enter how many spaces of each type to generate. Labels auto-assign (CP-1, G-1, etc.). Rename via the Spaces tab. <strong>Add-only</strong>: lowering a number does NOT remove existing spaces — use Decommission for that.</p>
                        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(120px, 1fr))', gap:'8px' }}>
                          {SPACE_TYPES.map(t => (
                            <div key={t}>
                              <label style={{ ...lbl, fontSize:'10px' }}>{TYPE_LABELS[t]}</label>
                              <input type="number" min="0" value={spacePoolCounts[t]}
                                onChange={e => setSpacePoolCounts({ ...spacePoolCounts, [t]: e.target.value })}
                                placeholder="0" style={inp} />
                            </div>
                          ))}
                        </div>
                      </div>
                      <div style={{ display:'flex', gap:'8px', marginTop:'10px' }}>
                        <button onClick={saveProperty} disabled={spacePoolSubmitting}
                          style={{ flex:1, padding:'11px', background: spacePoolSubmitting ? '#555' : '#C9A227', color: spacePoolSubmitting ? '#888' : '#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: spacePoolSubmitting ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
                          {spacePoolSubmitting ? 'Generating spaces…' : 'Add Property'}
                        </button>
                        <button onClick={() => { setShowAddProperty(false); setPropMsg(''); setSpacePoolCounts({ regular: '', carport: '', garage: '', covered: '', handicap: '', employee: '' }) }} style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                      </div>
                    </div>
                  )}
                  <div style={{ display:'grid', gridTemplateColumns:'340px 1fr', gap:'14px' }}>
                    {/* Left list */}
                    <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'12px', overflow:'hidden' }}>
                      <div style={{ padding:'14px 14px 10px', borderBottom:'1px solid #2a2f3d' }}>
                        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline', marginBottom:'10px' }}>
                          <h3 style={{ margin:0, color:'white', fontSize:'14px', fontWeight:'bold' }}>Properties</h3>
                          <span style={{ color:'#555', fontSize:'11px' }}>{filtered.length} {filtered.length === 1 ? 'property' : 'properties'}</span>
                        </div>
                        <input value={crmPropertySearch} onChange={e => setCrmPropertySearch(e.target.value)}
                          placeholder="Search name, address…"
                          style={{ width:'100%', padding:'8px 10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'8px', color:'white', fontSize:'12px', fontFamily:'Arial', boxSizing:'border-box' }} />
                        {/* Active-only carry-over — default true, matches legacy pill. */}
                        <button onClick={() => setCrmPropertiesShowActive(s => !s)}
                          style={{ marginTop:'8px', padding:'4px 10px',
                            background: crmPropertiesShowActive ? '#1a1f2e' : '#111',
                            color: crmPropertiesShowActive ? '#C9A227' : '#555',
                            border:`1px solid ${crmPropertiesShowActive ? '#C9A227' : '#333'}`,
                            borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial' }}>
                          {crmPropertiesShowActive ? '● Active only' : '○ Show all'}
                        </button>
                      </div>
                      <div style={{ maxHeight:'560px', overflow:'auto' }}>
                        {filtered.length === 0 ? (
                          <div style={{ padding:'32px 16px', textAlign:'center', color:'#555', fontSize:'12px' }}>No properties match</div>
                        ) : filtered.map(p => {
                          const isSel = selected?.id === p.id
                          return (
                            <div key={p.id} onClick={() => setSelectedPropertyId(p.id)}
                              style={{ padding:'12px 14px', borderBottom:'1px solid #2a2f3d', cursor:'pointer',
                                background: isSel ? '#1e2535' : 'transparent',
                                borderLeft: isSel ? '3px solid #C9A227' : '3px solid transparent' }}>
                              <div style={{ display:'flex', justifyContent:'space-between', gap:'8px', alignItems:'baseline' }}>
                                <span style={{ color:'white', fontSize:'13px', fontWeight:'bold' }}>{p.name}</span>
                                <span style={{ background: p.is_active ? '#1a3a1a' : '#2a1a1a', color: p.is_active ? '#4caf50' : '#f44336',
                                  padding:'2px 7px', borderRadius:'8px', fontSize:'10px', fontWeight:'bold' }}>
                                  {p.is_active ? 'Active' : 'Inactive'}
                                </span>
                              </div>
                              <div style={{ color:'#888', fontSize:'11px', marginTop:'3px', whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>
                                {p.address || 'no address'}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>

                    {/* Right detail */}
                    <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'12px', padding:'18px' }}>
                      {!selected ? (
                        <div style={{ padding:'44px 20px', textAlign:'center', color:'#555' }}>Select a property from the list</div>
                      ) : (
                        <>
                          {/* Header */}
                          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:'12px', marginBottom:'16px', flexWrap:'wrap' }}>
                            <div>
                              <h2 style={{ margin:0, color:'white', fontSize:'20px', fontWeight:'bold' }}>{selected.name}</h2>
                              <p style={{ margin:'4px 0 0', color:'#aaa', fontSize:'12.5px' }}>
                                {selected.address || '—'}
                                {(selected.city || selected.state || selected.zip) && (
                                  <span style={{ color:'#888' }}> · {[selected.city, selected.state, selected.zip].filter(Boolean).join(', ')}</span>
                                )}
                              </p>
                            </div>
                            <div style={{ display:'flex', gap:'8px', flexWrap:'wrap' }}>
                              <button onClick={async () => {
                                setEditingProperty({ ...selected })
                                // Remember the loaded pass limit so the save
                                // can tell "the CA changed this" from "the
                                // form merely had it loaded".
                                setEditingPassLimitOriginal(
                                  (selected as any)?.visitor_pass_limit == null ? '' : String((selected as any).visitor_pass_limit),
                                )
                                scrollAndFocusEditPanel('ca-edit-property')
                                // Rename-lock count fetch (2026-07-16): parallel
                                // count over 3 assignment carriers scoped by
                                // company. Non-blocking — the UI mounts the
                                // form immediately, then the chip / lock
                                // updates when the count resolves.
                                setEditingPropertyRefCount(null)
                                const co = role?.company || ''
                                const [urRes, drRes, reRes] = await Promise.all([
                                  supabase.from('user_roles').select('id', { count: 'exact', head: true })
                                    .contains('property', [selected.name])
                                    .ilike('company', escapeIlikeValue(co)),
                                  supabase.from('drivers').select('id', { count: 'exact', head: true })
                                    .contains('assigned_properties', [selected.name])
                                    .ilike('company', escapeIlikeValue(co)),
                                  supabase.from('residents').select('id', { count: 'exact', head: true })
                                    .eq('property', selected.name)
                                    .ilike('company', escapeIlikeValue(co)),
                                ])
                                const total = (urRes.count ?? 0) + (drRes.count ?? 0) + (reRes.count ?? 0)
                                setEditingPropertyRefCount(total)
                              }}
                                style={{ padding:'8px 14px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', fontSize:'12px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Edit</button>
                              {selected.is_active
                                ? <button onClick={() => togglePropertyActive(selected)}
                                    style={{ padding:'8px 14px', background:'#2a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'6px', fontSize:'12px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Deactivate</button>
                                : <button onClick={() => togglePropertyActive(selected)}
                                    style={{ padding:'8px 14px', background:'#1a3a1a', color:'#4caf50', border:'1px solid #2e7d32', borderRadius:'6px', fontSize:'12px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Reactivate</button>
                              }
                            </div>
                          </div>

                          {/* Support contact */}
                          <div style={{ marginBottom:'14px' }}>
                            <p style={{ color:'#C9A227', fontSize:'10.5px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>Support contact</p>
                            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px 14px', fontSize:'12.5px', color:'#aaa' }}>
                              <div><span style={{ color:'#555' }}>PM Name:</span> {selected.pm_name || '—'}</div>
                              <div><span style={{ color:'#555' }}>PM Phone:</span> {selected.pm_phone || '—'}</div>
                              <div style={{ gridColumn:'span 2' }}><span style={{ color:'#555' }}>PM Email:</span> {selected.pm_email || '—'}</div>
                            </div>
                          </div>

                          {/* Assigned managers */}
                          <div style={{ marginBottom:'14px' }}>
                            <p style={{ color:'#C9A227', fontSize:'10.5px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>
                              Assigned managers <span style={{ color:'#555', fontSize:'10.5px', textTransform:'none', letterSpacing:'normal' }}>({companyUsersIncomplete ? '—' : assignedManagers.length})</span>
                            </p>
                            {/* 🔴 "None" AND "COULD NOT DETERMINE" ARE DIFFERENT
                                ANSWERS. assignedManagers is derived by filtering
                                companyUsers, so a short read of that list renders
                                here as a confident "No managers assigned to this
                                property." Measured 2026-12-08: the read returned
                                1,000 of A1's 1,308 user_roles rows ordered by
                                email, so 2 of 21 managers were missing — and a
                                property staffed only by one of those two would
                                have read as unstaffed. */}
                            {companyUsersIncomplete ? (
                              <p style={{ color:'#d08770', fontSize:'12px', margin:'0' }}>
                                The user list could not be read in full, so assignments for this property cannot be shown. Refresh.
                              </p>
                            ) : assignedManagers.length === 0 ? (
                              <p style={{ color:'#555', fontSize:'12px', margin:'0' }}>No managers assigned to this property.</p>
                            ) : (
                              <div style={{ display:'flex', flexDirection:'column', gap:'4px' }}>
                                {assignedManagers.map((u: any, i: number) => (
                                  <div key={i} style={{ display:'flex', gap:'8px', fontSize:'12.5px', color:'#aaa' }}>
                                    <span style={{ fontFamily:'Courier New' }}>{u.email}</span>
                                    <span style={{ background: u.role === 'manager' ? 'rgba(201,162,39,0.14)' : 'rgba(80,150,210,0.14)',
                                      color: u.role === 'manager' ? '#C9A227' : '#6fb2e0',
                                      padding:'1px 7px', borderRadius:'10px', fontSize:'10px', fontWeight:'bold' }}>{u.role}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          {/* Authorization doc status */}
                          <div style={{ marginBottom:'14px' }}>
                            <p style={{ color:'#C9A227', fontSize:'10.5px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>Authorization document</p>
                            {selected.authorization_pdf_path ? (
                              <div style={{ fontSize:'12.5px', color:'#aaa' }}>
                                <span style={{ background:'#1a3a1a', color:'#4caf50', padding:'2px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>PDF on file</span>
                                {selected.authorization_expiration_date && (
                                  <span style={{ marginLeft:'10px', color:'#888' }}>Expires {selected.authorization_expiration_date}</span>
                                )}
                                <span style={{ marginLeft:'10px', color:'#555', fontSize:'11px' }}>· use Edit to replace / remove</span>
                              </div>
                            ) : (
                              <div style={{ fontSize:'12.5px', color:'#aaa' }}>
                                <span style={{ background:'#2a1a1a', color:'#f44336', padding:'2px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>Not uploaded</span>
                                <span style={{ marginLeft:'10px', color:'#555', fontSize:'11px' }}>· use Edit to upload the signed PDF</span>
                              </div>
                            )}
                          </div>

                          {/* 2026-08-20 house-rules arc Commit 4 — CA
                              read-only surface. Chip + View button.
                              Published-when-set, "Not published" pill
                              when null. Version + effective date on
                              the pill because CA is the dispatcher's
                              view (Jose Aug 20). Read-only throughout;
                              CA does not author. Absence of the View
                              button when unpublished is deliberate —
                              nothing to view. */}
                          <div style={{ marginBottom:'14px' }}>
                            <p style={{ color:'#C9A227', fontSize:'10.5px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 6px', fontWeight:'bold' }}>House rules</p>
                            {selected.house_rules_text ? (
                              <div style={{ fontSize:'12.5px', color:'#aaa', display:'flex', alignItems:'center', gap:'10px', flexWrap:'wrap' }}>
                                <span style={{ background:'#1a3a1a', color:'#4caf50', padding:'2px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>Published</span>
                                <span style={{ color:'#aaa' }}>v{selected.house_rules_version}</span>
                                {selected.house_rules_effective_date && (
                                  <span style={{ color:'#888' }}>· effective {selected.house_rules_effective_date}</span>
                                )}
                                <button
                                  onClick={() => caOpenHouseRulesModal(selected)}
                                  style={{ background:'none', border:'none', color:'#C9A227', fontSize:'12px', textDecoration:'underline', cursor:'pointer', padding:0, fontFamily:'inherit' }}
                                >View rules</button>
                              </div>
                            ) : selected.house_rules_version > 0 ? (
                              <div style={{ fontSize:'12.5px', color:'#aaa', display:'flex', alignItems:'center', gap:'10px', flexWrap:'wrap' }}>
                                <span style={{ background:'#1a1400', color:'#fbbf24', padding:'2px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>Unpublished</span>
                                <span style={{ color:'#555', fontSize:'11px' }}>· previously v{selected.house_rules_version}, view history for prior text</span>
                                <button
                                  onClick={() => caOpenHouseRulesModal(selected)}
                                  style={{ background:'none', border:'none', color:'#C9A227', fontSize:'12px', textDecoration:'underline', cursor:'pointer', padding:0, fontFamily:'inherit' }}
                                >View history</button>
                              </div>
                            ) : (
                              <div style={{ fontSize:'12.5px', color:'#aaa' }}>
                                <span style={{ background:'#1e2535', color:'#888', padding:'2px 8px', borderRadius:'10px', fontSize:'11px', fontWeight:'bold' }}>Not published</span>
                                <span style={{ marginLeft:'10px', color:'#555', fontSize:'11px' }}>· property manager authors in the manager portal</span>
                              </div>
                            )}
                          </div>

                          {/* QR block */}
                          <div>
                            <p style={{ color:'#C9A227', fontSize:'10.5px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 8px', fontWeight:'bold' }}>QR codes</p>
                            {/* 🔴 The claim card is gated on
                                showResidentQR AS WELL AS the flag. A
                                login-setup flyer for a company without
                                the resident portal would point at a
                                portal that is not in their tier — the
                                claim would succeed and land them
                                nowhere. The two gates mean different
                                things: showResidentQR is "is there a
                                portal to log into", the flag is "did
                                anyone get loaded into it". */}
                            <div style={{ display:'grid', gridTemplateColumns: `repeat(${1 + (showResidentQR ? 1 : 0) + (showClaimFlyer({ bulkOnboardingEnabled, residentPortal: showResidentQR }) ? 1 : 0)}, 1fr)`, gap:'10px' }}>
                              {/* Visitor Pass QR — always shown */}
                              {(() => {
                                const visitorUrl = `${BASE_URL}/visitor?property=${encodeURIComponent(selected.name)}`
                                const canvasId = `qr-${selected.id}`
                                return (
                                  <div style={{ background:'#0d1520', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', textAlign:'center' }}>
                                    <p style={{ color:'white', fontSize:'12px', fontWeight:'bold', margin:'0 0 8px' }}>Visitor Pass</p>
                                    <div id={canvasId} style={{ display:'flex', justifyContent:'center', marginBottom:'10px' }}>
                                      <QRCodeCanvas value={visitorUrl} size={140} level="H" includeMargin={true} />
                                    </div>
                                    <QRLinkAffordance url={visitorUrl} />
                                    <button onClick={() => printQRSign({ canvasId, title: selected.name, subtitle: selected.address || '', kind: 'visitor', url: visitorUrl, company: role?.company })}
                                      style={{ width:'100%', padding:'7px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', fontSize:'11px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Print sign</button>
                                  </div>
                                )
                              })()}
                              {/* Resident Self-Registration QR — gated on RESIDENT_PORTAL.
                                  Correct across the ENF_LEGACY transition automatically:
                                    · today (ENF_LEGACY under-configured): A1 shows visitor only
                                    · after ENF_LEGACY = all-on fix: A1 also shows resident-signup
                                    · PM tracks: always shown
                                    · Enforcement-Only: hidden (once matrix defines it) */}
                              {showResidentQR && (() => {
                                const regUrl = `${BASE_URL}/register?property=${encodeURIComponent(selected.name)}&company=${encodeURIComponent(role?.company || '')}`
                                const canvasId = `qr-reg-${selected.id}`
                                return (
                                  <div style={{ background:'#0d1520', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', textAlign:'center' }}>
                                    <p style={{ color:'white', fontSize:'12px', fontWeight:'bold', margin:'0 0 8px' }}>Resident Signup</p>
                                    <div id={canvasId} style={{ display:'flex', justifyContent:'center', marginBottom:'10px' }}>
                                      <QRCodeCanvas value={regUrl} size={140} level="H" includeMargin={true} />
                                    </div>
                                    <QRLinkAffordance url={regUrl} />
                                    <button onClick={() => printQRSign({ canvasId, title: selected.name, subtitle: 'New resident self-registration', kind: 'resident', url: regUrl, company: role?.company })}
                                      style={{ width:'100%', padding:'7px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', fontSize:'11px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Print sign</button>
                                  </div>
                                )
                              })()}
                              {/* Login Setup QR — the second flyer for a
                                  bulk-loaded property. Flag off → this
                                  card is absent and the grid falls back
                                  to its previous 1- or 2-column shape. */}
                              {showClaimFlyer({ bulkOnboardingEnabled, residentPortal: showResidentQR }) && (() => {
                                const claimUrl = claimFlyerUrl(BASE_URL, selected.name, role?.company || '')
                                const canvasId = `qr-claim-${selected.id}`
                                return (
                                  <div style={{ background:'#0d1520', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', textAlign:'center' }}>
                                    <p style={{ color:'white', fontSize:'12px', fontWeight:'bold', margin:'0 0 8px' }}>Login Setup</p>
                                    <div id={canvasId} style={{ display:'flex', justifyContent:'center', marginBottom:'10px' }}>
                                      <QRCodeCanvas value={claimUrl} size={140} level="H" includeMargin={true} />
                                    </div>
                                    <QRLinkAffordance url={claimUrl} />
                                    <button onClick={() => printQRSign({ canvasId, title: selected.name, subtitle: 'Already on file — set up your login', kind: 'claim', url: claimUrl, company: role?.company })}
                                      style={{ width:'100%', padding:'7px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', fontSize:'11px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Print sign</button>
                                  </div>
                                )
                              })()}
                            </div>
                          </div>

                          {/* AP-UI-REFINE (2026-07-24): CA surface is
                              READ-ONLY by product decision (separation of
                              powers) — management is the property manager's
                              call. The ap_ca_insert / ap_ca_update RLS
                              policies remain, so a CA can still write via
                              PostgREST. This is a UI decision, NOT access
                              control. Jose is gathering A1 feedback before
                              public signup; do not remove the policies or
                              the component without an explicit decision.
                              Collapsed by default — reference material on
                              an already-long per-property panel. Header +
                              empty-state copy carry the boundary
                              distinguishing standing authorization from
                              tow protection. */}
                          <div style={{ marginTop:'16px' }}>
                            {/*
                                Same reason as PhysicalPassSwitches. This mount is readOnly, so only
                                the collapse state and the loaded list carried over — but the key
                                costs nothing and removes the class from this panel entirely.
                            */}
                            <AuthorizedPlatesManager
                              key={selected.id}
                              propertyId={selected.id}
                              propertyName={selected.name}
                              readOnly
                              collapsible
                            />
                          </div>

                          {/* ── NOT PERMITTED PLATES (2026-10-11) ────────
                              Directly below Authorized Plates, as its own
                              red-headed section, so the two read as the
                              inverse of each other. Moved out of the
                              property Settings area on Jose's ruling.

                              In the CA portal for EVERY tier, including
                              Operator Starter — deliberately NOT gated on
                              hasFeature(RESIDENT_PORTAL) like the resident
                              QR block, because on Operator Starter there
                              are no residents to block and the payoff is
                              the driver lookup.

                              🔴 propertyId={selected.id} is the scoping
                              fix. The panel previously took only the name
                              and ran an unfiltered query, so it showed
                              every property in the company under
                              whichever one was selected. Enforcement was
                              never affected — proven by execution in
                              verify:prohibitions.

                              NOT readOnly, unlike AuthorizedPlatesManager
                              above: a company admin manages prohibitions
                              for their own properties, and
                              may_manage_prohibitions_at() is the real
                              authority inside each RPC. */}
                          <div style={{ marginTop:'16px' }}>
                            {/* Piece 0 — the ONLY write path for these two
                                columns is set_property_feature_switch, which
                                the component calls. Deliberately NOT a field
                                in the edit-property form below: that form
                                spreads its state into one direct UPDATE, so a
                                checkbox there would skip the audit row that
                                records the prior value. */}
                            {/*
                                🔴 key, not just props. useState reads its initial value only on
                                first mount, and `selected` changes while this panel stays
                                mounted — so the switches kept the FIRST property's values. After
                                viewing Northgate (both on) every property read ON. 2026-10-15.
                            */}
                            <PhysicalPassSwitches
                              key={selected.id}
                              propertyId={selected.id}
                              propertyName={selected.name}
                              canEdit={true}
                              parkingTags={!!(selected as any).parking_tags_enabled}
                              printablePasses={!!(selected as any).printable_visitor_passes_enabled}
                              onChanged={(name, enabled) => {
                                // Keep the loaded property row in step so the
                                // vehicle tag fields below react immediately,
                                // without a refetch that would collapse the
                                // open panel.
                                const col = name === 'parking_tags' ? 'parking_tags_enabled' : 'printable_visitor_passes_enabled'
                                setProperties(ps => ps.map((x: any) => x.id === selected.id ? { ...x, [col]: enabled } : x))
                              }}
                            />

                            <PlateProhibitionPanel
                              propertyId={selected.id}
                              property={selected.name}
                              canManage={true}
                            />
                          </div>

                          {/* CA CRM refactor 2026-07-05 — Edit form fields carried
                              inline. Existing saveProperty handler + auth-doc
                              upload/remove helpers. Fields mirror legacy edit form. */}
                          {editingProperty && editingProperty.id === selected.id && (
                            <div id="ca-edit-property" style={{ marginTop:'16px', paddingTop:'14px', borderTop:'1px solid #2a2f3d' }}>
                              <p style={{ color:'#C9A227', fontSize:'11px', margin:'0 0 10px', textTransform:'uppercase', letterSpacing:'0.06em', fontWeight:'bold' }}>Edit property</p>
                              {[
                                { key:'name', label:'Property Name *' },
                                { key:'address', label:'Address' },
                                { key:'city', label:'City' },
                                { key:'state', label:'State' },
                                { key:'zip', label:'ZIP Code' },
                                { key:'visitor_capacity', label:'Visitor parking spaces' },
                                { key:'pm_name', label:'PM Name' },
                                { key:'pm_phone', label:'PM Phone' },
                                { key:'pm_email', label:'PM Email' },
                              ].map(f => {
                                // Rename-lock (2026-07-16, count-based) — property
                                // name is renamable at 0 assignments (fresh-typo
                                // case) OR when role='admin'. Locked at ≥1
                                // assignment for non-admin.
                                // DB trigger trg_properties_name_block_rename is
                                // the ground-truth guard; this UI lock is the
                                // discovery affordance so a CA doesn't type a
                                // new name and hit a server error on Save.
                                // See migrations/20260715_property_name_block_rename.sql
                                const isAdmin = role?.role === 'admin'
                                const refCount = editingPropertyRefCount
                                const nameLocked =
                                  f.key === 'name'
                                  && !isAdmin
                                  && refCount !== null // still fetching → don't lock preemptively
                                  && refCount > 0
                                const chipCopy = f.key === 'name' && !isAdmin && refCount !== null && refCount > 0
                                  ? `· locked · ${refCount} user${refCount === 1 ? '' : 's'} assigned · contact support`
                                  : null
                                return (
                                  <div key={f.key}>
                                    <label style={lbl}>
                                      {f.label}
                                      {chipCopy && (
                                        <span style={{ color:'#94a3b8', fontSize:'10px', marginLeft:'8px', textTransform:'none', letterSpacing:'0.02em' }}>
                                          {chipCopy}
                                        </span>
                                      )}
                                    </label>
                                    <input
                                      value={(editingProperty as any)[f.key] || ''}
                                      onChange={e => setEditingProperty({ ...editingProperty, [f.key]: e.target.value })}
                                      readOnly={nameLocked}
                                      style={{ ...inp, ...(nameLocked ? { opacity: 0.55, cursor: 'not-allowed', background: '#0f1117' } : {}) }}
                                    />
                                  </div>
                                )
                              })}
                              {/* ── Visitor pass limit (CA edit, 2026-09-17) ──
                                  Same copy as the add form, word for word.
                                  A CA who reads different wording in two
                                  places will assume they are different
                                  settings.
                                  🔴 Only written when actually changed — see
                                  the stale-write guard in updateProperty().
                                  The manager owns this too, via
                                  savePassLimit(); both audit as
                                  SET_PASS_LIMIT so the two paths are one
                                  history. */}
                              <div style={{ marginTop:'8px', padding:'10px 12px', background:'#161b26', border:'1px solid #3a4055', borderRadius:'8px' }}>
                                <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 6px' }}>Visitor pass limit (optional)</p>
                                <p style={{ color:'#888', fontSize:'10px', margin:'0 0 8px', lineHeight:1.6 }}>
                                  How many passes <strong>one vehicle</strong> can be issued at this property in any 30 days.
                                  Leave blank for no limit. Most properties use 3&ndash;5.
                                  The property manager can change this too.
                                </p>
                                <input
                                  type="number"
                                  min={1}
                                  value={(editingProperty as any).visitor_pass_limit ?? ''}
                                  onChange={e => setEditingProperty({ ...editingProperty, visitor_pass_limit: e.target.value })}
                                  placeholder="e.g. 4"
                                  style={inp} />
                              </div>

                              {/* Auth-doc status + upload/replace/remove — reuses handlers already at file scope. */}
                              <div style={{ marginTop:'8px', padding:'10px 12px', background:'#161b26', border:'1px solid #3a4055', borderRadius:'8px' }}>
                                <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 8px' }}>Authorization document</p>
                                {editingProperty.authorization_pdf_path ? (
                                  <div style={{ display:'flex', gap:'8px', alignItems:'center', marginBottom:'8px' }}>
                                    <span style={{ color:'#aaa', fontSize:'11px', flex:1, minWidth:0, wordBreak:'break-all' }}>📄 {editingProperty.authorization_pdf_path}</span>
                                    <button onClick={() => viewAuthPdf(editingProperty.id)} style={{ padding:'4px 10px', background:'#1a1f2e', color:'#C9A227', fontSize:'11px', fontWeight:'bold', border:'1px solid #C9A227', borderRadius:'5px', cursor:'pointer', fontFamily:'Arial' }}>View</button>
                                    <label style={{ padding:'4px 10px', background:'#1a1f2e', color:'#C9A227', fontSize:'11px', fontWeight:'bold', border:'1px solid #C9A227', borderRadius:'5px', cursor:'pointer', fontFamily:'Arial' }}>
                                      Replace
                                      <input type="file" accept="application/pdf" style={{ display:'none' }}
                                        onChange={e => { const f = e.target.files?.[0]; if (f) uploadAuthPdf(editingProperty.id, f); e.target.value = '' }} />
                                    </label>
                                    <button onClick={() => removeAuthPdf(editingProperty.id, editingProperty.authorization_pdf_path)} style={{ padding:'4px 10px', background:'#2a1a1a', color:'#f44336', fontSize:'11px', fontWeight:'bold', border:'1px solid #b71c1c', borderRadius:'5px', cursor:'pointer', fontFamily:'Arial' }}>Remove</button>
                                  </div>
                                ) : (
                                  <label style={{ display:'inline-block', padding:'6px 12px', background:'#1a1f2e', color:'#C9A227', fontSize:'11px', fontWeight:'bold', border:'1px solid #C9A227', borderRadius:'5px', cursor:'pointer', fontFamily:'Arial', marginBottom:'8px' }}>
                                    Upload PDF
                                    <input type="file" accept="application/pdf" style={{ display:'none' }}
                                      onChange={e => { const f = e.target.files?.[0]; if (f) uploadAuthPdf(editingProperty.id, f); e.target.value = '' }} />
                                  </label>
                                )}
                                <label style={lbl}>Expiration Date</label>
                                <input type="date" value={editingProperty.authorization_expiration_date || ''} onChange={e => setEditingProperty({ ...editingProperty, authorization_expiration_date: e.target.value })} style={inp} />
                                <label style={lbl}>Notes</label>
                                <textarea value={editingProperty.authorization_notes || ''} maxLength={1000} onChange={e => setEditingProperty({ ...editingProperty, authorization_notes: e.target.value })} style={{ ...inp, minHeight:'50px', resize:'vertical' as const }} />
                                <p style={{ color:'#555', fontSize:'10px', margin:'0', fontStyle:'italic' }}>PDF changes save instantly. Expiration + notes save on Save Changes below.</p>
                              </div>
                              {/* Spaces v1 commit 4 — per-type reserved space pool
                                  (additive on EDIT). Restored here after 4b071a6
                                  dropped it from the new CRM Edit form. RPC skips
                                  existing labels; lowered count silently no-ops.
                                  Decrement path NOT supported — removal is per-space
                                  Decommission via the Spaces tab. */}
                              <div style={{ marginTop:'8px', padding:'10px 12px', background:'#161b26', border:'1px solid #3a4055', borderRadius:'8px' }}>
                                <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 4px' }}>Reserved space pool — add more</p>
                                <p style={{ color:'#555', fontSize:'10px', margin:'0 0 8px', fontStyle:'italic' }}>Adds N more spaces of each type after Save. Labels auto-assign sequentially. <strong>Lowering a number does NOT remove existing spaces</strong> — use the Spaces tab&apos;s Decommission action.</p>
                                <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(110px, 1fr))', gap:'8px' }}>
                                  {SPACE_TYPES.map(t => (
                                    <div key={t}>
                                      <label style={{ ...lbl, fontSize:'10px' }}>{TYPE_LABELS[t]}</label>
                                      <input type="number" min="0" value={spacePoolCounts[t]}
                                        onChange={e => setSpacePoolCounts({ ...spacePoolCounts, [t]: e.target.value })}
                                        placeholder="0" style={inp} />
                                    </div>
                                  ))}
                                </div>
                              </div>
                              <div style={{ display:'flex', gap:'8px', marginTop:'12px' }}>
                                <button onClick={updateProperty} disabled={spacePoolSubmitting}
                                  style={{ flex:1, padding:'10px', background: spacePoolSubmitting ? '#555' : '#C9A227', color: spacePoolSubmitting ? '#888' : '#0f1117', fontWeight:'bold', fontSize:'12px', border:'none', borderRadius:'6px', cursor: spacePoolSubmitting ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
                                  {spacePoolSubmitting ? 'Generating spaces…' : 'Save Changes'}
                                </button>
                                <button onClick={() => { setEditingProperty(null); setSpacePoolCounts({ regular: '', carport: '', garage: '', covered: '', handicap: '', employee: '' }) }} style={{ padding:'10px 14px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )
            })()}

            {/* SECTION 1 (LEGACY) — Properties flat list, behind !CA_CRM_REDESIGN */}
            {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
            {manageSection === 'properties' && !CA_CRM_REDESIGN && (
              <div>
                {propMsg && msgBox(propMsg, propMsgKind)}
                {(() => {
                  if (!isCA) return null
                  const ctx = getCompanyContext()
                  const activeCount = properties.filter(p => p.is_active).length
                  const limit = getLimit(FEATURE_FLAGS.MAX_PROPERTIES, ctx)
                  const atLimit = limit >= 0 && activeCount >= limit
                  if (!atLimit) {
                    return addBtn('+ Add Property', () => { setShowAddProperty(true); setPropMsg('') })
                  }
                  const upgrade = getUpgradePrompt(FEATURE_FLAGS.MAX_PROPERTIES, ctx.tier, ctx.tier_type)
                  return (
                    <div style={{ background:'#1a1f2e', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                      <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 6px' }}>
                        Property limit reached ({activeCount} / {limit})
                      </p>
                      <p style={{ color:'#aaa', fontSize:'12px', margin:'0 0 10px', lineHeight:'1.6' }}>
                        {upgrade ? upgrade.message : 'You are on the highest tier; contact support for a custom plan.'}
                      </p>
                      <a href="/#pricing" style={{ display:'inline-block', padding:'8px 14px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'12px', borderRadius:'8px', textDecoration:'none' }}>View pricing</a>
                      {!upgrade && (
                        <a href="mailto:support@shieldmylot.com?subject=Property%20limit%20expansion" style={{ display:'inline-block', padding:'8px 14px', marginLeft:'8px', background:'#1e2535', color:'#C9A227', fontSize:'12px', border:'1px solid #C9A227', borderRadius:'8px', textDecoration:'none' }}>Contact support</a>
                      )}
                    </div>
                  )
                })()}

                {showAddProperty && isCA && (
                  <div style={{ background:'#0d1520', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Property</p>
                    {[
                      { key:'name', label:'Property Name *', placeholder:'Sunset Apartments' },
                      { key:'address', label:'Address', placeholder:'123 Main St' },
                      { key:'city', label:'City', placeholder:'Houston' },
                      { key:'state', label:'State', placeholder:'TX' },
                      { key:'zip', label:'ZIP Code', placeholder:'77001' },
                      { key:'visitor_capacity', label:'Visitor parking spaces', placeholder:'e.g. 20' },
                      { key:'pm_name', label:'Property Manager Name', placeholder:'John Smith' },
                      { key:'pm_phone', label:'PM Phone', placeholder:'(713) 555-0123' },
                      { key:'pm_email', label:'PM Email', placeholder:'pm@example.com' },
                    ].map(f => (
                      <div key={f.key}>
                        <label style={lbl}>{f.label}</label>
                        <input value={(newProperty as any)[f.key]} onChange={e => setNewProperty({ ...newProperty, [f.key]: e.target.value })} placeholder={f.placeholder} style={inp} />
                      </div>
                    ))}
                    {/* B51a: Towing Authorization section.
                        PDF upload is deferred to the Edit form (after the property
                        exists with an id, since the storage path is {id}/{ts}.pdf).
                        Date + notes can be set at create time. */}
                    <div style={{ marginTop:'8px', padding:'10px 12px', background:'#0d1520', border:'1px solid #3a4055', borderRadius:'8px' }}>
                      <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 6px' }}>Towing Authorization (optional)</p>
                      <p style={{ color:'#555', fontSize:'10px', margin:'0 0 8px', fontStyle:'italic' }}>Upload the signed authorization PDF after saving — the upload form appears in the Edit dialog once the property exists.</p>
                      <label style={lbl}>Expiration Date</label>
                      <input type="date" value={newProperty.authorization_expiration_date} onChange={e => setNewProperty({ ...newProperty, authorization_expiration_date: e.target.value })} style={inp} />
                      <label style={lbl}>Notes</label>
                      <textarea value={newProperty.authorization_notes} maxLength={1000} onChange={e => setNewProperty({ ...newProperty, authorization_notes: e.target.value })} placeholder="Renewal terms, contact info, special conditions, etc." style={{ ...inp, minHeight:'60px', resize:'vertical' }} />
                    </div>
                    {/* Spaces v1 commit 4 — per-type reserved space pool (optional).
                        Fires generate_spaces_from_pool RPC per non-zero count after
                        the property is saved. Add-only / additive — no decrement
                        path (per Jose lock #3); remove a space via the Spaces tab
                        Decommission action. Auto-generates labels e.g. CP-1..CP-50. */}
                    <div style={{ marginTop:'8px', padding:'10px 12px', background:'#0d1520', border:'1px solid #3a4055', borderRadius:'8px' }}>
                      <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 4px' }}>Reserved space pool (optional)</p>
                      <p style={{ color:'#555', fontSize:'10px', margin:'0 0 8px', fontStyle:'italic' }}>Enter how many spaces of each type to generate. Labels auto-assign (CP-1, G-1, etc.). You can rename via the Spaces tab. <strong>Add-only</strong>: lowering a number does NOT remove existing spaces — use Decommission for that.</p>
                      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(120px, 1fr))', gap:'8px' }}>
                        {SPACE_TYPES.map(t => (
                          <div key={t}>
                            <label style={{ ...lbl, fontSize:'10px' }}>{TYPE_LABELS[t]}</label>
                            <input type="number" min="0" value={spacePoolCounts[t]}
                              onChange={e => setSpacePoolCounts({ ...spacePoolCounts, [t]: e.target.value })}
                              placeholder="0" style={inp} />
                          </div>
                        ))}
                      </div>
                    </div>
                    <div style={{ display:'flex', gap:'8px' }}>
                      <button onClick={saveProperty} disabled={spacePoolSubmitting}
                        style={{ flex:1, padding:'11px', background: spacePoolSubmitting ? '#555' : '#C9A227', color: spacePoolSubmitting ? '#888' : '#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: spacePoolSubmitting ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
                        {spacePoolSubmitting ? 'Generating spaces…' : 'Save Property'}
                      </button>
                      <button onClick={() => { setShowAddProperty(false); setPropMsg(''); setSpacePoolCounts({ regular: '', carport: '', garage: '', covered: '', handicap: '', employee: '' }) }} style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                    </div>
                  </div>
                )}

                {renderAssignDriversPanel()}


                <div style={{ display:'flex', justifyContent:'flex-end', marginBottom:'8px' }}>
                  <button onClick={() => setShowActiveProps(s => !s)} style={{ padding:'4px 10px', background: showActiveProps ? '#1a1f2e' : '#111', color: showActiveProps ? '#C9A227' : '#555', border:`1px solid ${showActiveProps ? '#C9A227' : '#333'}`, borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial' }}>{showActiveProps ? '● Active Only' : '○ Show All'}</button>
                </div>
                {(showActiveProps ? properties.filter(p => p.is_active) : properties).map((prop, i) => (
                  <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'8px', opacity: !showActiveProps && !prop.is_active ? 0.5 : 1 }}>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'4px' }}>
                      <div style={{ flex:1 }}>
                        <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:'0' }}>{prop.name}</p>
                        {prop.address && <p style={{ color:'#888', fontSize:'11px', margin:'2px 0 0' }}>{prop.address}{prop.city ? `, ${prop.city}` : ''}{prop.state ? ` ${prop.state}` : ''}{prop.zip ? ` ${prop.zip}` : ''}</p>}
                        {prop.pm_name && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>PM: {prop.pm_name}{prop.pm_phone ? ` · ${prop.pm_phone}` : ''}</p>}
                        {prop.visitor_capacity && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>{prop.visitor_capacity} visitor cap.</p>}
                        {/* B51a: authorization summary line. Click "View PDF" → server signs URL */}
                        {prop.authorization_pdf_path ? (
                          <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>
                            📄 Authorization on file · <button onClick={() => viewAuthPdf(prop.id)} style={{ background:'none', border:'none', color:'#C9A227', fontSize:'11px', textDecoration:'underline', cursor:'pointer', padding:0, fontFamily:'inherit' }}>View PDF</button>
                            {prop.authorization_expiration_date && ` · Expires ${prop.authorization_expiration_date}`}
                          </p>
                        ) : prop.authorization_expiration_date ? (
                          <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0', fontStyle:'italic' }}>📄 No PDF on file · Expires {prop.authorization_expiration_date}</p>
                        ) : (
                          <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0', fontStyle:'italic' }}>📄 No authorization document on file</p>
                        )}
                      </div>
                      <span style={{ background: prop.is_active ? '#1a3a1a' : '#2a1a1a', color: prop.is_active ? '#4caf50' : '#f44336', padding:'2px 8px', borderRadius:'10px', fontSize:'10px', fontWeight:'bold', flexShrink:0 }}>
                        {prop.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    {isCA && (
                      <div style={{ display:'flex', gap:'6px', marginTop:'10px' }}>
                        <button onClick={() => { setEditingProperty({ ...prop, visitor_capacity: prop.visitor_capacity ? String(prop.visitor_capacity) : '' }); setPropMsg(''); scrollAndFocusEditPanel('ca-edit-property-legacy') }}
                          style={{ flex:1, padding:'7px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>Edit</button>
                        <button onClick={() => togglePropertyActive(prop)}
                          style={{ flex:1, padding:'7px', background: prop.is_active ? '#3a1a1a' : '#1a3a1a', color: prop.is_active ? '#f44336' : '#4caf50', border:`1px solid ${prop.is_active ? '#b71c1c' : '#2e7d32'}`, borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                          {prop.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                      </div>
                    )}
                    {editingProperty?.id === prop.id && isCA && (
                      <div id="ca-edit-property-legacy" style={{ marginTop:'12px', padding:'12px', background:'#0d1520', borderRadius:'8px', border:'1px solid #3a4055' }}>
                        {[
                          { key:'name', label:'Name *' }, { key:'address', label:'Address' },
                          { key:'city', label:'City' }, { key:'state', label:'State' },
                          { key:'zip', label:'ZIP' }, { key:'visitor_capacity', label:'Visitor parking spaces' },
                          { key:'pm_name', label:'PM Name' }, { key:'pm_phone', label:'PM Phone' },
                          { key:'pm_email', label:'PM Email' },
                        ].map(f => (
                          <div key={f.key}>
                            <label style={lbl}>{f.label}</label>
                            <input value={(editingProperty as any)[f.key] || ''} onChange={e => setEditingProperty({ ...editingProperty, [f.key]: e.target.value })} style={inp} />
                          </div>
                        ))}
                        {/* B51a: Towing Authorization section in Edit form. PDF
                            upload + replace + remove operate immediately (each is
                            its own DB UPDATE + audit log). Expiration date + notes
                            are part of the Save Changes flow. */}
                        <div style={{ marginTop:'12px', padding:'12px', background:'#161b26', border:'1px solid #3a4055', borderRadius:'8px' }}>
                          <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 8px' }}>Towing Authorization</p>
                          <label style={lbl}>Authorization PDF (10MB max, .pdf only)</label>
                          {editingProperty.authorization_pdf_path ? (
                            <div style={{ display:'flex', alignItems:'center', gap:'8px', flexWrap:'wrap', background:'#0d1520', border:'1px solid #2a2f3d', borderRadius:'6px', padding:'8px 10px', marginBottom:'10px' }}>
                              <span style={{ color:'#aaa', fontSize:'11px', flex:1, minWidth:0, wordBreak:'break-all' }}>📄 {editingProperty.authorization_pdf_path}</span>
                              <button onClick={() => viewAuthPdf(editingProperty.id)} style={{ padding:'4px 10px', background:'#1a1f2e', color:'#C9A227', fontSize:'11px', fontWeight:'bold', border:'1px solid #C9A227', borderRadius:'5px', cursor:'pointer', fontFamily:'Arial' }}>View</button>
                              <label style={{ padding:'4px 10px', background:'#1a1f2e', color:'#C9A227', fontSize:'11px', fontWeight:'bold', border:'1px solid #C9A227', borderRadius:'5px', cursor:'pointer', fontFamily:'Arial' }}>
                                Replace
                                <input type="file" accept="application/pdf" style={{ display:'none' }}
                                  onChange={async e => {
                                    const f = e.target.files?.[0]
                                    if (!f) return
                                    await uploadAuthPdf(editingProperty.id, f, editingProperty.authorization_pdf_path)
                                    e.target.value = ''
                                  }} />
                              </label>
                              <button onClick={() => removeAuthPdf(editingProperty.id, editingProperty.authorization_pdf_path)} style={{ padding:'4px 10px', background:'#3a1a1a', color:'#f44336', fontSize:'11px', border:'1px solid #b71c1c', borderRadius:'5px', cursor:'pointer', fontFamily:'Arial' }}>Remove</button>
                            </div>
                          ) : (
                            <input type="file" accept="application/pdf"
                              onChange={async e => {
                                const f = e.target.files?.[0]
                                if (!f) return
                                await uploadAuthPdf(editingProperty.id, f, null)
                                e.target.value = ''
                              }}
                              style={{ ...inp, color:'#aaa' }} />
                          )}
                          <label style={lbl}>Expiration Date</label>
                          <input type="date" value={editingProperty.authorization_expiration_date || ''} onChange={e => setEditingProperty({ ...editingProperty, authorization_expiration_date: e.target.value })} style={inp} />
                          <label style={lbl}>Notes</label>
                          <textarea value={editingProperty.authorization_notes || ''} maxLength={1000} onChange={e => setEditingProperty({ ...editingProperty, authorization_notes: e.target.value })} placeholder="Renewal terms, contact info, special conditions, etc." style={{ ...inp, minHeight:'60px', resize:'vertical' }} />
                          <p style={{ color:'#555', fontSize:'10px', margin:'-4px 0 0', fontStyle:'italic' }}>
                            PDF changes save instantly. Expiration date + notes save when you click Save Changes below.
                          </p>
                        </div>
                        {logoField(
                          editingProperty.logo_url || '',
                          url => setEditingProperty({ ...editingProperty, logo_url: url }),
                          `companies/${(editingProperty.company || 'company').toLowerCase().replace(/\s+/g,'-')}-logo`,
                          `prop_${editingProperty.id}`
                        )}
                        {/* Spaces v1 commit 4 — per-type reserved space pool (additive on EDIT).
                            Defaults to 0 / "add N more" per Jose lock #3. RPC skips
                            existing labels; lowered count silently no-ops. Decrement
                            path explicitly NOT supported — removal is per-space Decommission. */}
                        <div style={{ marginTop:'8px', padding:'10px 12px', background:'#161b26', border:'1px solid #3a4055', borderRadius:'8px' }}>
                          <p style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0 0 4px' }}>Reserved space pool — add more</p>
                          <p style={{ color:'#555', fontSize:'10px', margin:'0 0 8px', fontStyle:'italic' }}>Adds N more spaces of each type after Save. Labels auto-assign sequentially. <strong>Lowering a number does NOT remove existing spaces</strong> — use the Spaces tab&apos;s Decommission action.</p>
                          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(110px, 1fr))', gap:'8px' }}>
                            {SPACE_TYPES.map(t => (
                              <div key={t}>
                                <label style={{ ...lbl, fontSize:'10px' }}>{TYPE_LABELS[t]}</label>
                                <input type="number" min="0" value={spacePoolCounts[t]}
                                  onChange={e => setSpacePoolCounts({ ...spacePoolCounts, [t]: e.target.value })}
                                  placeholder="0" style={inp} />
                              </div>
                            ))}
                          </div>
                        </div>
                        <div style={{ display:'flex', gap:'6px' }}>
                          <button onClick={updateProperty} disabled={spacePoolSubmitting}
                            style={{ flex:1, padding:'9px', background: spacePoolSubmitting ? '#555' : '#C9A227', color: spacePoolSubmitting ? '#888' : '#0f1117', fontWeight:'bold', fontSize:'12px', border:'none', borderRadius:'6px', cursor: spacePoolSubmitting ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
                            {spacePoolSubmitting ? 'Generating spaces…' : 'Save Changes'}
                          </button>
                          <button onClick={() => { setEditingProperty(null); setSpacePoolCounts({ regular: '', carport: '', garage: '', covered: '', handicap: '', employee: '' }) }} style={{ padding:'9px 10px', background:'#1e2535', color:'#aaa', fontSize:'11px', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                {properties.length === 0 && <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center' }}><p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No properties found</p></div>}
              </div>
            )}

            {/* SECTION 2 (CA CRM Slice 3) — People, grouped Managers /
                Leasing Agents / Drivers. Behind CA_CRM_REDESIGN. Pure
                presentation-layer reorg + one narrow name-edit (managers/
                LAs). Drivers get the existing setEditingDriver / updateDriver
                widget verbatim — no new driver mutation. */}
            {manageSection === 'users' && CA_CRM_REDESIGN && (() => {
              // Active-only carry-over — default true, matches legacy pill.
              // Applied to each group; toggle affordance sits at section top.
              const managers = companyUsers
                .filter((u: any) => u.role === 'manager')
                .filter((u: any) => crmPeopleShowActive ? u.is_active !== false : true)
              const leasingAgents = companyUsers
                .filter((u: any) => u.role === 'leasing_agent')
                .filter((u: any) => crmPeopleShowActive ? u.is_active !== false : true)
              // Drivers are stored in the drivers table; we use companyDrivers state.
              const drivers = (companyDrivers || [])
                .filter((d: any) => crmPeopleShowActive ? d.is_active !== false : true)

              function CanApproveBadge({ u }: { u: any }) {
                // CA CRM Slice 3: "Can't approve" in RED replacing "No approve" copy.
                // Existing setManagerApprovePermission handler unchanged.
                if (u.role !== 'manager') return null
                const can = !!u.can_approve_vehicles
                return (
                  <button onClick={() => setManagerApprovePermission(u, !can)}
                    title={can ? 'Approval authority GRANTED. Click to revoke.' : 'Approval authority NOT granted. Click to grant.'}
                    style={{
                      background: can ? '#1a3a1a' : '#3a1a1a',
                      color: can ? '#4caf50' : '#f44336',
                      border: `1px solid ${can ? '#2e7d32' : '#b71c1c'}`,
                      padding:'2px 8px', borderRadius:'8px', fontSize:'10px',
                      fontWeight:'bold', cursor:'pointer', fontFamily:'Arial',
                    }}>
                    {can ? '✓ Can approve' : "Can't approve"}
                  </button>
                )
              }

              function PeopleRow({ u }: { u: any }) {
                const isDriver = u.role === 'driver'
                const isMgrOrLA = u.role === 'manager' || u.role === 'leasing_agent'
                const active = u.is_active !== false
                const isEditingName = isMgrOrLA && editingUserEmail === u.email
                return (
                  <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'12px 14px', marginBottom:'8px' }}>
                    <div style={{ display:'flex', justifyContent:'space-between', gap:'10px', flexWrap:'wrap', alignItems:'flex-start' }}>
                      <div style={{ flex:1, minWidth:0 }}>
                        {isEditingName ? (
                          <div style={{ marginBottom:'8px' }}>
                            <div style={{ display:'flex', gap:'6px', alignItems:'center', marginBottom:'6px' }}>
                              <input value={editingUserName} onChange={e => setEditingUserName(e.target.value)}
                                style={{ flex:1, background:'#1e2535', border:'1px solid #3a4055', borderRadius:'5px', padding:'5px 8px', color:'white', fontSize:'12.5px', fontFamily:'Arial' }} />
                            </div>
                            <label style={{ color:'#aaa', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', display:'block', marginBottom:'4px' }}>Assigned Properties</label>
                            <div style={{ background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'6px 8px', marginBottom:'6px' }}>
                              <label style={{ display:'flex', alignItems:'center', gap:'6px', padding:'2px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'2px' }}>
                                <input type="checkbox"
                                  checked={editingUserProperty.length === properties.length && properties.length > 0}
                                  onChange={e => setEditingUserProperty(e.target.checked ? properties.map(p => p.name) : [])}
                                  style={{ accentColor:'#C9A227', cursor:'pointer' }}
                                />
                                <span style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold' }}>Select All</span>
                              </label>
                              {properties.map((p, i) => (
                                <label key={i} style={{ display:'flex', alignItems:'center', gap:'6px', padding:'2px 0', cursor:'pointer' }}>
                                  <input type="checkbox"
                                    checked={editingUserProperty.includes(p.name)}
                                    onChange={e => {
                                      if (e.target.checked) setEditingUserProperty([...editingUserProperty, p.name])
                                      else setEditingUserProperty(editingUserProperty.filter(n => n !== p.name))
                                    }}
                                    style={{ accentColor:'#C9A227', cursor:'pointer' }}
                                  />
                                  <span style={{ color:'#aaa', fontSize:'11px' }}>{p.name}</span>
                                </label>
                              ))}
                            </div>
                            <div style={{ display:'flex', gap:'6px' }}>
                              <button onClick={async () => {
                                // Fix 1 (2026-07-15) — element-wise trim property array.
                                // DB trigger on drivers is the guard; client trim keeps
                                // user_roles.property + audit logs clean on the same write.
                                const trimmedProps = editingUserProperty.map(p => (p || '').trim()).filter(p => p.length > 0)
                                await saveUserName(u.email, { name: editingUserName.trim(), property: trimmedProps })
                                setEditingUserEmail(null); setEditingUserName(''); setEditingUserProperty([])
                              }}
                                style={{ padding:'5px 10px', background:'#C9A227', color:'#0f1117', border:'none', borderRadius:'5px', fontSize:'11px', fontWeight:'bold', cursor:'pointer' }}>Save</button>
                              <button onClick={() => { setEditingUserEmail(null); setEditingUserName(''); setEditingUserProperty([]) }}
                                style={{ padding:'5px 10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'5px', fontSize:'11px', cursor:'pointer' }}>Cancel</button>
                            </div>
                          </div>
                        ) : (
                          <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:'0' }}>{u.name || '(unnamed)'}</p>
                        )}
                        <p style={{ color:'#888', fontSize:'11.5px', margin:'2px 0 0', fontFamily:'Courier New' }}>{u.email}</p>
                        {isDriver && u.phone && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>{u.phone}</p>}
                        {isDriver && u.operator_license && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>License #: {u.operator_license}</p>}
                        {Array.isArray(u.property) && u.property.length > 0 && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>{u.property.join(', ')}</p>}
                      </div>
                      <div style={{ display:'flex', gap:'6px', alignItems:'center', flexWrap:'wrap' }}>
                        <span style={{ background: active ? '#1a3a1a' : '#3a1a1a', color: active ? '#4caf50' : '#f44336',
                          padding:'2px 7px', borderRadius:'8px', fontSize:'10px', fontWeight:'bold' }}>
                          {active ? 'Active' : 'Inactive'}
                        </span>
                        <CanApproveBadge u={u} />
                      </div>
                    </div>
                    <div style={{ display:'flex', gap:'6px', marginTop:'8px', flexWrap:'wrap' }}>
                      {/* Edit — routes to appropriate handler by role.
                          Drivers: existing setEditingDriver / updateDriver widget.
                          Managers/LAs: narrow name-only inline edit (this file). */}
                      {isDriver ? (
                        <button onClick={() => {
                          // 2026-07-14: defensive array-coerce on assigned_properties
                          // so the checkbox list on Edit Block A renders correctly
                          // even if a row landed with a non-array shape.
                          setEditingDriver({ ...u, assigned_properties: Array.isArray(u.assigned_properties) ? u.assigned_properties : [] })
                          scrollAndFocusEditPanel('ca-edit-driver')
                        }}
                          style={{ padding:'4px 10px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'5px', fontSize:'11px', fontWeight:'bold', cursor:'pointer' }}>Edit</button>
                      ) : (
                        <button onClick={() => {
                          setEditingUserEmail(u.email)
                          setEditingUserName(u.name || '')
                          setEditingUserProperty(Array.isArray(u.property) ? u.property : [])
                        }}
                          style={{ padding:'4px 10px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'5px', fontSize:'11px', fontWeight:'bold', cursor:'pointer' }}>Edit</button>
                      )}
                      {!isDriver && (
                        <button onClick={() => { setResetPwTarget(resetPwTarget === u.email ? null : u.email); setResetPwForm({ newPw:'', confirmPw:'' }); setResetPwMsg('') }}
                          style={{ padding:'4px 10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'5px', cursor:'pointer', fontSize:'11px' }}>
                          {resetPwTarget === u.email ? 'Cancel reset' : 'Reset Password'}
                        </button>
                      )}
                      {isMgrOrLA && (
                        active
                          ? <button onClick={() => toggleUserActive(u.email, false)} disabled={togglingUser === u.email}
                              style={{ padding:'4px 10px', background:'#3a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'5px', cursor:'pointer', fontSize:'11px' }}>Deactivate</button>
                          : <button onClick={() => toggleUserActive(u.email, true)} disabled={togglingUser === u.email}
                              style={{ padding:'4px 10px', background:'#1a3a1a', color:'#4caf50', border:'1px solid #2e7d32', borderRadius:'5px', cursor:'pointer', fontSize:'11px' }}>Activate</button>
                      )}
                      {/* 2026-08-08 §1 — Deactivate/Activate for drivers.
                          Handler mirrors toggleUserActive's swift-handler
                          shape (auth ban is load-bearing; column writes
                          best-effort; explicit severity in result banner).
                          `active` follows u.is_active which is base.is_active,
                          i.e. user_roles.is_active when the roleRow lookup
                          succeeds — the state get_my_effective_active
                          reads at portal mount. u.__drivers_id is the
                          drivers-table primary key needed by step 3's
                          drivers.update(...).eq('id', ...) target. */}
                      {isDriver && (
                        active
                          ? <button onClick={() => toggleDriverActive({ id: u.__drivers_id, email: u.email, is_active: true })} disabled={togglingUser === u.email}
                              style={{ padding:'4px 10px', background:'#3a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'5px', cursor:'pointer', fontSize:'11px' }}>Deactivate</button>
                          : <button onClick={() => toggleDriverActive({ id: u.__drivers_id, email: u.email, is_active: false })} disabled={togglingUser === u.email}
                              style={{ padding:'4px 10px', background:'#1a3a1a', color:'#4caf50', border:'1px solid #2e7d32', borderRadius:'5px', cursor:'pointer', fontSize:'11px' }}>Activate</button>
                      )}
                      {/* B234 L3 — grant/revoke driver regenerate-tow-ticket
                          permission. RPC live since 20260627; button pattern
                          + colors mirror the legacy Drivers-section variant
                          at :6407 so the two surfaces look identical.
                          Rendered only for active drivers (mirrors legacy;
                          RPC also rejects with not_a_driver server-side). */}
                      {isDriver && active && (
                        <button
                          onClick={() => setDriverRegenPermission(u, !u.can_regenerate_tow_ticket)}
                          title={u.can_regenerate_tow_ticket
                            ? 'Revoke regenerate-tow-ticket permission'
                            : 'Grant regenerate-tow-ticket permission'}
                          style={{
                            padding:'4px 10px',
                            background: u.can_regenerate_tow_ticket ? '#f59e0b' : '#1a1400',
                            color:      u.can_regenerate_tow_ticket ? '#0f1117' : '#f59e0b',
                            border:'1px solid #f59e0b',
                            borderRadius:'5px',
                            cursor:'pointer',
                            fontSize:'11px',
                            fontWeight: u.can_regenerate_tow_ticket ? 'bold' : 'normal',
                          }}>
                          {u.can_regenerate_tow_ticket ? '⟲ Revoke regen' : '⟲ Grant regen'}
                        </button>
                      )}
                    </div>
                  </div>
                )
              }

              function DriverRow({ d }: { d: any }) {
                // Composite view: driver from the drivers table + can_approve
                // + is_active + can_regenerate_tow_ticket from user_roles
                // (companyUsers) if a matching row exists. Fallback dict
                // reads can_regenerate_tow_ticket from the drivers row
                // itself (populated by fetchCompanyDrivers' user_roles
                // fold) so the row still renders correct state if the
                // roleRow is somehow missing (edge case; every driver
                // should have a user_roles row in practice).
                const roleRow = (companyUsers as any[]).find(u => String(u.email).toLowerCase() === String(d.email).toLowerCase())
                const base = roleRow || { email: d.email, role: 'driver', name: d.name,
                  can_approve_vehicles: undefined, is_active: d.is_active,
                  phone: d.phone, operator_license: d.operator_license,
                  can_regenerate_tow_ticket: d.can_regenerate_tow_ticket === true }
                // 2026-08-08 §1 — carry drivers-table id onto the composite
                // so PeopleRow's Deactivate button can pass the drivers
                // row shape to toggleDriverActive. base.id (when roleRow
                // wins) is user_roles.id — NOT the same, and would miss
                // the drivers.update(...).eq('id', ...) target. Distinct
                // key __drivers_id preserves that separation. Divergence
                // between user_roles.is_active (base.is_active for
                // roleRow) and drivers.is_active is captured too — the
                // active label in PeopleRow follows base.is_active, and
                // toggleDriverActive writes both tables to !wasActive on
                // click so any historical drift heals to a consistent
                // state on the next toggle.
                const u = { ...base, __drivers_id: d.id }
                return <PeopleRow u={u} />
              }

              return (
                <div>
                  {(userMsg || driverMsg) && msgBox(userMsg || driverMsg)}
                  {/* 2026-08-08 REORDER — driverActionResult banner.
                      Three-state severity ('ok' | 'partial' | 'error')
                      via ACTION_PALETTE. Amber ('partial') is the
                      ROUTINE case until swift-handler is fixed —
                      plain copy, no ⚠. */}
                  {driverActionResult && (() => {
                    const p = ACTION_PALETTE[driverActionResult.severity]
                    return (
                      <div style={{
                        background: p.bg, border: `1px solid ${p.border}`,
                        borderRadius: '8px', padding: '10px 14px',
                        marginTop: '8px', marginBottom: '8px',
                      }}>
                        <p style={{ color: p.color, fontSize: '13px', margin: 0, fontWeight: 'bold' }}>
                          {p.prefix}{driverActionResult.text}
                        </p>
                      </div>
                    )
                  })()}
                  {/* 2026-08-08 REORDER — userActionResult banner.
                      Same ACTION_PALETTE. Fires for toggleUserActive
                      (mgr/LA) and CA createUser resident-rollback. */}
                  {userActionResult && (() => {
                    const p = ACTION_PALETTE[userActionResult.severity]
                    return (
                      <div style={{
                        background: p.bg, border: `1px solid ${p.border}`,
                        borderRadius: '8px', padding: '10px 14px',
                        marginTop: '8px', marginBottom: '8px',
                      }}>
                        <p style={{ color: p.color, fontSize: '13px', margin: 0, fontWeight: 'bold' }}>
                          {p.prefix}{userActionResult.text}
                        </p>
                      </div>
                    )
                  })()}
                  {isCA && addBtn('+ Add User', () => { setShowAddUser(true); setUserMsg(''); setDriverMsg(''); setDriverActionResult(null); setUserActionResult(null) })}
                  {/* Round 2 Item A — consolidated Add User form.
                      Role-aware: Manager shows approve-permit field;
                      Driver shows phone + operator_license (used on tow
                      tickets — MUST be captured up front to avoid
                      creating a driver whose ticket prints blank).
                      Submit branches on role:
                        Driver → createDriver({name/email from newUser,
                                 phone/license from newDriver, assigned
                                 from newUser.properties}). Uses the override
                                 arg so the fresh payload never depends on
                                 unmirrored state.
                        Manager/LA/Resident → createUser() as before. */}
                  {showAddUser && isCA && (
                    <div style={{ background:'#0d1520', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', margin:'8px 0 12px' }}>
                      <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New User</p>
                      <label style={lbl}>Full Name{newUser.role === 'driver' ? ' *' : ''}</label>
                      <input value={newUser.name} onChange={e => setNewUser({ ...newUser, name: e.target.value })} placeholder="Jane Doe" style={inp} />
                      <label style={lbl}>Email *</label>
                      <input type="email" value={newUser.email} onChange={e => setNewUser({ ...newUser, email: e.target.value })} placeholder="user@example.com" style={inp} />
                      <label style={lbl}>Confirm email *</label>
                      <input type="email" value={newUserConfirmEmail} onChange={e => setNewUserConfirmEmail(e.target.value)} placeholder="Retype the email exactly" style={inp} autoComplete="off" />
                      {newUser.email.trim().length > 0 && newUserConfirmEmail.trim().length > 0
                        && newUser.email.trim().toLowerCase() !== newUserConfirmEmail.trim().toLowerCase() && (
                        <p style={{ color:'#f44336', fontSize:'11px', margin:'-6px 0 8px' }}>Emails do not match.</p>
                      )}
                      <label style={lbl}>Role *</label>
                      <select value={newUser.role} onChange={e => setNewUser({ ...newUser, role: e.target.value })} style={inp}>
                        <option value="manager">Manager</option>
                        {(role?.role === 'admin' || hasFeature(FEATURE_FLAGS.LEASING_AGENT_ROLE, getCompanyContext()) === true) && (
                          <option value="leasing_agent">Leasing Agent</option>
                        )}
                        {/* 2026-09-04 (Mateo Sep 4 §4) — driver-hidden /
                            resident-shown branches on tier_type, not on the
                            specific pm_only value. Prior form inverted the
                            options for pm_starter (offered Driver, hid
                            Resident) — the tier's core feature unreachable. */}
                        {(role?.role === 'admin' || getCompanyContext().tier_type !== 'property_management') && (<option value="driver">Driver</option>)}
                        {(role?.role === 'admin' || getCompanyContext().tier_type === 'property_management') && (<option value="resident">Resident</option>)}
                      </select>
                      {newUser.role === 'manager' && (
                        <>
                          <label style={lbl}>Can approve permits? *</label>
                          <select value={newManagerCanApprove === null ? '' : newManagerCanApprove ? 'yes' : 'no'}
                            onChange={e => { const v = e.target.value; setNewManagerCanApprove(v === 'yes' ? true : v === 'no' ? false : null) }}
                            style={inp}>
                            <option value="">— Select —</option>
                            <option value="yes">Yes — can approve permits (tied to vehicles)</option>
                            <option value="no">No — cannot approve permits</option>
                          </select>
                          {/* 2026-09-04 (Mateo Sep 4 §2) — tier-specific
                              billing note. PM Starter and PM-Only bill
                              permits differently and generic wording would
                              mislead Starter (first 500 are included).
                              Enforcement track has no permit meter. */}
                          {getCompanyContext().tier === 'pm_starter' && (
                            <p style={{ color:'#888', fontSize:'11px', margin:'4px 0 0', lineHeight:'1.4' }}>
                              Note: PM Starter includes the first 500 approved permits/month; permits beyond 500 bill at $1.25 each.
                            </p>
                          )}
                          {getCompanyContext().tier === 'pm_only' && (
                            <p style={{ color:'#888', fontSize:'11px', margin:'4px 0 0', lineHeight:'1.4' }}>
                              Note: on PM-Only, each approved permit is metered on your monthly bill.
                            </p>
                          )}
                        </>
                      )}
                      {newUser.role === 'driver' && (
                        <>
                          <label style={lbl}>Phone</label>
                          <input value={newDriver.phone} onChange={e => setNewDriver({ ...newDriver, phone: e.target.value })} placeholder="(713) 555-0100" style={inp} />
                          <label style={lbl}>Operator License</label>
                          <input value={newDriver.operator_license || ''} onChange={e => setNewDriver({ ...newDriver, operator_license: e.target.value })} placeholder="TX-DR-12345" style={inp} />
                        </>
                      )}
                      {newUser.role === 'resident' ? (
                        <>
                          <label style={lbl}>Property</label>
                          <select
                            value={newUser.properties[0] ?? ''}
                            onChange={e => setNewUser({ ...newUser, properties: e.target.value ? [e.target.value] : [] })}
                            style={inp}
                          >
                            <option value="">No specific property</option>
                            {properties.map((p, i) => <option key={i} value={p.name}>{p.name}</option>)}
                          </select>
                        </>
                      ) : (
                        <>
                          <label style={lbl}>Assigned Properties</label>
                          <div style={{ marginTop:'6px', marginBottom:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px' }}>
                            <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'4px' }}>
                              <input type="checkbox"
                                checked={newUser.properties.length === properties.length && properties.length > 0}
                                onChange={e => setNewUser({ ...newUser, properties: e.target.checked ? properties.map(p => p.name) : [] })}
                                style={{ accentColor:'#C9A227', cursor:'pointer' }}
                              />
                              <span style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold' }}>Select All</span>
                            </label>
                            {properties.map((p, i) => (
                              <label key={i} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer' }}>
                                <input type="checkbox"
                                  checked={newUser.properties.includes(p.name)}
                                  onChange={e => {
                                    if (e.target.checked) setNewUser({ ...newUser, properties: [...newUser.properties, p.name] })
                                    else setNewUser({ ...newUser, properties: newUser.properties.filter(n => n !== p.name) })
                                  }}
                                  style={{ accentColor:'#C9A227', cursor:'pointer' }}
                                />
                                <span style={{ color:'#aaa', fontSize:'12px' }}>{p.name}</span>
                              </label>
                            ))}
                          </div>
                        </>
                      )}
                      <div style={{ display:'flex', gap:'8px', marginTop:'8px' }}>
                        <button
                          onClick={async () => {
                            if (newUser.role === 'driver') {
                              const ok = await createDriver({
                                name: newUser.name,
                                email: newUser.email,
                                phone: newDriver.phone,
                                operator_license: newDriver.operator_license,
                                // Fix 1 (2026-07-15) — element-wise trim.
                                // DB trigger is the guard; client trim keeps
                                // logs/audit clean on the same write.
                                assigned_properties: newUser.properties.map(p => (p || '').trim()).filter(p => p.length > 0),
                              })
                              if (ok) {
                                setNewUser({ name: '', email: '', role: 'manager', properties: [] }); setNewUserConfirmEmail('')
                                setShowAddUser(false)
                              }
                            } else {
                              await createUser()
                            }
                          }}
                          disabled={createUserSubmitting}
                          style={{ flex:1, padding:'11px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: createUserSubmitting ? 'not-allowed' : 'pointer', opacity: createUserSubmitting ? 0.6 : 1, fontFamily:'Arial' }}>
                          {createUserSubmitting ? 'Creating…' : 'Create User'}
                        </button>
                        <button onClick={() => { setShowAddUser(false); setUserMsg(''); setDriverMsg('') }} style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                      </div>
                    </div>
                  )}
                  {/* Edit Driver form (carried inline; opens under the Drivers group when Edit clicked). */}
                  {editingDriver && isCA && (
                    <div id="ca-edit-driver" style={{ background:'#0d1520', border:'2px solid #C9A227', borderRadius:'10px', padding:'16px', margin:'8px 0 12px' }}>
                      <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Edit Driver — {editingDriver.name}</p>
                      <label style={lbl}>Full Name</label>
                      <input value={editingDriver.name || ''} onChange={e => setEditingDriver({ ...editingDriver, name: e.target.value })} style={inp} />
                      <label style={lbl}>Phone</label>
                      <input value={editingDriver.phone || ''} onChange={e => setEditingDriver({ ...editingDriver, phone: e.target.value })} style={inp} />
                      <label style={lbl}>Operator License</label>
                      <input value={editingDriver.operator_license || ''} onChange={e => setEditingDriver({ ...editingDriver, operator_license: e.target.value })} style={inp} />
                      <label style={lbl}>Assigned Properties</label>
                      <div style={{ marginTop:'6px', marginBottom:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px' }}>
                        <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'4px' }}>
                          <input type="checkbox"
                            checked={(editingDriver.assigned_properties || []).length === properties.length && properties.length > 0}
                            onChange={e => setEditingDriver({ ...editingDriver, assigned_properties: e.target.checked ? properties.map(p => p.name) : [] })}
                            style={{ accentColor:'#C9A227', cursor:'pointer' }}
                          />
                          <span style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold' }}>Select All</span>
                        </label>
                        {properties.map((p, i) => (
                          <label key={i} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer' }}>
                            <input type="checkbox"
                              checked={(editingDriver.assigned_properties || []).includes(p.name)}
                              onChange={e => {
                                const cur: string[] = editingDriver.assigned_properties || []
                                if (e.target.checked) setEditingDriver({ ...editingDriver, assigned_properties: [...cur, p.name] })
                                else setEditingDriver({ ...editingDriver, assigned_properties: cur.filter((n: string) => n !== p.name) })
                              }}
                              style={{ accentColor:'#C9A227', cursor:'pointer' }}
                            />
                            <span style={{ color:'#aaa', fontSize:'12px' }}>{p.name}</span>
                          </label>
                        ))}
                      </div>
                      <div style={{ display:'flex', gap:'8px', marginTop:'8px' }}>
                        <button onClick={updateDriver} style={{ flex:1, padding:'11px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Save Changes</button>
                        <button onClick={() => setEditingDriver(null)} style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                      </div>
                    </div>
                  )}
                  {/* Active-only carry-over — one toggle covers all 3 groups. */}
                  <button onClick={() => setCrmPeopleShowActive(s => !s)}
                    style={{ marginTop:'4px', padding:'4px 12px',
                      background: crmPeopleShowActive ? '#1a1f2e' : '#111',
                      color: crmPeopleShowActive ? '#C9A227' : '#555',
                      border:`1px solid ${crmPeopleShowActive ? '#C9A227' : '#333'}`,
                      borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial' }}>
                    {crmPeopleShowActive ? '● Active only' : '○ Show all'}
                  </button>

                  {/* Round 2 punch-list D — collapsible group headers.
                      Reuses legacy collapsedCAGroups Set + toggleCAGroup
                      handler; keys 'manager' / 'leasing_agent' / 'driver'
                      match the legacy path so state carries across a flag
                      toggle. Default expanded (empty Set). */}
                  {(() => {
                    const collapsedM = collapsedCAGroups.has('manager')
                    return (
                      <div style={{ marginTop:'16px' }}>
                        <div onClick={() => toggleCAGroup('manager')}
                          style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px', cursor:'pointer', padding:'6px 4px', marginBottom:'8px' }}>
                          <div style={{ display:'flex', alignItems:'center', gap:'8px' }}>
                            <span style={{ color:'#888', fontSize:'11px' }}>{collapsedM ? '▶' : '▼'}</span>
                            <span style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', fontWeight:'bold' }}>
                              Managers <span style={{ color:'#555' }}>({managers.length})</span>
                            </span>
                          </div>
                        </div>
                        {!collapsedM && (managers.length === 0
                          ? <p style={{ color:'#555', fontSize:'12px' }}>No managers.</p>
                          : managers.map((u: any, i: number) => <PeopleRow key={`m${i}`} u={u} />)
                        )}
                      </div>
                    )
                  })()}

                  {(() => {
                    const collapsedL = collapsedCAGroups.has('leasing_agent')
                    return (
                      <div style={{ marginTop:'16px' }}>
                        <div onClick={() => toggleCAGroup('leasing_agent')}
                          style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px', cursor:'pointer', padding:'6px 4px', marginBottom:'8px' }}>
                          <div style={{ display:'flex', alignItems:'center', gap:'8px' }}>
                            <span style={{ color:'#888', fontSize:'11px' }}>{collapsedL ? '▶' : '▼'}</span>
                            <span style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', fontWeight:'bold' }}>
                              Leasing agents <span style={{ color:'#555' }}>({leasingAgents.length})</span>
                            </span>
                          </div>
                        </div>
                        {!collapsedL && (leasingAgents.length === 0
                          ? <p style={{ color:'#555', fontSize:'12px' }}>No leasing agents.</p>
                          : leasingAgents.map((u: any, i: number) => <PeopleRow key={`la${i}`} u={u} />)
                        )}
                      </div>
                    )
                  })()}

                  {/* Group: Drivers — Slice 5 hasFeature(DRIVER_PORTAL) track-gate
                      preserved (PM-Only hides). */}
                  {hasFeature(FEATURE_FLAGS.DRIVER_PORTAL, getCompanyContext()) === true && (() => {
                    const collapsedD = collapsedCAGroups.has('driver')
                    return (
                      <div style={{ marginTop:'16px' }}>
                        <div onClick={() => toggleCAGroup('driver')}
                          style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:'8px', cursor:'pointer', padding:'6px 4px', marginBottom:'8px' }}>
                          <div style={{ display:'flex', alignItems:'center', gap:'8px' }}>
                            <span style={{ color:'#888', fontSize:'11px' }}>{collapsedD ? '▶' : '▼'}</span>
                            <span style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', fontWeight:'bold' }}>
                              Drivers <span style={{ color:'#555' }}>({drivers.length})</span>
                            </span>
                          </div>
                        </div>
                        {!collapsedD && (drivers.length === 0
                          ? <p style={{ color:'#555', fontSize:'12px' }}>No drivers.</p>
                          : drivers.map((d: any, i: number) => <DriverRow key={`d${i}`} d={d} />)
                        )}
                      </div>
                    )
                  })()}
                </div>
              )
            })()}

            {/* SECTION 2 (LEGACY) — Users, behind !CA_CRM_REDESIGN */}
            {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
            {manageSection === 'users' && !CA_CRM_REDESIGN && (
              <div>
                {userMsg && msgBox(userMsg)}
                {/* 2026-08-08 §6 — userActionResult banner (legacy tab
                    mirror). Same state as the redesigned People tab;
                    either surface may be mounted depending on
                    CA_CRM_REDESIGN, and both need to render the
                    explicit-severity outcome when toggleUserActive
                    or createUser rollback fires. */}
                {userActionResult && (() => {
                  const p = ACTION_PALETTE[userActionResult.severity]
                  return (
                    <div style={{
                      background: p.bg, border: `1px solid ${p.border}`,
                      borderRadius: '8px', padding: '10px 14px',
                      marginTop: '8px', marginBottom: '8px',
                    }}>
                      <p style={{ color: p.color, fontSize: '13px', margin: 0, fontWeight: 'bold' }}>
                        {p.prefix}{userActionResult.text}
                      </p>
                    </div>
                  )
                })()}
                {isCA && addBtn('+ Add User', () => { setShowAddUser(true); setUserMsg(''); setUserActionResult(null) })}

                {showAddUser && isCA && (
                  <div style={{ background:'#0d1520', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New User</p>
                    {/* D2: Full Name capture. Optional; on blank the residents/
                        drivers entity rows fall back to email (preserves the
                        pre-D2 behavior) and user_roles.name lands NULL. */}
                    <label style={lbl}>Full Name</label>
                    <input value={newUser.name} onChange={e => setNewUser({ ...newUser, name: e.target.value })} placeholder="Jane Doe" style={inp} />
                    <label style={lbl}>Email *</label>
                    <input type="email" value={newUser.email} onChange={e => setNewUser({ ...newUser, email: e.target.value })} placeholder="user@example.com" style={inp} />
                    {/* D1 Commit 2: password input removed. Non-resident roles
                        receive an invite email and set their own password via
                        /reset-password-required (the route handles that arc
                        server-side). Residents auto-generate a temp password
                        which the CA hands off manually — same flow as before. */}
                    <label style={lbl}>Role *</label>
                    <select value={newUser.role} onChange={e => setNewUser({ ...newUser, role: e.target.value })} style={inp}>
                      <option value="manager">Manager</option>
                      {/* Phase 2a: leasing_agent role is tier-gated (Growth+ / Professional+).
                          Admin always sees it. */}
                      {(role?.role === 'admin'
                        || hasFeature(FEATURE_FLAGS.LEASING_AGENT_ROLE, getCompanyContext()) === true) && (
                        <option value="leasing_agent">Leasing Agent</option>
                      )}
                      {/* 2026-07-02 (per-screen polish #2) — role-add
                          gating by track. PM (pm_only) doesn't hire
                          drivers (drivers are enforcement's operator
                          role); ENF + LEG don't manage residents (that's
                          PM's surface). Admin always sees everything.
                          Render-side only — server RPCs (insert_user_role)
                          still accept any role for a CA today; server-
                          side gate deferred with the rest of the
                          post-launch track-guard pass. */}
                      {/* 2026-09-04 (Mateo Sep 4 §4) — second role-dropdown
                          block; same tier_type fix as the first block above.
                          Prior form inverted the options for pm_starter. */}
                      {(role?.role === 'admin' || getCompanyContext().tier_type !== 'property_management') && (
                        <option value="driver">Driver</option>
                      )}
                      {(role?.role === 'admin' || getCompanyContext().tier_type === 'property_management') && (
                        <option value="resident">Resident</option>
                      )}
                    </select>
                    {newUser.role === 'resident' && (
                      <p style={{ color:'#fbbf24', fontSize:'11px', margin:'-6px 0 12px' }}>
                        A temp password will be auto-generated and shown once after submit.
                      </p>
                    )}
                    {/* Permit-Door Piece 1 §4 — manager approval authority
                        REQUIRED choice. Universal (every CA sees this).
                        Default: null (unchosen). Submit handler validates
                        a deliberate yes/no was picked before creating
                        the manager. YES-confirm copy is tier-conditional
                        (PM-Only mentions billing). */}
                    {newUser.role === 'manager' && (
                      <>
                        <label style={lbl}>Can approve permits? *</label>
                        <select
                          value={newManagerCanApprove === null ? '' : newManagerCanApprove ? 'yes' : 'no'}
                          onChange={e => {
                            const v = e.target.value
                            setNewManagerCanApprove(v === 'yes' ? true : v === 'no' ? false : null)
                          }}
                          style={inp}>
                          <option value="">— Select —</option>
                          <option value="yes">Yes — can approve permits (tied to vehicles)</option>
                          <option value="no">No — cannot approve permits</option>
                        </select>
                        <p style={{ color:'#555', fontSize:'11px', margin:'-6px 0 12px' }}>
                          {/* 2026-09-04 (Mateo Sep 4 §2) — tier-specific
                              billing copy. PM Starter and PM-Only bill
                              permits differently; generic wording would
                              mislead Starter subscribers on their first
                              500 included permits. */}
                          {getCompanyContext().tier === 'pm_starter'
                            ? 'PM Starter billing: first 500 approved permits/month are included in your $149 base; permits beyond 500 bill at $1.25 each. You can change this later in the user list.'
                            : getCompanyContext().tier === 'pm_only'
                            ? 'PM-Only billing: each approved permit is metered on your monthly bill. You can change this later in the user list.'
                            : 'Required choice. You can change this later in the user list.'}
                        </p>
                      </>
                    )}
                    {newUser.role === 'resident' ? (
                      <>
                        <label style={lbl}>Property</label>
                        <select
                          value={newUser.properties[0] ?? ''}
                          onChange={e => setNewUser({ ...newUser, properties: e.target.value ? [e.target.value] : [] })}
                          style={inp}
                        >
                          <option value="">No specific property</option>
                          {properties.map((p, i) => <option key={i} value={p.name}>{p.name}</option>)}
                        </select>
                      </>
                    ) : (
                      <>
                        <label style={lbl}>Assigned Properties</label>
                        <div style={{ marginTop:'6px', marginBottom:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px' }}>
                          <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'4px' }}>
                            <input type="checkbox"
                              checked={newUser.properties.length === properties.length && properties.length > 0}
                              onChange={e => setNewUser({ ...newUser, properties: e.target.checked ? properties.map(p => p.name) : [] })}
                              style={{ accentColor:'#C9A227', cursor:'pointer' }}
                            />
                            <span style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold' }}>Select All</span>
                          </label>
                          {properties.map((p, i) => (
                            <label key={i} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer' }}>
                              <input type="checkbox"
                                checked={newUser.properties.includes(p.name)}
                                onChange={e => {
                                  if (e.target.checked) setNewUser({ ...newUser, properties: [...newUser.properties, p.name] })
                                  else setNewUser({ ...newUser, properties: newUser.properties.filter(n => n !== p.name) })
                                }}
                                style={{ accentColor:'#C9A227', cursor:'pointer' }}
                              />
                              <span style={{ color:'#aaa', fontSize:'12px' }}>{p.name}</span>
                            </label>
                          ))}
                        </div>
                      </>
                    )}
                    <div style={{ display:'flex', gap:'8px' }}>
                      {(() => {
                        // 🟢 A1-cluster Item 4 — submit-gate includes email match.
                        const emailsMatch = newUser.email.trim().length > 0
                          && newUser.email.trim().toLowerCase() === newUserConfirmEmail.trim().toLowerCase()
                        const disabled = createUserSubmitting || !emailsMatch
                        return (
                          <button onClick={createUser} disabled={disabled}
                            title={!emailsMatch ? 'Retype the confirmation email to match' : undefined}
                            style={{ flex:1, padding:'11px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.6 : 1, fontFamily:'Arial' }}>
                            {createUserSubmitting ? 'Creating…' : 'Create User'}
                          </button>
                        )
                      })()}
                      <button onClick={() => { setShowAddUser(false); setUserMsg('') }} style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                    </div>
                  </div>
                )}

                <div style={{ display:'flex', justifyContent:'flex-end', marginBottom:'8px' }}>
                  <button onClick={() => setShowActiveCompanyUsers(s => !s)} style={{ padding:'4px 10px', background: showActiveCompanyUsers ? '#1a1f2e' : '#111', color: showActiveCompanyUsers ? '#C9A227' : '#555', border:`1px solid ${showActiveCompanyUsers ? '#C9A227' : '#333'}`, borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial' }}>{showActiveCompanyUsers ? '● Active Only' : '○ Show All'}</button>
                </div>
                {([
                  ['manager', 'Property Managers'],
                  ['leasing_agent', 'Leasing Agents'],
                  ['driver', 'Drivers'],
                  ['resident', 'Residents'],
                ] as [string, string][]).map(([role, label]) => {
                  const baseList = showActiveCompanyUsers ? companyUsers.filter(u => u.is_active !== false) : companyUsers
                  const groupUsers = baseList.filter(u => u.role === role)
                  if (groupUsers.length === 0) return null
                  const collapsed = collapsedCAGroups.has(role)
                  return (
                    <div key={role} style={{ marginBottom:'8px' }}>
                      <div onClick={() => toggleCAGroup(role)} style={{ background:'#1a1f2e', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'10px 14px', marginBottom:'6px', cursor:'pointer', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                        <div style={{ display:'flex', alignItems:'center', gap:'10px' }}>
                          <span style={{ color:'#aaa', fontSize:'12px' }}>{collapsed ? '▶' : '▼'}</span>
                          <span style={{ color:'#C9A227', fontWeight:'bold', fontSize:'12px' }}>{label}</span>
                        </div>
                        <span style={{ background:'#C9A227', color:'#0f1117', borderRadius:'10px', fontSize:'10px', padding:'2px 8px', fontWeight:'bold' }}>{groupUsers.length}</span>
                      </div>
                      {!collapsed && groupUsers.map((u, i) => (
                        <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'12px 14px', marginBottom:'6px', opacity: !showActiveCompanyUsers && u.is_active === false ? 0.5 : 1 }}>
                          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'6px' }}>
                            <div>
                              {/* D2: prefer name when present, else email. Email
                                  always renders underneath when name is shown so
                                  CAs can still match against their invitee list. */}
                              <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:'0' }}>{u.name || u.email}</p>
                              {u.name && <p style={{ color:'#888', fontSize:'11px', margin:'1px 0 0' }}>{u.email}</p>}
                              {u.property && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>{u.property}</p>}
                            </div>
                            <div style={{ display:'flex', gap:'6px', alignItems:'center' }}>
                              {(u.role === 'manager' || u.role === 'leasing_agent') && (
                                <span style={{ background: u.is_active !== false ? '#1a3a1a' : '#3a1a1a', color: u.is_active !== false ? '#4caf50' : '#f44336', padding:'2px 6px', borderRadius:'8px', fontSize:'9px', fontWeight:'bold' }}>
                                  {u.is_active !== false ? 'Active' : 'Inactive'}
                                </span>
                              )}
                              {/* Permit-Door Piece 1 §4 — approval-authority
                                  status badge for managers (universal; appears
                                  for every tier). Click-to-toggle via
                                  setManagerApprovePermission with tier-
                                  conditional confirm copy. Mirrors the
                                  driver-regen toggle pattern. */}
                              {u.role === 'manager' && (
                                <button onClick={() => setManagerApprovePermission(u, !u.can_approve_vehicles)}
                                  title={u.can_approve_vehicles
                                    ? 'Approval authority GRANTED. Click to revoke.'
                                    : 'Approval authority NOT granted. Click to grant.'}
                                  style={{
                                    background: u.can_approve_vehicles ? '#1a3a1a' : '#1e2535',
                                    color: u.can_approve_vehicles ? '#4caf50' : '#888',
                                    border: `1px solid ${u.can_approve_vehicles ? '#2e7d32' : '#3a4055'}`,
                                    padding:'2px 8px', borderRadius:'8px', fontSize:'9px',
                                    fontWeight:'bold', cursor:'pointer', fontFamily:'Arial',
                                  }}>
                                  {u.can_approve_vehicles ? '✓ Can Approve' : 'No Approve'}
                                </button>
                              )}
                              {/* B144 (B66.5 c4.3): tri-state activation badge for driver/resident rows */}
                              {(u.role === 'driver' || u.role === 'resident') && (() => {
                                const status = inviteStatuses[String(u.email).toLowerCase()] ?? 'unknown'
                                const isInactive = u.is_active === false
                                const label = isInactive ? 'Inactive' : (status === 'invited' ? 'Invited' : 'Active')
                                const bg = isInactive ? '#3a1a1a' : (status === 'invited' ? '#3a2a08' : '#1a3a1a')
                                const color = isInactive ? '#f44336' : (status === 'invited' ? '#fbbf24' : '#4caf50')
                                return (
                                  <span style={{ background: bg, color, padding:'2px 6px', borderRadius:'8px', fontSize:'9px', fontWeight:'bold' }}>
                                    {label}
                                  </span>
                                )
                              })()}
                            </div>
                          </div>
                          <div style={{ display:'flex', gap:'6px', flexWrap:'wrap' as const }}>
                            <button onClick={() => { setResetPwTarget(resetPwTarget === u.email ? null : u.email); setResetPwForm({ newPw:'', confirmPw:'' }); setResetPwMsg('') }}
                              style={{ padding:'4px 10px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                              {resetPwTarget === u.email ? 'Cancel' : 'Reset Password'}
                            </button>
                            {/* B144 (B66.5 c4.3): Resend Invite — only renders for driver/resident */}
                            {/*  with status='invited' AND is_active!=false. 60s client disable. */}
                            {/* B66.5.1: extended with Q4 defense-in-depth account_state check */}
                            {/*  (parity with Drivers tab Resend button). Hidden when suspended/cancelled. */}
                            {(u.role === 'driver' || u.role === 'resident')
                              && u.is_active !== false
                              && inviteStatuses[String(u.email).toLowerCase()] === 'invited'
                              && (companyAccountState === null
                                  || companyAccountState === 'active'
                                  || companyAccountState === 'past_due')
                              && (() => {
                                const lc = String(u.email).toLowerCase()
                                const disabledUntil = resendDisabledUntil[lc] ?? 0
                                const disabled = resendingEmail === lc || disabledUntil > Date.now()
                                return (
                                  <button onClick={() => resendInviteForUser(lc)} disabled={disabled}
                                    style={{ padding:'4px 10px', background: disabled ? '#1e2535' : '#1a1f2e', color: disabled ? '#555' : '#fbbf24', border:`1px solid ${disabled ? '#3a4055' : '#f59e0b'}`, borderRadius:'6px', cursor: disabled ? 'not-allowed' : 'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                                    {resendingEmail === lc ? 'Resending…' : (disabledUntil > Date.now() ? 'Sent ✓' : 'Resend Invite')}
                                  </button>
                                )
                              })()}
                            {(u.role === 'manager' || u.role === 'leasing_agent') && (
                              u.is_active !== false ? (
                                <button onClick={() => toggleUserActive(u.email, false)} disabled={togglingUser === u.email}
                                  style={{ padding:'4px 10px', background:'#3a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                                  {togglingUser === u.email ? '...' : 'Deactivate'}
                                </button>
                              ) : (
                                <button onClick={() => toggleUserActive(u.email, true)} disabled={togglingUser === u.email}
                                  style={{ padding:'4px 10px', background:'#1a3a1a', color:'#4caf50', border:'1px solid #2e7d32', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                                  {togglingUser === u.email ? '...' : 'Activate'}
                                </button>
                              )
                            )}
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
                {companyUsers.length === 0 && <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center' }}><p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No users found</p></div>}
              </div>
            )}

            {/* SECTION 3 — Drivers (LEGACY sub-tab).
                Defensive !CA_CRM_REDESIGN gate: the CRM top-nav never routes
                to manageSection='drivers' (People CRM handles drivers under
                the Users section), but a leaked state or stale bookmark
                shouldn't be able to surface an Add Driver button while the
                consolidated role-aware Add User is the intended path. */}
            {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
            {manageSection === 'drivers' && !CA_CRM_REDESIGN && (
              <div>
                {driverMsg && msgBox(driverMsg)}
                {isCA && (() => {
                  // Phase 2a: tier-gate the Add Driver button.
                  // Admin always sees the button. CA hides it when at limit;
                  // race-guard in createDriver() backstops if button is clicked
                  // before companyDrivers state refreshes.
                  if (role?.role === 'admin') {
                    return addBtn('+ Add Driver', () => { setShowAddDriver(true); setDriverMsg('') })
                  }
                  const ctx = getCompanyContext()
                  const activeCount = companyDrivers.filter(d => d.is_active).length
                  const underLimit = isUnderLimit(FEATURE_FLAGS.MAX_DRIVERS, activeCount, ctx)
                  if (underLimit) {
                    return addBtn('+ Add Driver', () => { setShowAddDriver(true); setDriverMsg('') })
                  }
                  const limit = getLimit(FEATURE_FLAGS.MAX_DRIVERS, ctx)
                  const upgrade = getUpgradePrompt(FEATURE_FLAGS.MAX_DRIVERS, ctx.tier, ctx.tier_type)
                  return (
                    <div style={{ background:'#1a1200', border:'1px solid #C9A227', borderRadius:'8px', padding:'10px 12px', marginBottom:'12px' }}>
                      <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'12px', margin:'0 0 4px' }}>
                        Driver limit reached ({activeCount} of {limit})
                      </p>
                      {upgrade && (
                        <p style={{ color:'#aaa', fontSize:'11px', margin:0 }}>{upgrade.message}</p>
                      )}
                    </div>
                  )
                })()}

                {showAddDriver && isCA && (
                  <div style={{ background:'#0d1520', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Driver</p>
                    <label style={lbl}>Full Name *</label>
                    <input value={newDriver.name} onChange={e => setNewDriver({ ...newDriver, name: e.target.value })} placeholder="Jane Doe" style={inp} />
                    <label style={lbl}>Email *</label>
                    <input type="email" value={newDriver.email} onChange={e => setNewDriver({ ...newDriver, email: e.target.value })} placeholder="driver@example.com" style={inp} />
                    <label style={lbl}>Confirm email *</label>
                    <input type="email" value={newDriverConfirmEmail} onChange={e => setNewDriverConfirmEmail(e.target.value)} placeholder="Retype the email exactly" style={inp} autoComplete="off" />
                    {newDriver.email.trim().length > 0 && newDriverConfirmEmail.trim().length > 0
                      && newDriver.email.trim().toLowerCase() !== newDriverConfirmEmail.trim().toLowerCase() && (
                      <p style={{ color:'#f44336', fontSize:'11px', margin:'-6px 0 8px' }}>Emails do not match.</p>
                    )}
                    <label style={lbl}>Phone</label>
                    <input value={newDriver.phone} onChange={e => setNewDriver({ ...newDriver, phone: e.target.value })} placeholder="(713) 555-0123" style={inp} />
                    <label style={lbl}>Operator License</label>
                    <input value={newDriver.operator_license} onChange={e => setNewDriver({ ...newDriver, operator_license: e.target.value })} placeholder="License number" style={inp} />
                    <label style={lbl}>Assigned Properties</label>
                    <div style={{ marginTop:'6px', marginBottom:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px' }}>
                      <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'4px' }}>
                        <input type="checkbox"
                          checked={newDriver.assigned_properties.length === properties.length && properties.length > 0}
                          onChange={e => setNewDriver({ ...newDriver, assigned_properties: e.target.checked ? properties.map(p => p.name) : [] })}
                          style={{ accentColor:'#C9A227', cursor:'pointer' }}
                        />
                        <span style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold' }}>Select All</span>
                      </label>
                      {properties.map((p, i) => (
                        <label key={i} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer' }}>
                          <input type="checkbox"
                            checked={newDriver.assigned_properties.includes(p.name)}
                            onChange={e => {
                              if (e.target.checked) setNewDriver({ ...newDriver, assigned_properties: [...newDriver.assigned_properties, p.name] })
                              else setNewDriver({ ...newDriver, assigned_properties: newDriver.assigned_properties.filter(n => n !== p.name) })
                            }}
                            style={{ accentColor:'#C9A227', cursor:'pointer' }}
                          />
                          <span style={{ color:'#aaa', fontSize:'12px' }}>{p.name}</span>
                        </label>
                      ))}
                    </div>
                    <div style={{ display:'flex', gap:'8px' }}>
                      {(() => {
                        // 🟢 A1-cluster Item 4 — submit-gate includes email match.
                        const emailsMatch = newDriver.email.trim().length > 0
                          && newDriver.email.trim().toLowerCase() === newDriverConfirmEmail.trim().toLowerCase()
                        return (
                          <button onClick={() => createDriver()} disabled={!emailsMatch}
                            title={!emailsMatch ? 'Retype the confirmation email to match' : undefined}
                            style={{ flex:1, padding:'11px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor: emailsMatch ? 'pointer' : 'not-allowed', opacity: emailsMatch ? 1 : 0.6, fontFamily:'Arial' }}>
                            Create Driver
                          </button>
                        )
                      })()}
                      <button onClick={() => { setShowAddDriver(false); setDriverMsg('') }} style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                    </div>
                  </div>
                )}

                {editingDriver && (
                  <div id="ca-edit-driver-legacy" style={{ background:'#0d1520', border:'2px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>Edit Driver — {editingDriver.name}</p>
                    <label style={lbl}>Full Name</label>
                    <input value={editingDriver.name || ''} onChange={e => setEditingDriver({ ...editingDriver, name: e.target.value })} style={inp} />
                    <label style={lbl}>Phone</label>
                    <input value={editingDriver.phone || ''} onChange={e => setEditingDriver({ ...editingDriver, phone: e.target.value })} style={inp} />
                    <label style={lbl}>Operator License</label>
                    <input value={editingDriver.operator_license || ''} onChange={e => setEditingDriver({ ...editingDriver, operator_license: e.target.value })} style={inp} />
                    <label style={lbl}>Assigned Properties</label>
                    <div style={{ marginTop:'6px', marginBottom:'10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', padding:'8px 10px' }}>
                      <label style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer', borderBottom:'1px solid #2a2f3d', marginBottom:'4px' }}>
                        <input type="checkbox"
                          checked={(editingDriver.assigned_properties || []).length === properties.length && properties.length > 0}
                          onChange={e => setEditingDriver({ ...editingDriver, assigned_properties: e.target.checked ? properties.map(p => p.name) : [] })}
                          style={{ accentColor:'#C9A227', cursor:'pointer' }}
                        />
                        <span style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold' }}>Select All</span>
                      </label>
                      {properties.map((p, i) => (
                        <label key={i} style={{ display:'flex', alignItems:'center', gap:'8px', padding:'4px 0', cursor:'pointer' }}>
                          <input type="checkbox"
                            checked={(editingDriver.assigned_properties || []).includes(p.name)}
                            onChange={e => {
                              const cur: string[] = editingDriver.assigned_properties || []
                              if (e.target.checked) setEditingDriver({ ...editingDriver, assigned_properties: [...cur, p.name] })
                              else setEditingDriver({ ...editingDriver, assigned_properties: cur.filter((n: string) => n !== p.name) })
                            }}
                            style={{ accentColor:'#C9A227', cursor:'pointer' }}
                          />
                          <span style={{ color:'#aaa', fontSize:'12px' }}>{p.name}</span>
                        </label>
                      ))}
                    </div>
                    <div style={{ display:'flex', gap:'8px' }}>
                      <button onClick={updateDriver} style={{ flex:1, padding:'11px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Save Changes</button>
                      <button onClick={() => { setEditingDriver(null); setDriverMsg('') }} style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                    </div>
                  </div>
                )}

                <div style={{ display:'flex', justifyContent:'flex-end', marginBottom:'8px' }}>
                  <button onClick={() => setShowActiveCompanyDrivers(s => !s)} style={{ padding:'4px 10px', background: showActiveCompanyDrivers ? '#1a1f2e' : '#111', color: showActiveCompanyDrivers ? '#C9A227' : '#555', border:`1px solid ${showActiveCompanyDrivers ? '#C9A227' : '#333'}`, borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial' }}>{showActiveCompanyDrivers ? '● Active Only' : '○ Show All'}</button>
                </div>
                {(showActiveCompanyDrivers ? companyDrivers.filter(d => d.is_active) : companyDrivers).map((d, i) => (
                  <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'12px 14px', marginBottom:'8px', opacity: !showActiveCompanyDrivers && !d.is_active ? 0.5 : 1 }}>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start' }}>
                      <div>
                        <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:'0' }}>{d.name}</p>
                        <p style={{ color:'#888', fontSize:'11px', margin:'2px 0 0' }}>{d.email}</p>
                        {d.phone && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>{d.phone}</p>}
                        {d.operator_license && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>Lic: {d.operator_license}</p>}
                        {d.assigned_properties?.length > 0 && <p style={{ color:'#C9A227', fontSize:'11px', margin:'4px 0 0' }}>{Array.isArray(d.assigned_properties) ? d.assigned_properties.join(', ') : d.assigned_properties}</p>}
                      </div>
                      {/* B66.5.1 (Item 2): tri-state badge mirroring the
                          Users list pattern at line ~2669. Inactive (soft-
                          deleted via deactivate) wins over invite status —
                          inactive drivers never show as "Invited".
                          + Tow Ticket Regenerate Layer 3 (2026-06-27):
                          adjacent REGEN gold dot when can_regenerate_tow_ticket=TRUE
                          for at-a-glance "who has regenerate" scanning. */}
                      <div style={{ display:'flex', alignItems:'center', gap:'4px' }}>
                        {(() => {
                          const status = inviteStatuses[String(d.email).toLowerCase()] ?? 'unknown'
                          const isInactive = d.is_active === false
                          const label = isInactive ? 'Inactive' : (status === 'invited' ? 'Invited' : 'Active')
                          const bg = isInactive ? '#2a1a1a' : (status === 'invited' ? '#3a2a08' : '#1a3a1a')
                          const color = isInactive ? '#f44336' : (status === 'invited' ? '#fbbf24' : '#4caf50')
                          return (
                            <span style={{ background: bg, color, padding:'2px 8px', borderRadius:'10px', fontSize:'10px', fontWeight:'bold' }}>
                              {label}
                            </span>
                          )
                        })()}
                        {d.can_regenerate_tow_ticket && (
                          <span
                            title="Has regenerate-tow-ticket permission"
                            style={{ background:'#1a1400', color:'#f59e0b', padding:'2px 7px', borderRadius:'10px', fontSize:'9px', fontWeight:'bold', border:'1px solid #f59e0b', letterSpacing:'0.06em' }}>
                            ⟲ REGEN
                          </span>
                        )}
                      </div>
                    </div>
                    {isCA && (
                      <div style={{ display:'flex', gap:'6px', marginTop:'8px' }}>
                        <button onClick={() => { setEditingDriver({...d, assigned_properties: Array.isArray(d.assigned_properties) ? d.assigned_properties : []}); setShowAddDriver(false); setDriverMsg(''); scrollAndFocusEditPanel('ca-edit-driver-legacy') }}
                          style={{ flex:1, padding:'7px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                          Edit
                        </button>
                        <button onClick={() => toggleDriverActive(d)}
                          style={{ flex:1, padding:'7px', background: d.is_active ? '#3a1a1a' : '#1a3a1a', color: d.is_active ? '#f44336' : '#4caf50', border:`1px solid ${d.is_active ? '#b71c1c' : '#2e7d32'}`, borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                          {d.is_active ? 'Deactivate' : 'Activate'}
                        </button>
                        {/* B66.5.1 (Item 2 + Q4): Resend Invite — only when
                            status='invited' AND is_active!=false AND
                            account_state allows (active OR past_due; suspended/
                            cancelled disable per Q4 defense-in-depth). */}
                        {d.is_active !== false
                          && inviteStatuses[String(d.email).toLowerCase()] === 'invited'
                          && (companyAccountState === null
                              || companyAccountState === 'active'
                              || companyAccountState === 'past_due')
                          && (() => {
                            const lc = String(d.email).toLowerCase()
                            const disabledUntil = resendDisabledUntil[lc] ?? 0
                            const disabled = resendingEmail === lc || disabledUntil > Date.now()
                            return (
                              <button onClick={() => resendInviteForUser(lc)} disabled={disabled}
                                style={{ flex:1, padding:'7px', background: disabled ? '#1e2535' : '#1a1f2e', color: disabled ? '#555' : '#fbbf24', border:`1px solid ${disabled ? '#3a4055' : '#f59e0b'}`, borderRadius:'6px', cursor: disabled ? 'not-allowed' : 'pointer', fontSize:'11px', fontFamily:'Arial' }}>
                                {resendingEmail === lc ? 'Resending…' : (disabledUntil > Date.now() ? 'Sent ✓' : 'Resend Invite')}
                              </button>
                            )
                          })()}
                        {/* Tow Ticket Regenerate Layer 3 — Grant/Revoke regen.
                            Only rendered when the row is an active driver (no
                            point granting to inactive accounts; not_a_driver
                            RPC rejection covers non-driver rows server-side
                            but we save the click). Label flips on current
                            state; click triggers single window.confirm,
                            handler maps every RPC error path. */}
                        {d.is_active !== false && (
                          <button
                            onClick={() => setDriverRegenPermission(d, !d.can_regenerate_tow_ticket)}
                            title={d.can_regenerate_tow_ticket
                              ? 'Revoke regenerate-tow-ticket permission'
                              : 'Grant regenerate-tow-ticket permission'}
                            style={{
                              flex:1, padding:'7px',
                              background: d.can_regenerate_tow_ticket ? '#f59e0b' : '#1a1400',
                              color:      d.can_regenerate_tow_ticket ? '#0f1117' : '#f59e0b',
                              border:'1px solid #f59e0b',
                              borderRadius:'6px',
                              cursor:'pointer',
                              fontSize:'11px',
                              fontFamily:'Arial',
                              fontWeight: d.can_regenerate_tow_ticket ? 'bold' : 'normal',
                            }}>
                            {d.can_regenerate_tow_ticket ? '⟲ Revoke regen' : '⟲ Grant regen'}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {companyDrivers.length === 0 && <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center' }}><p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No drivers found</p></div>}
              </div>
            )}

            {/* SECTION 4 — Storage Facilities */}
            {manageSection === 'storage' && (
              <div>
                <div style={{ background:'#1a1e2e', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'10px 12px', marginBottom:'12px' }}>
                </div>
                {facilityMsg && msgBox(facilityMsg)}
                {isCA && addBtn('+ Add Storage Facility', () => { setShowAddFacility(true); setFacilityMsg('') })}
                {/* CA CRM Slice 5 — Partners active-only toggle (behind flag).
                    Matches Properties/People carry-over: default true. */}
                {CA_CRM_REDESIGN && (
                  <button onClick={() => setCrmPartnersShowActive(s => !s)}
                    style={{ marginBottom:'10px', padding:'4px 12px',
                      background: crmPartnersShowActive ? '#1a1f2e' : '#111',
                      color: crmPartnersShowActive ? '#C9A227' : '#555',
                      border:`1px solid ${crmPartnersShowActive ? '#C9A227' : '#333'}`,
                      borderRadius:'20px', fontSize:'11px', cursor:'pointer', fontFamily:'Arial' }}>
                    {crmPartnersShowActive ? '● Active only' : '○ Show all'}
                  </button>
                )}

                {showAddFacility && isCA && (
                  <div style={{ background:'#0d1520', border:'1px solid #C9A227', borderRadius:'10px', padding:'16px', marginBottom:'12px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'13px', margin:'0 0 12px' }}>New Storage Facility</p>
                    <label style={lbl}>Facility Name *</label>
                    <input value={newFacility.name} onChange={e => setNewFacility({ ...newFacility, name: e.target.value })} placeholder="Houston Impound" style={inp} />
                    <label style={lbl}>Address *</label>
                    <input value={newFacility.address} onChange={e => setNewFacility({ ...newFacility, address: e.target.value })} placeholder="456 Storage Blvd, Houston TX" style={inp} />
                    <label style={lbl}>Phone</label>
                    <input value={newFacility.phone} onChange={e => setNewFacility({ ...newFacility, phone: e.target.value })} placeholder="(713) 555-0100" style={inp} />
                    <label style={lbl}>Email</label>
                    <input type="email" value={newFacility.email} onChange={e => setNewFacility({ ...newFacility, email: e.target.value })} placeholder="storage@example.com" style={inp} />
                    <label style={lbl}>VSF License Number (optional)</label>
                    <input value={newFacility.vsf_license_number} onChange={e => setNewFacility({ ...newFacility, vsf_license_number: e.target.value })} placeholder="Vehicle Storage Facility license #" style={inp} />
                    <div style={{ display:'flex', gap:'8px' }}>
                      <button onClick={createFacility} style={{ flex:1, padding:'11px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'13px', border:'none', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Add Facility</button>
                      <button onClick={() => { setShowAddFacility(false); setFacilityMsg('') }} style={{ padding:'11px 12px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'8px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                    </div>
                  </div>
                )}

                {allFacilities
                  .filter((f: any) => (CA_CRM_REDESIGN && crmPartnersShowActive) ? f.is_active : true)
                  .map((f, i) => {
                  const isEditing = editingFacility?.id === f.id
                  if (isEditing) {
                    return (
                      <div key={i} id="ca-edit-facility" style={{ background:'#161b26', border:'1px solid #C9A227', borderRadius:'10px', padding:'14px', marginBottom:'8px' }}>
                        <p style={{ color:'#C9A227', fontSize:'11px', margin:'0 0 10px', textTransform:'uppercase', letterSpacing:'0.08em', fontWeight:'bold' }}>Edit facility</p>
                        <label style={lbl}>Name *</label>
                        <input value={editingFacility.name || ''} onChange={e => setEditingFacility({ ...editingFacility, name: e.target.value })} style={inp} />
                        <label style={lbl}>Address *</label>
                        <input value={editingFacility.address || ''} onChange={e => setEditingFacility({ ...editingFacility, address: e.target.value })} style={inp} />
                        <label style={lbl}>Phone</label>
                        <input value={editingFacility.phone || ''} onChange={e => setEditingFacility({ ...editingFacility, phone: e.target.value })} style={inp} />
                        <label style={lbl}>Email</label>
                        <input type="email" value={editingFacility.email || ''} onChange={e => setEditingFacility({ ...editingFacility, email: e.target.value })} style={inp} />
                        <label style={lbl}>VSF License #</label>
                        <input value={editingFacility.vsf_license_number || ''} onChange={e => setEditingFacility({ ...editingFacility, vsf_license_number: e.target.value })} style={inp} />
                        <div style={{ display:'flex', gap:'8px', marginTop:'10px' }}>
                          <button onClick={saveFacility} style={{ flex:1, padding:'10px', background:'#C9A227', color:'#0f1117', fontWeight:'bold', fontSize:'12px', border:'none', borderRadius:'6px', cursor:'pointer', fontFamily:'Arial' }}>Save</button>
                          <button onClick={() => { setEditingFacility(null); setFacilityMsg('') }} style={{ padding:'10px 14px', background:'#1e2535', color:'#aaa', fontSize:'12px', border:'1px solid #3a4055', borderRadius:'6px', cursor:'pointer', fontFamily:'Arial' }}>Cancel</button>
                        </div>
                      </div>
                    )
                  }
                  return (
                    <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'12px 14px', marginBottom:'8px' }}>
                      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:'10px' }}>
                        <div style={{ flex:1, minWidth:0 }}>
                          <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:'0' }}>{f.name}</p>
                          <p style={{ color:'#888', fontSize:'11px', margin:'2px 0 0' }}>{f.address}</p>
                          {f.phone && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>{f.phone}</p>}
                          {f.email && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>{f.email}</p>}
                          {f.vsf_license_number && <p style={{ color:'#555', fontSize:'11px', margin:'2px 0 0' }}>VSF #: {f.vsf_license_number}</p>}
                        </div>
                        <div style={{ display:'flex', flexDirection:'column', alignItems:'flex-end', gap:'6px', flex:'none' }}>
                          <span style={{ background: f.is_active ? '#1a3a1a' : '#2a1a1a', color: f.is_active ? '#4caf50' : '#f44336', padding:'2px 8px', borderRadius:'10px', fontSize:'10px', fontWeight:'bold' }}>
                            {f.is_active ? 'Active' : 'Inactive'}
                          </span>
                          <div style={{ display:'flex', gap:'6px' }}>
                            <button onClick={() => { setEditingFacility({ ...f }); scrollAndFocusEditPanel('ca-edit-facility') }}
                              style={{ padding:'5px 10px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'5px', fontSize:'10.5px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Edit</button>
                            {f.is_active
                              ? <button onClick={() => toggleFacility(f, false)}
                                  style={{ padding:'5px 10px', background:'#2a1a1a', color:'#f44336', border:'1px solid #b71c1c', borderRadius:'5px', fontSize:'10.5px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Deactivate</button>
                              : <button onClick={() => toggleFacility(f, true)}
                                  style={{ padding:'5px 10px', background:'#1a3a1a', color:'#4caf50', border:'1px solid #2e7d32', borderRadius:'5px', fontSize:'10.5px', fontWeight:'bold', cursor:'pointer', fontFamily:'Arial' }}>Reactivate</button>
                            }
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                })}
                {allFacilities.length === 0 && <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'40px', textAlign:'center' }}><p style={{ color:'#555', fontSize:'13px', margin:'0' }}>No storage facilities found</p></div>}
              </div>
            )}

            {/* SECTION 6 — Audit Log */}
            {manageSection === 'auditlog' && (() => {
              // 🔴 The date range is applied by the SERVER now. Here: the
              // company scope, then the search box — and the search box
              // only ever sees rows already loaded.
              const forCompany = auditRowsForCompany(companyAuditLogs)
              const filtered = forCompany.filter(log => matchesAuditSearch(log, auditSearch))
              const coverage = auditCoverageLine(auditDateFilter, auditExhausted, auditOldest, companyAuditLogs.length)
              return (
                <div>
                  {/* 🔴 The honest name. RLS returns only rows this viewer
                      authored (measured Dec 23: 1 distinct actor). */}
                  <div style={{ marginBottom:'10px' }}>
                    <p style={{ color:'white', fontWeight:'bold', fontSize:'14px', margin:'0 0 2px' }}>Your recent activity</p>
                    <p style={{ color:'#888', fontSize:'11px', margin:'0', lineHeight:'1.5' }}>
                      Entries you created. Actions taken by your managers, drivers or residents are not shown here.
                    </p>
                  </div>
                  <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'10px' }}>
                    {[{k:'today',l:'Today'},{k:'week',l:'This Week'},{k:'month',l:'Month'},{k:'all',l:'All'}].map(f => (
                      <button key={f.k} onClick={() => setAuditDateFilter(f.k)}
                        style={{ flex:1, padding:'7px', border:'none', borderRadius:'6px', cursor:'pointer', fontSize:'10px', fontWeight:'bold', background: auditDateFilter === f.k ? '#C9A227' : 'transparent', color: auditDateFilter === f.k ? '#0f1117' : '#888', fontFamily:'Arial' }}>
                        {f.l}
                      </button>
                    ))}
                  </div>
                  <input value={auditSearch} onChange={e => setAuditSearch(e.target.value)} placeholder="Search email, action, record id, values, notes..." style={{ ...inp, marginBottom:'10px' }} />

                  {auditLoaded && !auditError && coverage && (
                    <p style={{ color:'#555', fontSize:'10px', margin:'0 0 10px' }}>{coverage}</p>
                  )}

                  {!auditLoaded ? (
                    <p style={{ color:'#555', fontSize:'13px', textAlign:'center', margin:'32px 0' }}>Loading...</p>
                  ) : auditError ? (
                    /* 🔴 Failed-to-load is its own state. */
                    <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'10px', padding:'20px', textAlign:'center' }}>
                      <p style={{ color:'#f44336', fontSize:'12px', margin:'0 0 8px' }}>Could not load your activity.</p>
                      <p style={{ color:'#aaa', fontSize:'10px', margin:'0 0 10px', fontFamily:'Courier New', wordBreak:'break-all' }}>{auditError}</p>
                      <button onClick={() => fetchCompanyAuditLogs()} style={{ padding:'6px 14px', border:'1px solid #b71c1c', borderRadius:'6px', cursor:'pointer', fontSize:'11px', fontWeight:'bold', background:'transparent', color:'#f44336', fontFamily:'Arial' }}>Try again</button>
                    </div>
                  ) : filtered.length === 0 ? (
                    <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'32px', textAlign:'center' }}>
                      <p style={{ color:'#555', fontSize:'13px', margin:'0' }}>{auditEmptyMessage({ tab: auditDateFilter, search: auditSearch, exhausted: auditExhausted, fetchedCount: companyAuditLogs.length, oldestFetched: auditOldest })}</p>
                    </div>
                  ) : filtered.map((log, i) => {
                    const vals = log.new_values ? Object.entries(log.new_values as Record<string,unknown>).map(([k,v]) => `${k}: ${v}`).join(' · ') : ''
                    return (
                      <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'12px', marginBottom:'8px' }}>
                        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'6px' }}>
                          <span style={{ background:'#1e1800', color:'#C9A227', padding:'2px 8px', borderRadius:'8px', fontSize:'10px', fontWeight:'bold', letterSpacing:'0.04em' }}>{log.action}</span>
                          <span style={{ color:'#888', fontSize:'10px' }}>{formatTimestamp(log.created_at)}</span>
                        </div>
                        <p style={{ color:'#aaa', fontSize:'11px', margin:'0 0 2px' }}>{log.user_email}</p>
                        {vals && <p style={{ color:'#888', fontSize:'11px', margin:'0', fontFamily:'Courier New', wordBreak:'break-all' }}>{vals}</p>}
                      </div>
                    )
                  })}

                  {auditLoaded && !auditError && !auditExhausted && companyAuditLogs.length > 0 && (
                    <button onClick={() => loadOlderCompanyAuditLogs()} disabled={auditLoadingMore}
                      style={{ width:'100%', padding:'10px', border:'1px solid #2a2f3d', borderRadius:'8px', cursor: auditLoadingMore ? 'default' : 'pointer', fontSize:'11px', fontWeight:'bold', background:'#161b26', color: auditLoadingMore ? '#555' : '#C9A227', fontFamily:'Arial', marginTop:'4px' }}>
                      {auditLoadingMore ? 'Loading older entries...' : 'Load older entries'}
                    </button>
                  )}
                </div>
              )
            })()}
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════
            ── INSIGHTS (B219 Layer 2b — Enforcement dashboard) ──
            ═══════════════════════════════════════════════════════════
            Reads get_enforcement_insights RPC. Renders:
              - Filter strip: property + date range
              - 3 summary chips (Total Violations / Avg Tow Rate /
                Visitor Passes — ported from soon-deleted Analytics
                so nothing CA-critical orphans)
              - "Needs attention" strip (red flags first, then amber;
                each shows its own intrinsic window label)
              - 6 widgets: status pipeline / ticket aging /
                by-property bar chart / by-driver table (DRIFT-WATCH
                only — no rank) / peak-times heatmap / repeat vehicles
              - Analytics-tab bleed at ~877px noted pre-build: caused
                by inline ResponsiveContainer + missing min-width:0
                on flex parents. Insights chart containers all carry
                box-sizing:border-box + min-width:0 + overflow:hidden
                from the start.
        */}
        {activeTab === 'insights' && (() => {
          const d = insightsData
          const flags: any[] = d?.flags ?? []
          const redFlags   = flags.filter(f => f.severity === 'red')
          const amberFlags = flags.filter(f => f.severity === 'amber')
          // Heatmap helpers
          const dayLabels = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
          const bucketLabels = ['12–4a','4–8a','8a–12p','12–4p','4–8p','8p–12a']
          const heatmapCells: Record<string, number> = {}
          let heatmapMax = 0
          for (const h of (d?.heatmap ?? [])) {
            heatmapCells[`${h.dow}-${h.bucket}`] = h.count
            if (h.count > heatmapMax) heatmapMax = h.count
          }
          const heatColor = (v: number): string => {
            if (v === 0 || heatmapMax === 0) return '#0f1117'
            const intensity = Math.min(1, v / heatmapMax)
            // gold gradient
            const alpha = 0.15 + intensity * 0.7
            return `rgba(201,162,39,${alpha.toFixed(2)})`
          }
          // Status pipeline color map (consistent with 2a chip palette)
          const sp = d?.status_pipeline ?? { new:0, tow_ticket:0, resolved:0, disputed:0, voided:0 }
          const statusBuckets = [
            { k: 'new',        l: 'New',         val: sp.new        ?? 0, c: '#888',    bg: '#1e2535' },
            { k: 'tow_ticket', l: 'Tow Ticket',  val: sp.tow_ticket ?? 0, c: '#C9A227', bg: '#1a1f00' },
            { k: 'resolved',   l: 'Resolved',    val: sp.resolved   ?? 0, c: '#4caf50', bg: '#0a3a1e' },
            { k: 'disputed',   l: 'Disputed',    val: sp.disputed   ?? 0, c: '#ff9800', bg: '#3a2a00' },
            { k: 'voided',     l: 'Voided',      val: sp.voided     ?? 0, c: '#f44336', bg: '#3a1a1a' },
          ]
          // Trend arrow render
          const trendBadge = (trend: string | null): React.ReactNode => {
            if (!trend) return null
            if (trend === 'rising_disputes') return <span title="Rising disputes (last 7d vs prior 7d)"    style={{ color:'#ff9800', fontSize:'11px', marginLeft:'6px' }}>↑ disputes</span>
            if (trend === 'rising_voids')    return <span title="Rising voids (last 7d vs prior 7d)"       style={{ color:'#f44336', fontSize:'11px', marginLeft:'6px' }}>↑ voids</span>
            if (trend === 'rising_regens')   return <span title="Rising regenerates (last 7d vs prior 7d)" style={{ color:'#9c27b0', fontSize:'11px', marginLeft:'6px' }}>↑ regens</span>
            return null
          }
          // Card style (shared) — overflow guards from the start
          const cardStyle: React.CSSProperties = {
            background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px',
            padding:'14px', marginBottom:'14px',
            overflow:'hidden', boxSizing:'border-box', minWidth:0,
          }
          const widgetTitle: React.CSSProperties = {
            color:'#C9A227', fontWeight:'bold', fontSize:'11px',
            textTransform:'uppercase', letterSpacing:'0.06em',
            margin:'0 0 10px',
          }
          return (
            <div style={{ minWidth: 0 }}>
              {/* ── Filter strip ── */}
              <div style={{ marginBottom:'14px' }}>
                <select
                  value={insightsPropertyFilter ?? ''}
                  onChange={e => setInsightsPropertyFilter(e.target.value || null)}
                  style={{ width:'100%', padding:'9px 10px', background:'#1e2535', border:'1px solid #3a4055', borderRadius:'6px', color:'white', fontSize:'13px', boxSizing:'border-box', marginBottom:'8px' }}>
                  <option value=''>All properties</option>
                  {properties.map((p: any) => (
                    <option key={p.id} value={p.name}>{p.name}</option>
                  ))}
                </select>
                <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px' }}>
                  {([
                    { k: '30d', l: '30d' },
                    { k: '3mo', l: '3 mo' },
                    { k: '6mo', l: '6 mo' },
                    { k: '1yr', l: '1 yr' },
                  ] as const).map(r => (
                    <button key={r.k} onClick={() => setInsightsRange(r.k)}
                      style={{ flex:1, padding:'8px', border:'none', borderRadius:'6px', cursor:'pointer', fontWeight:'bold', fontSize:'12px', fontFamily:'Arial', background:insightsRange === r.k ? '#3b82f6' : 'transparent', color:insightsRange === r.k ? '#fff' : '#888' }}>
                      {r.l}
                    </button>
                  ))}
                </div>
              </div>

              {/* ── Loading / error / empty states ── */}
              {!insightsLoaded ? (
                <p style={{ color:'#555', textAlign:'center', padding:'40px' }}>Loading insights...</p>
              ) : insightsError ? (
                <div style={{ background:'#3a1a1a', border:'1px solid #b71c1c', borderRadius:'8px', padding:'14px', marginBottom:'14px' }}>
                  <p style={{ color:'#f44336', fontSize:'13px', margin:'0' }}>{insightsError}</p>
                </div>
              ) : !d ? (
                <p style={{ color:'#555', textAlign:'center', padding:'40px' }}>No insights available.</p>
              ) : (
                <>
                  {/* ── 3 SUMMARY CHIPS (ported from Analytics) ── */}
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(140px, 1fr))', gap:'10px', marginBottom:'14px' }}>
                    {[
                      { label:'Total Violations', val: d.summary?.total_violations ?? 0, sub:'in window',          subColor:'#555' },
                      { label:'Tow Rate',          val: `${d.summary?.tow_rate_pct ?? 0}%`, sub:'of violations',     subColor:'#555' },
                      { label:'Visitor Passes',    val: d.summary?.visitor_passes ?? 0, sub:'in window',             subColor:'#555' },
                    ].map((c, i) => (
                      <div key={i} style={{ ...cardStyle, marginBottom:0, padding:'12px' }}>
                        <p style={{ color:'#aaa', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 4px' }}>{c.label}</p>
                        <p style={{ color:'white', fontSize:'22px', fontWeight:'bold', margin:'0', fontFamily:'Arial' }}>{c.val}</p>
                        <p style={{ color:c.subColor, fontSize:'10px', margin:'4px 0 0' }}>{c.sub}</p>
                      </div>
                    ))}
                  </div>

                  {/* ── NEEDS ATTENTION strip (red flags first, then amber) ── */}
                  {flags.length > 0 && (
                    <div style={{ ...cardStyle, background:'#0f1117', border:'1px dashed #3a4055' }}>
                      <p style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', fontWeight:'bold', margin:'0 0 10px' }}>
                        ⚠ Needs attention ({flags.length})
                      </p>
                      {[...redFlags, ...amberFlags].map((f: any, i: number) => {
                        const isRed = f.severity === 'red'
                        return (
                          <div key={i} style={{
                            background: isRed ? '#3a1a1a' : '#3a2a00',
                            border: `1px solid ${isRed ? '#b71c1c' : '#a16207'}`,
                            borderRadius:'8px', padding:'10px 12px', marginBottom:'6px',
                          }}>
                            <p style={{ color: isRed ? '#f44336' : '#fbbf24', fontSize:'12px', fontWeight:'bold', margin:'0 0 2px' }}>
                              {f.headline}
                            </p>
                            <p style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', margin:'0' }}>
                              {f.window_label}
                            </p>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  {/* Compact stat widgets — wrapped in .dashboard-grid
                      so they flow 1-col mobile / 2-up tablet / 3-up
                      desktop. The other 4 widgets below (by_property
                      BarChart, by_driver table with 6 columns, heatmap
                      7×6 grid, repeat_vehicles table) stay full-width —
                      they need horizontal room and would be cramped at
                      1/3 column width. */}
                  <div className="dashboard-grid" style={{ marginBottom:'12px' }}>
                    {/* ── WIDGET 1 — Status pipeline ── */}
                    <div style={cardStyle}>
                      <p style={widgetTitle}>Status pipeline</p>
                      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(80px, 1fr))', gap:'8px' }}>
                        {statusBuckets.map(b => (
                          <div key={b.k} style={{ background: b.bg, border: `1px solid ${b.c}`, borderRadius:'6px', padding:'10px 8px', textAlign:'center' }}>
                            <p style={{ color: b.c, fontSize:'20px', fontWeight:'bold', margin:'0', fontFamily:'Arial' }}>{b.val}</p>
                            <p style={{ color: b.c, fontSize:'9px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'4px 0 0' }}>{b.l}</p>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* ── WIDGET 2 — Ticket aging (open tickets only) ── */}
                    <div style={cardStyle}>
                      <p style={widgetTitle}>Ticket aging (open)</p>
                      {[
                        { k: 'd0_7',    l: '0–7 days',    c: '#4caf50' },
                        { k: 'd8_30',   l: '8–30 days',   c: '#fbbf24' },
                        { k: 'd30plus', l: 'Over 30 days', c: '#f44336' },
                      ].map(b => (
                        <div key={b.k} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'8px 0', borderBottom:'1px solid #1e2535' }}>
                          <span style={{ color: b.c, fontSize:'13px' }}>{b.l}</span>
                          <span style={{ color: b.c, fontSize:'16px', fontWeight:'bold', fontFamily:'Arial' }}>{d.ticket_aging?.[b.k] ?? 0}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* ── WIDGET 3 — Violations by property (recharts BarChart with overflow guards) ── */}
                  {d.by_property?.length > 0 && (
                    <div style={cardStyle}>
                      <p style={widgetTitle}>Violations by property</p>
                      {/* min-width:0 on the chart container is the recharts gotcha
                          at narrow widths — flex parents without min-width:0
                          let the SVG overflow. */}
                      <div style={{ width:'100%', minWidth:0, overflow:'hidden' }}>
                        <ResponsiveContainer width="100%" height={Math.max(120, d.by_property.length * 44)}>
                          <BarChart data={d.by_property} layout="vertical" margin={{ top:0, right:8, left:0, bottom:0 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" horizontal={false} />
                            <XAxis type="number" tick={{ fill:'#888', fontSize:10 }} axisLine={false} tickLine={false} allowDecimals={false} />
                            <YAxis type="category" dataKey="property" tick={{ fill:'#aaa', fontSize:10 }} axisLine={false} tickLine={false} width={80} />
                            <Tooltip contentStyle={{ background:'#1e2535', border:'1px solid #2a2f3d', borderRadius:'8px', fontSize:'11px' }} labelStyle={{ color:'#aaa' }} />
                            <Bar dataKey="violations" name="Violations" fill="#C9A227" radius={[0,4,4,0]} />
                            <Bar dataKey="tows"       name="Tows"       fill="#B71C1C" radius={[0,4,4,0]} />
                            <Bar dataKey="voids"      name="Voids"      fill="#555"    radius={[0,4,4,0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  )}

                  {/* ── WIDGET 4 — Driver activity (DRIFT-WATCH; no rank, no accuracy %) ── */}
                  {d.by_driver?.length > 0 && (
                    <div style={cardStyle}>
                      <p style={widgetTitle}>Driver activity (drift-watch)</p>
                      <p style={{ color:'#555', fontSize:'10px', margin:'-6px 0 10px', fontStyle:'italic' }}>
                        Volume + trend arrow only. No ranked accuracy score by design.
                      </p>
                      <div style={{ overflowX:'auto', width:'100%' }}>
                        <table style={{ width:'100%', borderCollapse:'collapse', fontSize:'12px' }}>
                          <thead>
                            <tr style={{ borderBottom:'1px solid #2a2f3d' }}>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'left',  padding:'8px 6px' }}>Driver</th>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right', padding:'8px 6px' }}>Violations</th>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right', padding:'8px 6px' }}>Tows</th>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right', padding:'8px 6px' }}>Voids</th>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right', padding:'8px 6px' }}>Disputes</th>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right', padding:'8px 6px' }}>Regens</th>
                            </tr>
                          </thead>
                          <tbody>
                            {d.by_driver.map((r: any, i: number) => (
                              <tr key={i} style={{ borderBottom: i === d.by_driver.length - 1 ? 'none' : '1px solid #1e2535' }}>
                                <td style={{ color:'white', padding:'8px 6px' }}>
                                  {r.driver}
                                  {trendBadge(r.trend)}
                                </td>
                                <td style={{ color:'#aaa',     padding:'8px 6px', textAlign:'right', fontFamily:'Arial' }}>{r.violations ?? 0}</td>
                                <td style={{ color:'#C9A227', padding:'8px 6px', textAlign:'right', fontFamily:'Arial' }}>{r.tows ?? 0}</td>
                                <td style={{ color:'#f44336', padding:'8px 6px', textAlign:'right', fontFamily:'Arial' }}>{r.voids ?? 0}</td>
                                <td style={{ color:'#ff9800', padding:'8px 6px', textAlign:'right', fontFamily:'Arial' }}>{r.disputes ?? 0}</td>
                                <td style={{ color:'#9c27b0', padding:'8px 6px', textAlign:'right', fontFamily:'Arial' }}>{r.regens ?? 0}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* ── WIDGET 5 — Peak times heatmap (7 days × 6 buckets) ── */}
                  <div style={cardStyle}>
                    <p style={widgetTitle}>Peak enforcement times</p>
                    <div style={{ overflowX:'auto', width:'100%' }}>
                      <div style={{ display:'grid', gridTemplateColumns:`60px repeat(6, minmax(0, 1fr))`, gap:'3px', minWidth:'360px' }}>
                        {/* Header row: bucket labels */}
                        <div></div>
                        {bucketLabels.map(b => (
                          <div key={b} style={{ color:'#888', fontSize:'9px', textAlign:'center', padding:'4px 2px', letterSpacing:'0.04em' }}>{b}</div>
                        ))}
                        {/* 7 day rows */}
                        {dayLabels.map((day, dow) => (
                          <React.Fragment key={day}>
                            <div style={{ color:'#aaa', fontSize:'11px', alignSelf:'center', padding:'4px' }}>{day}</div>
                            {bucketLabels.map((_, bucket) => {
                              const v = heatmapCells[`${dow}-${bucket}`] ?? 0
                              return (
                                <div key={bucket} title={`${day} ${bucketLabels[bucket]}: ${v}`}
                                  style={{ background: heatColor(v), border:'1px solid #1e2535', borderRadius:'3px', padding:'10px 0', textAlign:'center', fontSize:'10px', color: v > heatmapMax * 0.5 ? '#0f1117' : '#aaa', minWidth:0 }}>
                                  {v > 0 ? v : ''}
                                </div>
                              )
                            })}
                          </React.Fragment>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* ── WIDGET 6 — Repeat vehicles (plates with ≥3 in window) ── */}
                  {d.repeat_vehicles?.length > 0 && (
                    <div style={cardStyle}>
                      <p style={widgetTitle}>Repeat vehicles (≥3 in window)</p>
                      <div style={{ overflowX:'auto', width:'100%' }}>
                        <table style={{ width:'100%', borderCollapse:'collapse', fontSize:'12px' }}>
                          <thead>
                            <tr style={{ borderBottom:'1px solid #2a2f3d' }}>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'left',  padding:'8px 6px' }}>Plate</th>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'right', padding:'8px 6px' }}>Count</th>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'left',  padding:'8px 6px' }}>Latest status</th>
                              <th style={{ color:'#888', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.05em', textAlign:'left',  padding:'8px 6px' }}>Property</th>
                            </tr>
                          </thead>
                          <tbody>
                            {d.repeat_vehicles.map((r: any, i: number) => (
                              <tr key={i} style={{ borderBottom: i === d.repeat_vehicles.length - 1 ? 'none' : '1px solid #1e2535' }}>
                                <td style={{ color:'#f44336', padding:'8px 6px', fontFamily:'Courier New', fontWeight:'bold' }}>{r.plate}</td>
                                <td style={{ color:'white',   padding:'8px 6px', textAlign:'right', fontFamily:'Arial' }}>{r.count}</td>
                                <td style={{ color:'#aaa',    padding:'8px 6px' }}>{r.latest_status}</td>
                                <td style={{ color:'#aaa',    padding:'8px 6px' }}>{r.property}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )
        })()}

        {/* ── ANALYTICS ── */}
        {activeTab === 'analytics' && (
          <div>
            {/* Date range filter */}
            <div style={{ display:'flex', gap:'4px', background:'#1e2535', borderRadius:'8px', padding:'3px', marginBottom:'16px' }}>
              {[{k:'30d',l:'30d'},{k:'3mo',l:'3 mo'},{k:'6mo',l:'6 mo'},{k:'1yr',l:'1 yr'}].map(r => (
                <button key={r.k} onClick={() => setAnalyticsRange(r.k)}
                  style={{ flex:1, padding:'8px', border:'none', borderRadius:'6px', cursor:'pointer', fontWeight:'bold', fontSize:'12px', fontFamily:'Arial', background:analyticsRange === r.k ? '#C9A227' : 'transparent', color:analyticsRange === r.k ? '#0f1117' : '#888' }}>
                  {r.l}
                </button>
              ))}
            </div>

            {!analyticsLoaded ? (
              <p style={{ color:'#555', textAlign:'center', padding:'40px' }}>Loading analytics...</p>
            ) : !caAnalytics ? (
              <p style={{ color:'#555', textAlign:'center', padding:'40px' }}>No data available.</p>
            ) : (
              <>
                {/* Metric cards */}
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:'10px', marginBottom:'14px' }}>
                  {[
                    { label:'Total Violations', val:caAnalytics.totalViolations, sub:'in period', subColor:'#555' },
                    { label:'Avg Tow Rate', val:`${caAnalytics.avgTowRate}%`, sub:'towed per violation', subColor:'#555', valColor: caAnalytics.avgTowRate > 30 ? '#E24B4A' : '#C9A227' },
                    // passCount is null when the read could not be confirmed
                    // complete; the trend chart's pass series is empty in that
                    // case too, so both say "unavailable" rather than "fewer".
                    { label:'Visitor Passes',
                      val: caAnalytics.passCount === null ? '—' : caAnalytics.passCount,
                      sub: caAnalytics.passCount === null ? 'could not be read in full' : 'issued in period',
                      subColor:'#555' },
                    // B210 (2026-06-24): Pending Disputes insights chip removed (dispute flow retired)
                  ].map((c, i) => (
                    <div key={i} style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px' }}>
                      <p style={{ color:'#aaa', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 4px' }}>{c.label}</p>
                      <p style={{ color:(c as any).valColor || 'white', fontSize:'26px', fontWeight:'bold', margin:'0', fontFamily:'Arial' }}>{c.val}</p>
                      <p style={{ color:c.subColor, fontSize:'11px', margin:'4px 0 0' }}>{c.sub}</p>
                    </div>
                  ))}
                </div>

                {/* Violations by property */}
                {caAnalytics.propertyChartData.length > 0 && (
                  <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'14px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 12px' }}>Violations by Property</p>
                    <ResponsiveContainer width="100%" height={Math.max(120, caAnalytics.propertyChartData.length * 44)}>
                      <BarChart data={caAnalytics.propertyChartData} layout="vertical" margin={{ top:0, right:8, left:0, bottom:0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" horizontal={false} />
                        <XAxis type="number" tick={{ fill:'#888', fontSize:10 }} axisLine={false} tickLine={false} allowDecimals={false} />
                        <YAxis type="category" dataKey="name" tick={{ fill:'#aaa', fontSize:10 }} axisLine={false} tickLine={false} width={100} />
                        <Tooltip contentStyle={{ background:'#1e2535', border:'1px solid #2a2f3d', borderRadius:'8px', fontSize:'11px' }} labelStyle={{ color:'#aaa' }} />
                        <Bar dataKey="violations" name="Violations" fill="#C9A227" radius={[0,4,4,0]} />
                        <Bar dataKey="tows" name="Tows" fill="#B71C1C" radius={[0,4,4,0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}

                {/* Violations + passes trend */}
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'14px' }}>
                  <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 6px' }}>Violations &amp; Visitor Passes Trend</p>
                  <div style={{ display:'flex', gap:'16px', marginBottom:'10px' }}>
                    <span style={{ color:'#C9A227', fontSize:'10px' }}>— Violations</span>
                    <span style={{ color:'#1565C0', fontSize:'10px' }}>- - Visitor Passes</span>
                  </div>
                  <ResponsiveContainer width="100%" height={170}>
                    <LineChart data={caAnalytics.trendData} margin={{ top:4, right:4, left:-20, bottom:0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" />
                      <XAxis dataKey="month" tick={{ fill:'#888', fontSize:10 }} axisLine={false} tickLine={false} />
                      <YAxis tick={{ fill:'#888', fontSize:10 }} axisLine={false} tickLine={false} allowDecimals={false} />
                      <Tooltip contentStyle={{ background:'#1e2535', border:'1px solid #2a2f3d', borderRadius:'8px', fontSize:'11px' }} labelStyle={{ color:'#aaa' }} />
                      <Line type="monotone" dataKey="violations" stroke="#C9A227" strokeWidth={2} dot={{ fill:'#C9A227', strokeWidth:0, r:3 }} activeDot={{ r:5 }} name="Violations" />
                      <Line type="monotone" dataKey="passes" stroke="#1565C0" strokeWidth={2} strokeDasharray="5 3" dot={{ fill:'#1565C0', strokeWidth:0, r:3 }} activeDot={{ r:5 }} name="Visitor Passes" />
                    </LineChart>
                  </ResponsiveContainer>
                </div>

                {/* Top violation types */}
                {caAnalytics.typeChartData.length > 0 && (
                  <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'14px' }}>
                    <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 12px' }}>Top Violation Types</p>
                    <ResponsiveContainer width="100%" height={Math.max(100, caAnalytics.typeChartData.length * 40)}>
                      <BarChart data={caAnalytics.typeChartData} layout="vertical" margin={{ top:0, right:8, left:0, bottom:0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.05)" horizontal={false} />
                        <XAxis type="number" tick={{ fill:'#888', fontSize:10 }} axisLine={false} tickLine={false} allowDecimals={false} />
                        <YAxis type="category" dataKey="name" tick={{ fill:'#aaa', fontSize:10 }} axisLine={false} tickLine={false} width={130} />
                        <Tooltip contentStyle={{ background:'#1e2535', border:'1px solid #2a2f3d', borderRadius:'8px', fontSize:'11px' }} labelStyle={{ color:'#aaa' }} itemStyle={{ color:'#C9A227' }} />
                        <Bar dataKey="count" name="Count" fill="#C9A227" radius={[0,4,4,0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                )}

                {/* Insights panel */}
                <div style={{ background:'#1a1f2e', border:'1px solid rgba(201,162,39,0.2)', borderRadius:'10px', padding:'14px' }}>
                  <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.06em', margin:'0 0 10px' }}>Actionable Insights</p>
                  {caAnalytics.insights.map((insight: string, i: number) => (
                    <p key={i} style={{ color:'#aaa', fontSize:'13px', margin:'0 0 8px', lineHeight:'1.6', paddingBottom: i < caAnalytics.insights.length - 1 ? '8px' : '0', borderBottom: i < caAnalytics.insights.length - 1 ? '1px solid #2a2f3d' : 'none' }}>{insight}</p>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* ── PLAN STRIP (CA CRM Slice 1) — surfaces inside Overview when
              CA_CRM_REDESIGN is on (per v4 IA: Overview = stat tiles +
              Plan strip inline at top). Legacy 'plan' tab render preserved
              behind !CA_CRM_REDESIGN below. */}
        {activeTab === 'overview' && CA_CRM_REDESIGN && (() => {
          const ctx = getCompanyContext()
          const tierKey = String(ctx.tier || 'legacy')
          const tierTypeKey = (ctx.tier_type === 'pm' ? 'property_management' : ctx.tier_type) as 'enforcement' | 'property_management'
          const isPM = tierTypeKey === 'property_management'
          const propertyCount = properties.length

          // ── Plan label — 2026-10-09 ────────────────────────────
          //
          // Was: `${trackLabel} · Legacy` for legacy subscribers, so an
          // Operator Pro customer opened their own portal and read
          // "Enforcement · Legacy" — our internal tier key, on the page
          // they bought from. `legacy` is the backend key for BOTH Pro
          // plans, which is why the tier alone could never name it;
          // tokenFor() resolves the (track, tier) PAIR.
          //
          // The BARE label, not displayName(): that appends
          // "(formerly Legacy)" while FORMERLY_LABELS_ON is true, which
          // belongs on acquisition pages where the old printed name
          // needs bridging — not inside the portal of a customer who
          // already bought.
          const planToken = tokenFor(tierTypeKey, tierKey)
          // 🔴 NEVER a raw tier key. An unmapped (track, tier) falls
          // back to the TRACK, which is true but vague, rather than
          // printing `legacy` or `pm_only` at a paying customer. The
          // gate asserts no tier key can reach the screen.
          const trackLabel = isPM ? 'Property Management' : 'Enforcement'
          const planLabel = planToken ? PLANS[planToken].label : trackLabel

          // ── Tailored rate, keyed on the DEAL and not on the tier ──
          //
          // A1's negotiated rate is $325 flat with $0 per property. A
          // self-serve Operator Pro pays $299 + $20. Both carry
          // tier='legacy', so the tier CANNOT tell them apart — keying
          // "Tailored rate" on it showed the negotiated wording to every
          // Pro subscriber and would have shown published prices to A1,
          // which is not merely untidy but wrong.
          //
          // proposal_codes_summary is the discriminator: a view filtered
          // to status='redeemed' AND the caller's own company, with
          // pricing columns deliberately excluded. A row means a
          // negotiated deal.
          const hasNegotiatedDeal = negotiatedDeal === true

          // 2026-09-04 — pm_starter renders differently (flat + per-permit
          // meter, no per-property line). Source the permit allowance
          // from OFFERINGS so the CA portal card matches the marketing
          // page a customer just paid from — one source of truth.
          const offering = OFFERINGS.find(o => o.slug === tierKey)
          const isPmStarter = tierKey === 'pm_starter'

          // Entitlements — driven by TIER_CONFIG; expandable "What's included".
          const tierCfg = TIER_CONFIG[tierTypeKey]?.[tierKey]

          return (
            <div style={{ display:'flex', flexDirection:'column', gap:'14px' }}>
              {/* Plan label header */}
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'12px', padding:'18px 20px' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', gap:'14px', flexWrap:'wrap' }}>
                  <div>
                    <p style={{ color:'#C9A227', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.1em', fontWeight:'bold', margin:'0 0 6px' }}>Your plan</p>
                    <h2 style={{ color:'white', fontSize:'22px', margin:'0', fontWeight:'bold' }}>{planLabel}</h2>
                    {/* ── 2026-10-09 — NO PRICE NUMBERS HERE ──────────────
                        Every figure on this card came from TIER_PRICING,
                        a hardcoded map whose `legacy` entry still reads
                        { base: 199, perProperty: 0 }. The same map put
                        "$199.00" on /signup for a plan Stripe billed at
                        $339 (fixed 2026-10-02). It was correct here only
                        by accident: the isLegacy branch short-circuited
                        before the arithmetic ran.

                        The right source is the stripe_prices projection
                        behind /api/signup/quote — but pricing this card
                        from it needs the billing CYCLE, and the cycle is
                        not stored anywhere: `companies` has
                        current_period_end and cancel_at_period_end, no
                        interval, and it lives only on the Stripe
                        subscription. Persisting it is its own commit.

                        Until then the card names the plan and points at
                        the billing portal, which always shows the real
                        amount. Showing nothing beats showing a number we
                        cannot source. */}
                    {hasNegotiatedDeal ? (
                      /* A negotiated deal is never priced from the
                         published catalog. A1's rate is $325 flat with
                         $0 per property; the list price for the same
                         tier is $299 + $20. */
                      <p style={{ color:'#aaa', fontSize:'13px', margin:'6px 0 0' }}>Tailored rate — see your billing portal for the current amount.</p>
                    ) : planCardQuote.quote ? (
                      <p style={{ color:'#aaa', fontSize:'13px', margin:'6px 0 0' }}>
                        <b style={{ color:'#C9A227' }}>{formatUsd(planCardQuote.quote.total_cents)}</b>
                        {billingInterval === 'annual' ? '/year' : '/month'}
                        {' · '}{describeQuote(planCardQuote.quote.lines)}
                        {isPmStarter && offering?.permitAllowance
                          ? ` · first ${offering.permitAllowance.includedUpTo} approved permits each month included`
                          : ''}
                        <span style={{ color:'#555', fontSize:'11px', marginLeft:'6px' }}>* plus applicable taxes</span>
                      </p>
                    ) : (
                      /* 🔴 No price rather than a guessed one. Reached
                         when the cycle is unknown, the quote is still
                         loading, or the quote endpoint refused — and a
                         refusal is deliberate there too: it 503s on a
                         short catalog rather than quoting a partial
                         basket. Every one of those states means "we
                         cannot source a figure", and the $199-for-$339
                         defect is what showing one anyway looks like. */
                      <p style={{ color:'#aaa', fontSize:'13px', margin:'6px 0 0' }}>
                        {propertyCount} {propertyCount === 1 ? 'property' : 'properties'}
                        {isPmStarter && offering?.permitAllowance
                          ? ` · first ${offering.permitAllowance.includedUpTo} approved permits each month included`
                          : ''}
                        {' · '}
                        <span style={{ color:'#777' }}>
                          {planCardQuote.loading ? 'loading your current amount…' : 'see your billing portal for the current amount'}
                        </span>
                      </p>
                    )}
                  </div>
                  <button onClick={openBillingPortal} disabled={portalLoading}
                    style={{ padding:'10px 16px', background: portalLoading ? '#2a2f3d' : '#C9A227', color: portalLoading ? '#555' : '#0f1117', fontWeight:'bold', fontSize:'12px', border:'none', borderRadius:'8px', cursor: portalLoading ? 'not-allowed' : 'pointer', fontFamily:'Arial', whiteSpace:'nowrap' }}>
                    {portalLoading ? 'Opening Stripe portal…' : 'Manage billing in Stripe →'}
                  </button>
                </div>
              </div>

              {/* 3-tile stat strip: properties · permits (PM only) · all-property QR */}
              <div style={{ display:'grid', gridTemplateColumns:'repeat(3, 1fr)', gap:'10px' }}>
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px' }}>
                  <div style={{ color:'#C9A227', fontSize:'22px', fontWeight:800, lineHeight:1 }}>{propertyCount}</div>
                  <div style={{ color:'#aaa', fontSize:'11.5px', marginTop:'5px' }}>Properties</div>
                </div>
                {/* 🔴 2026-09-04 (Mateo Sep 4 Commit 0.5) — permit tile
                    now shows active count against allowance for tiers
                    that have one (pm_starter's 500-included shape).
                    Allowance sourced from OFFERINGS (same as plan card
                    at L8586) — no hardcoded 500. Amber past 90% of
                    allowance as a heads-up signal.
                    ⚠ LABEL DISCIPLINE: this is the CURRENT ACTIVE DB
                    count, NOT the billed-cycle-peak quantity. syncOnAdd
                    ratchets billed quantity UP during the cycle and
                    reconcileAtRenewal (invoice.payment_succeeded) trims
                    it down at renewal, so mid-cycle deactivations show
                    here immediately but don't affect the current cycle's
                    bill until renewal. Explicit "active" wording chosen
                    to avoid a repeat of the pricing-page 90/95/99 promise
                    class — labels a real number honestly rather than
                    implying an invoice amount. Billed-quantity read
                    would require exposing snapshotSubscription via a
                    CA-facing API — not shipped; would be a separate
                    commit if we later want the "X billed / Y active"
                    dual-value form. */}
                {(() => {
                  const allowance = offering?.permitAllowance?.includedUpTo
                  const overAllowance = typeof allowance === 'number' && approvedPermitCount >= allowance
                  const nearAllowance = typeof allowance === 'number' && !overAllowance && approvedPermitCount >= allowance * 0.9
                  const numberColor = !isPM ? '#555'
                                    : overAllowance ? '#f4a027'
                                    : nearAllowance ? '#f4a027'
                                    : '#C9A227'
                  const subtitle = isPM && typeof allowance === 'number'
                    ? `Approved permits of ${allowance} included`
                    : isPM
                    ? 'Approved permits'
                    : 'Approved permits'
                  const meterNote = isPM && typeof allowance !== 'number'
                    ? <span style={{ color:'#555', fontSize:'10.5px' }}>· metered</span>
                    : null
                  return (
                    <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px' }}>
                      <div style={{ color: numberColor, fontSize:'22px', fontWeight:800, lineHeight:1 }}>
                        {isPM ? approvedPermitCount : '—'}
                      </div>
                      <div style={{ color:'#aaa', fontSize:'11.5px', marginTop:'5px' }}>
                        {subtitle} {meterNote}
                      </div>
                    </div>
                  )
                })()}
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', display:'flex', flexDirection:'column', gap:'6px', justifyContent:'space-between' }}>
                  <div style={{ color:'#aaa', fontSize:'11.5px' }}>QR signs</div>
                  <button onClick={printAllPropertyQRSigns} disabled={propertyCount === 0}
                    style={{ padding:'8px 12px', background: propertyCount === 0 ? '#2a2f3d' : '#1e2535', color: propertyCount === 0 ? '#555' : '#C9A227', border:`1px solid ${propertyCount === 0 ? '#3a4055' : '#C9A227'}`, borderRadius:'6px', cursor: propertyCount === 0 ? 'not-allowed' : 'pointer', fontSize:'12px', fontWeight:'bold', fontFamily:'Arial' }}
                    title="Prints one sign per property (N signs — one QR per lot).">
                    All-property QR ↓
                  </button>
                  {/* Round 3 Item 1 — Multi-property QR re-homed from the
                      old QR Codes tab. One code = every property. Visitor
                      scans it and picks the lot they're visiting.
                      Reads from the always-mounted hidden #qr-company at
                      the end of main render, so it prints from any tab. */}
                  <button onClick={() => printQRSign({
                    canvasId: 'qr-company',
                    title: role?.company || '',
                    subtitle: 'Select your property after scanning',
                    kind: 'visitor',
                    url: `${BASE_URL}/visitor-select?company=${encodeURIComponent(role?.company || '')}`,
                    company: role?.company,
                  })}
                    style={{ padding:'8px 12px', background:'#1e2535', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'6px', cursor:'pointer', fontSize:'12px', fontWeight:'bold', fontFamily:'Arial' }}
                    title="Prints ONE sign — visitor scans and picks which property. Cheaper for tow-op signage.">
                    Multi-property QR ↓
                  </button>
                </div>
              </div>

              {/* "What's included" expandable */}
              <details style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px 18px' }}>
                <summary style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold', cursor:'pointer', textTransform:'uppercase', letterSpacing:'0.06em' }}>
                  What&apos;s included
                </summary>
                <div style={{ marginTop:'12px', display:'grid', gridTemplateColumns:'1fr 1fr', gap:'6px 16px', fontSize:'12px', color:'#aaa' }}>
                  {(() => {
                    // Display-label overrides for flag keys where the
                    // auto-titlecase transform leaks an internal / branded
                    // name (Towbook), mangles an acronym (Csv/Ai/Api), or
                    // needs punctuation. Key = flag string value from
                    // feature-flags.ts. Missing key = fall through to
                    // auto-titlecase (harmless for well-named flags).
                    const LABEL_OVERRIDES: Record<string, string> = {
                      towbook_csv_export: 'Tow Records CSV Export',
                      csv_export_basic: 'Basic CSV Export',
                      ai_plate_scanning: 'AI Plate Scanning',
                      api_access_read_only: 'API Access (Read-Only)',
                      findmytowedcar_links: 'FindMyTowedCar Links',
                    }
                    return tierCfg && Object.entries(tierCfg).map(([flag, val]) => {
                      const on = val === true || (typeof val === 'number' && val !== 0)
                      if (!on && typeof val !== 'number') return null
                      const flagKey = String(flag)
                      const label = LABEL_OVERRIDES[flagKey]
                        ?? flagKey.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
                      const display = typeof val === 'number'
                        ? (val === -1 ? 'unlimited' : String(val))
                        : ''
                      return (
                        <div key={flag} style={{ display:'flex', justifyContent:'space-between', gap:'8px' }}>
                          <span>{label}</span>
                          <span style={{ color:'#C9A227' }}>{display || '✓'}</span>
                        </div>
                      )
                    })
                  })()}
                </div>
              </details>

              {/* Retain the Custom-overrides advisory chip */}
              {ctx.proposal_code?.feature_overrides && Object.keys(ctx.proposal_code.feature_overrides).length > 0 && (
                <div style={{ background:'#1a1400', border:'1px solid rgba(201,162,39,0.3)', borderRadius:'10px', padding:'11px 14px' }}>
                  <p style={{ color:'#C9A227', fontSize:'11.5px', margin:'0' }}>
                    ⚙ Custom proposal-code overrides active. Some limits/features above reflect those overrides.
                  </p>
                </div>
              )}
            </div>
          )
        })()}

        {/* ── PLAN (Phase 2a) — LEGACY TAB, kept behind !CA_CRM_REDESIGN for rollback ── */}
        {/* ☠☠☠ DEAD BRANCH — CA_CRM_REDESIGN is true (page.tsx:73), so NOTHING BELOW THIS LINE UNTIL THE BLOCK CLOSES WILL EVER RENDER. It is a near-duplicate of a live block: grep hits land in both and nothing in the toolchain objects — tsc passes, build passes, deploy succeeds, feature absent. Two were lost here in two days (09-16 assign-drivers panel, 09-17 Plate Activity tab). New work goes in the CA_CRM_REDESIGN branch, or better, in a render function called from BOTH. Run `npx tsx scripts/check-dead-branch-additions.ts` before committing. docs/backlog/ca-crm-redesign-dead-branch-2026-09-17.md ☠☠☠ */}
        {activeTab === 'plan' && !CA_CRM_REDESIGN && (() => {
          // B140 Item 2 — empty-localStorage detection. getCompanyContext()
          // returns a 'legacy'/'enforcement' fallback when localStorage
          // keys are missing (deliberate — refactoring that fallback is
          // [[project-b77-tier-fallback-source-of-truth-refactor]] scope).
          // Without this check, the Plan tab would surface a misleading
          // "Current Plan: Legacy" for any customer whose bootstrap
          // hasn't fired. After B140 Item 1, this should only trigger
          // in genuine edge cases (browser localStorage cleared, race
          // condition, etc.) — the CTA gives the user a one-click
          // recovery path via /login re-bootstrap.
          const hasBootstrappedTier = typeof window !== 'undefined' && !!localStorage.getItem('company_tier')
          if (!hasBootstrappedTier) {
            return (
              <div>
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'24px', textAlign:'center' }}>
                  <p style={{ color:'#aaa', fontSize:'13px', margin:'0 0 14px' }}>Loading your plan info…</p>
                  <button onClick={() => { window.location.href = '/login' }}
                    style={{ padding:'10px 18px', background:'transparent', color:'#C9A227', border:'1px solid #C9A227', borderRadius:'8px', fontSize:'12px', fontWeight:'bold' as const, cursor:'pointer' }}>
                    Refresh account info
                  </button>
                </div>
              </div>
            )
          }

          const ctx = getCompanyContext()
          // B140 Item 3 — use canonical TIER_DISPLAY_NAME mapping from
          // tier-config (closes the drift surface where the prior inline
          // map missed B89 Part 1's 'premium' tier addition).
          const tierTypeKey = ((ctx.tier_type as string) || 'enforcement') as TierType
          // 🔴 2026-10-09 — was `TIER_DISPLAY_NAME[...] || String(ctx.tier)`,
          // which rendered "Legacy" for both Pro plans and, for anything
          // unmapped, printed the RAW TIER KEY at a paying customer. Same
          // tokenFor() pair lookup as the plan card; the fallback is the
          // track, never the key.
          const tierLabelToken = tokenFor(tierTypeKey, String(ctx.tier))
          const tierLabel = tierLabelToken
            ? PLANS[tierLabelToken].label
            : (tierTypeKey === 'property_management' ? 'Property Management' : 'Enforcement')
          const isEnf = ctx.tier_type === 'enforcement'
          const isPM = ctx.tier_type === 'property_management'

          const propLimit = getLimit(FEATURE_FLAGS.MAX_PROPERTIES, ctx)
          const propCount = properties.filter(p => p.is_active).length
          const drvLimit = getLimit(FEATURE_FLAGS.MAX_DRIVERS, ctx)
          const drvCount = companyDrivers.filter(d => d.is_active).length

          const fmtLimit = (n: number) => n < 0 ? 'unlimited' : String(n)
          const pct = (count: number, limit: number) => limit <= 0 ? 0 : Math.min(100, Math.round((count / limit) * 100))
          const barColor = (count: number, limit: number) => {
            if (limit < 0) return '#4caf50'
            const p = pct(count, limit)
            if (p >= 100) return '#f44336'
            if (p >= 80) return '#f59e0b'
            return '#4caf50'
          }

          const propUpgrade = getUpgradePrompt(FEATURE_FLAGS.MAX_PROPERTIES, ctx.tier, ctx.tier_type)
          const drvUpgrade = getUpgradePrompt(FEATURE_FLAGS.MAX_DRIVERS, ctx.tier, ctx.tier_type)

          // B57+B58: rows display only features that exist today. AI chatbot text/avatar,
          // live chat, white-glove onboarding, and driver performance reports were removed
          // because they aren't built. When real replacement features ship (AI-powered
          // docs search, video tutorial library, etc.), add their rows at that time —
          // never as forward-looking placeholders.
          const FEATURE_SUMMARY: { flag: string; label: string; tracks: string }[] = [
            { flag: FEATURE_FLAGS.LEASING_AGENT_ROLE, label: 'Leasing Agent role', tracks: 'both' },
            { flag: FEATURE_FLAGS.ADVANCED_ANALYTICS, label: 'Advanced Analytics tab', tracks: 'both' },
            { flag: FEATURE_FLAGS.TOWBOOK_CSV_EXPORT, label: 'Tow records CSV export', tracks: 'enf' },
            { flag: FEATURE_FLAGS.API_ACCESS_READ_ONLY, label: 'Read-only API access', tracks: 'enf' },
            { flag: FEATURE_FLAGS.PRIORITY_SUPPORT, label: 'Priority support', tracks: 'both' },
          ]
          const visibleFeatures = FEATURE_SUMMARY.filter(row =>
            row.tracks === 'both' || (row.tracks === 'enf' && isEnf) || (row.tracks === 'pm' && isPM)
          )

          const videoMaxSec = Number(getLimit(FEATURE_FLAGS.VIDEO_MAX_DURATION_SECONDS, ctx))
          const photoCap = Number(getLimit(FEATURE_FLAGS.MAX_PHOTOS_PER_VIOLATION, ctx))
          // B149: passMonthly + passDuration deliberately NOT read — the
          // tier-level visitor-pass limits they reference were display-
          // only (never enforced at pass-create sites). Plan tab no
          // longer advertises them.
          const hasOverride = ctx.proposal_code?.feature_overrides
            && Object.keys(ctx.proposal_code.feature_overrides).length > 0

          return (
            <div>
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'16px', marginBottom:'14px' }}>
                <p style={{ color:'#555', fontSize:'10px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 4px' }}>Current Plan</p>
                <p style={{ color:'#C9A227', fontWeight:'bold', fontSize:'22px', margin:0 }}>{tierLabel}</p>
                <p style={{ color:'#aaa', fontSize:'12px', margin:'4px 0 0' }}>
                  {ctx.tier_type === 'property_management' ? 'Property Management track' : 'Enforcement track'}
                </p>
                {hasOverride && (
                  <p style={{ color:'#f59e0b', fontSize:'11px', margin:'8px 0 0' }}>
                    ⚙ Custom proposal-code overrides active. Some limits/features below reflect those overrides.
                  </p>
                )}
              </div>

              {/* Properties */}
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'10px' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'8px' }}>
                  <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:0 }}>Properties</p>
                  <p style={{ color:'#aaa', fontSize:'12px', margin:0 }}>{propCount} of {fmtLimit(propLimit)}</p>
                </div>
                <div style={{ height:'6px', background:'#0f1117', borderRadius:'3px', overflow:'hidden' }}>
                  <div style={{ height:'100%', width: `${pct(propCount, propLimit)}%`, background: barColor(propCount, propLimit), transition:'width 0.3s' }} />
                </div>
                {propUpgrade && propLimit > 0 && propCount >= propLimit && (
                  <p style={{ color:'#f59e0b', fontSize:'11px', margin:'8px 0 0' }}>{propUpgrade.message}</p>
                )}
              </div>

              {/* Drivers — enforcement track only */}
              {isEnf && (
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'10px' }}>
                  <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'8px' }}>
                    <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:0 }}>Drivers</p>
                    <p style={{ color:'#aaa', fontSize:'12px', margin:0 }}>{drvCount} of {fmtLimit(drvLimit)}</p>
                  </div>
                  <div style={{ height:'6px', background:'#0f1117', borderRadius:'3px', overflow:'hidden' }}>
                    <div style={{ height:'100%', width: `${pct(drvCount, drvLimit)}%`, background: barColor(drvCount, drvLimit), transition:'width 0.3s' }} />
                  </div>
                  {planLoading && (
                    <p style={{ color:'#555', fontSize:'10px', margin:'6px 0 0', fontStyle:'italic' }}>Loading…</p>
                  )}
                  {drvUpgrade && drvLimit > 0 && drvCount >= drvLimit && (
                    <p style={{ color:'#f59e0b', fontSize:'11px', margin:'8px 0 0' }}>{drvUpgrade.message}</p>
                  )}
                </div>
              )}

              {/* Visitor pass usage per property — PM track only.
                  B149 honest-DOWN: the tier-level MAX_VISITOR_PASSES_PER_
                  PROPERTY_MONTH + MAX_VISITOR_PASS_DURATION_HOURS limits
                  shown here historically (Cap: X/mo · Max Yh/pass + %
                  progress bars) were DISPLAY-ONLY — never enforced at any
                  pass-create site. Removed to stop advertising a cap we
                  don't enforce. Per-property usage count is real and
                  preserved (sourced from visitorPassesThisMonth). Actual
                  enforcement happens via properties.visitor_pass_limit
                  (per-property per-plate annual cap, manager-set, gated
                  by enforce_visitor_pass_limit trigger) — different
                  concept, not advertised here. */}
              {isPM && (
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'10px' }}>
                  <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:'0 0 8px' }}>Visitor Passes</p>
                  {/* Calendar-month usage per property; resets 00:00 on the 1st */}
                  {properties.length === 0 ? (
                    <p style={{ color:'#555', fontSize:'11px', margin:'8px 0 0', fontStyle:'italic' }}>No properties to report on.</p>
                  ) : (
                    <div style={{ marginTop:'4px' }}>
                      {properties.map(prop => {
                        const used = visitorPassesThisMonth === null ? null : (visitorPassesThisMonth[prop.name] ?? 0)
                        return (
                          <div key={prop.id || prop.name} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:'6px' }}>
                            <span style={{ color:'#aaa', fontSize:'11px' }}>{prop.name}</span>
                            <span style={{ color:'#aaa', fontSize:'11px' }}>{used === null ? 'not available' : `${used} this month`}</span>
                          </div>
                        )
                      })}
                      {planLoading && (
                        <p style={{ color:'#555', fontSize:'10px', margin:'4px 0 0', fontStyle:'italic' }}>Refreshing…</p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Video duration (enforcement) */}
              {isEnf && (
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'10px' }}>
                  <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                    <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:0 }}>Video upload cap</p>
                    <p style={{ color:'#aaa', fontSize:'12px', margin:0 }}>{videoMaxSec > 0 ? `${videoMaxSec}s max` : 'disabled'}</p>
                  </div>
                </div>
              )}

              {/* B42: Photos per violation (enforcement) */}
              {isEnf && (
                <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px', marginBottom:'10px' }}>
                  <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                    <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:0 }}>Photos per violation</p>
                    <p style={{ color:'#aaa', fontSize:'12px', margin:0 }}>{photoCap < 0 ? 'unlimited' : `${photoCap} max`}</p>
                  </div>
                </div>
              )}

              {/* Feature flag summary */}
              <div style={{ background:'#161b26', border:'1px solid #2a2f3d', borderRadius:'10px', padding:'14px' }}>
                <p style={{ color:'white', fontSize:'13px', fontWeight:'bold', margin:'0 0 10px' }}>Included Features</p>
                {visibleFeatures.map(row => {
                  const on = hasFeature(row.flag as any, ctx) === true
                  return (
                    <div key={row.flag} style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'6px 0', borderBottom:'1px solid #1e2535' }}>
                      <span style={{ color:'#aaa', fontSize:'12px' }}>{row.label}</span>
                      <span style={{ color: on ? '#4caf50' : '#555', fontSize:'12px', fontWeight: on ? 'bold' : 'normal' }}>
                        {on ? '✓ included' : '✗ upgrade required'}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )
        })()}

        {/* ── BILLING (B66.4) ── */}
        {activeTab === 'billing' && (
          <div style={{ background: '#161b26', border: '1px solid #2a2f3d', borderRadius: 12, padding: 24, marginTop: 16 }}>
            <h2 style={{ color: '#C9A227', fontSize: 18, fontWeight: 700, margin: '0 0 16px' }}>Billing</h2>

            {billingLoading && (
              <p style={{ color: '#888', fontSize: 13, margin: 0 }}>Loading…</p>
            )}

            {!billingLoading && billingData && !billingData.stripe_customer_id && (
              <div style={{ background: '#1e2535', border: '1px solid #3a4055', borderRadius: 8, padding: 16 }}>
                <p style={{ color: '#94a3b8', fontSize: 13, margin: '0 0 6px', lineHeight: 1.6 }}>
                  Your account is on a custom billing arrangement (no Stripe subscription).
                </p>
                <p style={{ color: '#64748b', fontSize: 12, margin: 0 }}>
                  Contact <a href="mailto:support@shieldmylot.com" style={{ color: '#C9A227', textDecoration: 'none' }}>support@shieldmylot.com</a> to update billing details.
                </p>
              </div>
            )}

            {!billingLoading && billingData && billingData.stripe_customer_id && (
              <>
                {/* Subscription summary */}
                <div style={{ background: '#1e2535', border: '1px solid #3a4055', borderRadius: 8, padding: 16, marginBottom: 16 }}>
                  <p style={{ color: '#888', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', margin: '0 0 10px', fontWeight: 700 }}>Subscription</p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 16, rowGap: 8, fontSize: 13 }}>
                    <span style={{ color: '#64748b' }}>Status:</span>
                    <span style={{ color: '#e2e8f0' }}>
                      {billingData.subscription_status
                        ? billingData.subscription_status.charAt(0).toUpperCase() + billingData.subscription_status.slice(1).replace('_', ' ')
                        : <span style={{ color: '#64748b' }}>(pending first sync)</span>}
                    </span>
                    <span style={{ color: '#64748b' }}>Next billing:</span>
                    <span style={{ color: '#e2e8f0' }}>
                      {billingData.current_period_end
                        ? formatDateLong(billingData.current_period_end)
                        : <span style={{ color: '#64748b' }}>—</span>}
                    </span>
                    <span style={{ color: '#64748b' }}>Cancel scheduled:</span>
                    <span style={{ color: billingData.cancel_at_period_end ? '#fbbf24' : '#e2e8f0' }}>
                      {billingData.cancel_at_period_end ? 'Yes — ends on next billing date' : 'No'}
                    </span>
                  </div>
                </div>

                {/* 2026-07-02 (per-screen polish #5) — billing-impact
                    quantities + delta since current cycle start. Cycle
                    boundary approximated from current_period_end minus
                    a monthly window (companies row doesn't store
                    current_period_start; adding a column would require
                    a webhook change). Copy is honest about the
                    approximation. Goal: no surprise-bill trap on the
                    Billing tab.
                    - Current active properties = source of the per-
                      property line item on the next invoice.
                    - (PM-Only) permits approved this cycle = sourced
                      from audit_logs APPROVE_VEHICLE events since
                      the cycle boundary; feeds the graduated per-
                      permit meter on the next invoice. */}
                {(() => {
                  const cycleEnd = billingData.current_period_end ? new Date(billingData.current_period_end) : null
                  const cycleStart = cycleEnd ? new Date(cycleEnd.getTime() - 30 * 24 * 60 * 60 * 1000) : null
                  const activeProps = properties.filter(p => p.is_active !== false).length
                  // 2026-09-04 (Mateo Sep 4 §4 structural split): "Is this a PM
      // subscriber?" branches key on tier_type, not on the specific
      // tier name. pm_starter is PM too and needs the same behavior.
      const ctxForPmCheck = getCompanyContext()
      const isPM = ctxForPmCheck.tier_type === 'property_management' || ctxForPmCheck.tier_type === 'pm'
      const isPmOnly = isPM   // legacy variable name kept for surrounding code readability; semantics widened
                  return (
                    <div style={{ background: '#1e2535', border: '1px solid #3a4055', borderRadius: 8, padding: 16, marginBottom: 16 }}>
                      <p style={{ color: '#888', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', margin: '0 0 4px', fontWeight: 700 }}>What impacts your next invoice</p>
                      <p style={{ color: '#64748b', fontSize: 11, margin: '0 0 12px' }}>
                        {cycleStart
                          ? `Since your cycle started (~${formatDateLong(cycleStart)})`
                          : 'This cycle'}
                      </p>
                      <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 16, rowGap: 8, fontSize: 13 }}>
                        <span style={{ color: '#64748b' }}>Active properties:</span>
                        <span style={{ color: '#e2e8f0' }}>{activeProps}</span>
                        {isPmOnly && (
                          <>
                            <span style={{ color: '#64748b' }}>Permits approved this cycle:</span>
                            <span style={{ color: '#64748b' }}>(check the Stripe portal for detail)</span>
                          </>
                        )}
                      </div>
                      <p style={{ color: '#64748b', fontSize: 11, margin: '10px 0 0', lineHeight: 1.5 }}>
                        Cycle boundary is approximate; open the Stripe portal below for exact cycle history and invoice detail.
                      </p>
                    </div>
                  )
                })()}

                {/* Manage Billing button */}
                <button onClick={openBillingPortal} disabled={portalLoading}
                  style={{
                    width: '100%', padding: '14px', fontWeight: 700, fontSize: 14,
                    background: portalLoading ? '#3a4055' : '#C9A227',
                    color: portalLoading ? '#888' : '#0f1117',
                    border: 'none', borderRadius: 10,
                    cursor: portalLoading ? 'not-allowed' : 'pointer',
                  }}>
                  {portalLoading ? 'Opening Stripe portal…' : 'Manage Billing'}
                </button>
                <p style={{ color: '#64748b', fontSize: 12, margin: '10px 0 0', lineHeight: 1.6 }}>
                  Update payment methods, view invoices, update billing address, cancel subscription. You&apos;ll be redirected to Stripe&apos;s secure portal and returned here when done.
                </p>
                {portalError && (
                  <div style={{ background: '#3a1a1a', border: '1px solid #b71c1c', borderRadius: 8, padding: '10px 14px', marginTop: 12 }}>
                    <p style={{ color: '#f44336', fontSize: 12, margin: 0 }}>{portalError}</p>
                  </div>
                )}

                {/* Billing address (read-only; edits via Portal) */}
                <div style={{ background: '#1e2535', border: '1px solid #3a4055', borderRadius: 8, padding: 16, marginTop: 16 }}>
                  <p style={{ color: '#888', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', margin: '0 0 10px', fontWeight: 700 }}>Billing Address</p>
                  {(billingData.address || billingData.billing_city || billingData.billing_state) ? (
                    <div style={{ color: '#e2e8f0', fontSize: 13, lineHeight: 1.6 }}>
                      {billingData.address && <div>{billingData.address}</div>}
                      <div>
                        {[billingData.billing_city, billingData.billing_state, billingData.billing_postal_code].filter(Boolean).join(', ')}
                      </div>
                      {billingData.billing_country && <div>{billingData.billing_country}</div>}
                    </div>
                  ) : (
                    <p style={{ color: '#64748b', fontSize: 13, margin: 0 }}>
                      No billing address on file. Add one via Manage Billing.
                    </p>
                  )}
                </div>
              </>
            )}
            {/* CA CRM Recovery — Company info panel folded into Billing
                when CA_CRM_REDESIGN is on (per Jose's placement lock).
                TDLR license # is company-identity metadata that fits
                billing/Stripe/tier alongside. Update via existing
                update_my_company_tdlr RPC. Only shown behind the flag. */}
            {CA_CRM_REDESIGN && (
              <div style={{ marginTop:'24px', paddingTop:'16px', borderTop:'1px solid #2a2f3d' }}>
                <p style={{ color:'#C9A227', fontSize:'12px', fontWeight:'bold', margin:'0 0 6px', textTransform:'uppercase', letterSpacing:'0.06em' }}>Company info</p>
                <p style={{ color:'#888', fontSize:'11.5px', margin:'0 0 12px', lineHeight:1.5 }}>
                  TDLR license number appears on tow tickets your team issues. Leave blank if not applicable.
                </p>
                {companyTdlrMsg && msgBox(companyTdlrMsg)}
                <label style={lbl}>TDLR License Number (optional)</label>
                <input value={companyTdlrInput} onChange={e => setCompanyTdlrInput(e.target.value)}
                  onFocus={async () => {
                    if (!companyTdlrLoaded && role?.company) {
                      const { data: c } = await supabase.from('companies').select('tdlr_license_number').ilike('name', role.company).maybeSingle()
                      setCompanyTdlrInput((c?.tdlr_license_number as string | null) || '')
                      setCompanyTdlrLoaded(true)
                    }
                  }}
                  placeholder="Texas tow-company license #" style={inp} />
                <button onClick={async () => {
                  setCompanyTdlrSaving(true); setCompanyTdlrMsg('')
                  const { data, error } = await supabase.rpc('update_my_company_tdlr', { p_tdlr: companyTdlrInput })
                  setCompanyTdlrSaving(false)
                  if (error) { setCompanyTdlrMsg('Error: ' + error.message); return }
                  const result = data as { ok?: boolean; tdlr_license_number?: string | null; error?: string }
                  if (!result?.ok) { setCompanyTdlrMsg('Error: ' + (result?.error || 'unknown')); return }
                  setCompanyTdlrInput(result.tdlr_license_number || '')
                  setCompanyTdlrMsg('Saved.')
                }} disabled={companyTdlrSaving}
                  style={{ marginTop:12, padding:'10px 16px', background: companyTdlrSaving ? '#2a2f3d' : '#C9A227',
                    color: companyTdlrSaving ? '#555' : '#0f1117', fontWeight:'bold', fontSize:'12px',
                    border:'none', borderRadius:'8px', cursor: companyTdlrSaving ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
                  {companyTdlrSaving ? 'Saving…' : 'Save'}
                </button>
              </div>
            )}
          </div>
        )}
        </>)}

        <div style={{ marginTop: 24 }}>
          <SupportContact role="company_admin" />
        </div>

        <div style={{ textAlign:'center', marginTop:'12px', paddingBottom:'20px' }}>
          <p style={{ color:'#2a2f3d', fontSize:'11px', margin:'0' }}>Powered by Alvarado Legacy Consulting LLC d/b/a ShieldMyLot™</p>
        </div>

      </div>

      {/* ── CAMERA MODAL ── */}
      {showCamera && (
        <div style={{ position:'fixed', inset:0, background:'#000', zIndex:9999, display:'flex', flexDirection:'column' }}>
          <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>

          <div style={{ position:'relative', flex:1, overflow:'hidden' }}>
            <video ref={videoRef} autoPlay playsInline muted
              style={{ width:'100%', height:'100%', objectFit:'cover' }} />

            <div style={{
              position:'absolute', top:'50%', left:'50%',
              transform:'translate(-50%, -50%)',
              width:'82%', maxWidth:'340px', height:'90px',
              border:'2px solid #C9A227', borderRadius:'8px',
              boxShadow:'0 0 0 9999px rgba(0,0,0,0.52)',
            }}>
              {[{top:'-2px',left:'-2px'},{top:'-2px',right:'-2px'},{bottom:'-2px',left:'-2px'},{bottom:'-2px',right:'-2px'}].map((pos,i) => (
                <div key={i} style={{ position:'absolute', width:'14px', height:'14px', border:'3px solid #C9A227', ...pos,
                  borderTop: pos.bottom !== undefined ? 'none' : '3px solid #C9A227',
                  borderBottom: pos.top !== undefined ? 'none' : '3px solid #C9A227',
                  borderLeft: pos.right !== undefined ? 'none' : '3px solid #C9A227',
                  borderRight: pos.left !== undefined ? 'none' : '3px solid #C9A227',
                }} />
              ))}
            </div>
          </div>

          <div style={{ padding:'20px 20px 32px', background:'#0f1117' }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'center', gap:'10px', marginBottom:'6px', minHeight:'28px' }}>
              {scanning && (
                <div style={{ width:'18px', height:'18px', border:'2px solid #2a2f3d', borderTop:'2px solid #C9A227', borderRadius:'50%', animation:'spin 0.8s linear infinite', flexShrink:0 }} />
              )}
              <p style={{ color: scanning ? '#C9A227' : '#aaa', fontSize:'13px', margin:0, fontWeight: scanning ? 'bold' : 'normal' }}>
                {scanStatus}
              </p>
            </div>
            {!scanning && (
              <p style={{ color:'#444', fontSize:'11px', textAlign:'center', margin:'0 0 16px', lineHeight:'1.6' }}>
                For best results: good lighting, hold steady, plate fills the targeting box
              </p>
            )}
            {scanning && <div style={{ height:'28px' }} />}
            <div style={{ display:'flex', gap:'10px' }}>
              <button onClick={closeCamera} disabled={scanning}
                style={{ flex:1, padding:'14px', background:'#1e2535', color:'#aaa', border:'1px solid #3a4055', borderRadius:'10px', cursor: scanning ? 'not-allowed' : 'pointer', fontSize:'14px', fontFamily:'Arial' }}>
                Cancel
              </button>
              <button onClick={captureAndScan} disabled={scanning}
                style={{ flex:2, padding:'14px', background: scanning ? '#555' : '#C9A227', color: scanning ? '#888' : '#0f1117', fontWeight:'bold', fontSize:'15px', border:'none', borderRadius:'10px', cursor: scanning ? 'not-allowed' : 'pointer', fontFamily:'Arial' }}>
                {scanning ? 'Reading...' : '📷 Capture'}
              </button>
            </div>
          </div>
        </div>
      )}
      {credentials && (
        <CredentialsModal email={credentials.email} password={credentials.password} onClose={() => setCredentials(null)} />
      )}
      <PostConfirmationEditModal
        open={editMediaViolationId != null}
        violationId={editMediaViolationId}
        userRole="company_admin"
        userEmail={role?.email || user?.email || ''}
        openCorrectionPanel={correctOnOpen}
        onClose={() => {
          setEditMediaViolationId(null)
          // Reset, or the NEXT Manage Media click would open the
          // correction form too.
          setCorrectOnOpen(false)
          // Refresh the violations list so a card whose only photo was just
          // removed re-renders with the updated v.photos / v.video_url state.
          // 2026-07-29 Activity scope fix: portfolio-wide refetch (see fetchViolations comment).
    fetchViolations((properties || []).map(p => p.name).filter(Boolean))
        }}
      />

      {/* Hide a photo (Jose 2026-12-20). CA-only, reason required. */}
      <PhotoHideDialog
        open={hidingPhoto != null}
        photo={hidingPhoto?.row ?? null}
        violationId={hidingPhoto?.violationId ?? 0}
        userEmail={role?.email || user?.email || ''}
        onCancel={() => setHidingPhoto(null)}
        onHidden={() => {
          setHidingPhoto(null)
          fetchViolations((properties || []).map(p => p.name).filter(Boolean))
        }}
      />

      {/* Observed-time correction (Jose 2026-12-20). CA-only. */}
      <ObservedTimeCorrectionDialog
        open={correctingObserved != null}
        violationId={correctingObserved?.id ?? 0}
        recordedAt={correctingObserved?.recorded_at ?? ''}
        observedAt={correctingObserved?.observed_at ?? null}
        userEmail={role?.email || user?.email || ''}
        onCancel={() => setCorrectingObserved(null)}
        onCorrected={() => {
          setCorrectingObserved(null)
          // Refetch rather than patching local state: the correction also
          // sets observed_at_corrected_at, which drives the marker, and a
          // local patch that set one without the other would show a
          // corrected time with no sign it had been corrected.
          fetchViolations((properties || []).map(p => p.name).filter(Boolean))
        }}
      />

      {/* ── Tow reference (A1, Nov 30). CA sets, updates and is the
             only role that sees the history. ───────────────────── */}
      {towRefFor !== null && (() => {
        const row = (violations || []).find(x => x.id === towRefFor)
        if (!row) return null
        return (
          <TowReferenceDialog
            violation={row}
            violationId={row.id}
            observedAt={row.observed_at as string | null}
            createdAt={row.created_at as string | null}
            canSeeHistory
            onClose={() => setTowRefFor(null)}
            onSaved={() => fetchViolations((properties || []).map(p => p.name).filter(Boolean))}
          />
        )
      })()}

      {/* B71: decline-and-proceed interstitial — symmetric to driver portal. */}
      {declineModal && (
        <DeclineReasonModal
          plate={plate}
          authorizedAsList={declineModal.authorizedAsList}
          onCancel={() => setDeclineModal(null)}
          onConfirm={(reason, note) => {
            setPendingDecline({ reason, note })
            setDeclineModal(null)
            setViolation(v => ({ ...v, property: selectedProperty?.name || '' }))
            setShowViolation(true)
          }}
        />
      )}

      {/* B165 — forced-upgrade modal. Opens at cap-hit moments (4 sites:
          saveProperty + togglePropertyActive + createDriver + toggleDriverActive).
          onSuccess retries the original add action that hit the cap. */}
      {tierUpgradeCtx && (
        <TierUpgradeModal
          ctx={tierUpgradeCtx}
          onClose={() => {
            setTierUpgradeCtx(null)
            setPendingTierUpgradeRetry(null)
          }}
          onSuccess={() => {
            const retry = pendingTierUpgradeRetry
            setTierUpgradeCtx(null)
            setPendingTierUpgradeRetry(null)
            if (retry) retry()
          }}
        />
      )}

      {/* Always-mounted hidden QR canvases for Bulk QR + Multi-property QR
          (Plan-strip buttons → printAllPropertyQRSigns / printQRSign({canvasId:'qr-company', ...})
          → reads canvas.toDataURL()). Hidden mount survives tab switches;
          ids are stable per-property and per-company. */}
      <div aria-hidden style={{ position:'absolute', width:0, height:0, overflow:'hidden', opacity:0, pointerEvents:'none' }}>
        {(properties || []).map((prop: any) => {
          const url = `${BASE_URL}/visitor?property=${encodeURIComponent(prop.name)}`
          return (
            <div key={`qr-bulk-${prop.id}`} id={`qr-bulk-${prop.id}`}>
              <QRCodeCanvas value={url} size={200} level="H" includeMargin={true} />
            </div>
          )
        })}
        {/* Company-level visitor-select QR — always mounted so the Plan-strip
            "Multi-property QR ↓" button can print from any tab. Route
            /visitor-select?company=… still resolves (verified). */}
        {role?.company && (
          <div id="qr-company">
            <QRCodeCanvas
              value={`${BASE_URL}/visitor-select?company=${encodeURIComponent(role.company)}`}
              size={200} level="H" includeMargin={true} />
          </div>
        )}
      </div>

      {/* 2026-08-20 house-rules arc Commit 4 fix (Aug 20 Mateo defect
          report: "View rules" click did nothing). Modal mounted at
          PAGE ROOT rather than inside any manageSection block.
          Original position was inside manageSection === 'spaces',
          which never renders when CA is on the properties tab —
          state set, JSX not in the tree, nothing appeared.

          🔴 KEEP AT PAGE ROOT. Do not nest inside any tab / section
          conditional. Modal must render regardless of which tab is
          active so the state → mount path never depends on the
          user's current view. This applies as a class rule (see
          also: designated-vehicle modal ergonomics, Aug 19 Finding B).

          Empty when caHouseRulesModalProperty is null (React
          renders nothing for {null}), so this position has zero
          visual cost when the modal is closed. */}
      {caHouseRulesModalProperty && (
        <div
          onClick={caCloseHouseRulesModal}
          style={{ position:'fixed', inset:0, background:'rgba(0,0,0,0.78)', zIndex:9999, display:'flex', alignItems:'flex-start', justifyContent:'center', padding:'20px', overflowY:'auto' }}
        >
          <div
            onClick={e => e.stopPropagation()}
            style={{ background:'#161b26', border:'1px solid #3b82f6', borderRadius:'14px', padding:'22px', maxWidth:'640px', width:'100%', maxHeight:'90vh', overflowY:'auto' }}
          >
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'flex-start', marginBottom:'14px', gap:'12px' }}>
              <div style={{ flex:1, minWidth:0 }}>
                <p style={{ color:'#3b82f6', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 4px', fontWeight:'bold' }}>House rules</p>
                <p style={{ color:'white', fontSize:'16px', margin:0, fontWeight:'bold' }}>{caHouseRulesModalProperty.name}</p>
              </div>
              <button
                onClick={caCloseHouseRulesModal}
                style={{ background:'transparent', color:'#888', border:'none', fontSize:'22px', cursor:'pointer', padding:'0 4px', lineHeight:1 }}
                aria-label="Close"
              >×</button>
            </div>

            {/* Current version — always the top-of-modal content.
                Uses shared renderer with metadata + heading so the
                CA sees the same treatment the resident does, plus
                version prominently. */}
            <div style={{ background:'#0f1117', border:'1px solid #2a2f3d', borderRadius:'8px', padding:'14px', marginBottom:'14px' }}>
              <div style={{ display:'flex', gap:'10px', alignItems:'baseline', marginBottom:'8px' }}>
                <p style={{ color:'white', fontWeight:'bold', fontSize:'13px', margin:0 }}>Current</p>
                {caHouseRulesModalProperty.house_rules_version > 0 && (
                  <span style={{ color:'#C9A227', fontSize:'11px', fontWeight:'bold' }}>v{caHouseRulesModalProperty.house_rules_version}</span>
                )}
              </div>
              {caHouseRulesModalProperty.house_rules_text ? (
                <HouseRulesRenderer
                  text={caHouseRulesModalProperty.house_rules_text}
                  effectiveDate={caHouseRulesModalProperty.house_rules_effective_date}
                  updatedAt={caHouseRulesModalProperty.house_rules_updated_at}
                />
              ) : (
                <p style={{ color:'#fbbf24', fontSize:'12.5px', margin:0, fontStyle:'italic' }}>
                  Currently unpublished. The property manager cleared the text; prior versions are in history below.
                </p>
              )}
            </div>

            {/* History section — version list, newest-first. Effective
                date prominent (Mateo Aug 20: "the question is always
                'what was in force,' not 'when was this typed'"). Each
                entry expandable via <details> — cheap, no state. */}
            <div>
              <p style={{ color:'#7a8394', fontSize:'11px', textTransform:'uppercase', letterSpacing:'0.08em', margin:'0 0 8px', fontWeight:'bold' }}>Version history</p>
              {caHouseRulesHistoryLoading && (
                <p style={{ color:'#888', fontSize:'12px', margin:0, fontStyle:'italic' }}>Loading history…</p>
              )}
              {!caHouseRulesHistoryLoading && caHouseRulesHistory && caHouseRulesHistory.length === 0 && (
                <p style={{ color:'#888', fontSize:'12px', margin:0, fontStyle:'italic' }}>No history entries — this property has never published house rules.</p>
              )}
              {!caHouseRulesHistoryLoading && caHouseRulesHistory && caHouseRulesHistory.map((h) => (
                <details key={h.version} style={{ background:'#0f1117', border:'1px solid #2a2f3d', borderRadius:'6px', marginBottom:'6px' }}>
                  <summary style={{ padding:'10px 12px', cursor:'pointer', color:'#aaa', fontSize:'12.5px', display:'flex', gap:'12px', flexWrap:'wrap', alignItems:'baseline' }}>
                    <span style={{ color:'#C9A227', fontWeight:'bold' }}>v{h.version}</span>
                    {h.effective_date ? (
                      <span style={{ color:'#e5e7eb' }}>effective <strong>{h.effective_date}</strong></span>
                    ) : (
                      <span style={{ color:'#fbbf24' }}>unpublish transition</span>
                    )}
                    {h.created_by_email && (
                      <span style={{ color:'#555', fontSize:'11px' }}>· by {h.created_by_email}</span>
                    )}
                  </summary>
                  <div style={{ padding:'0 12px 12px' }}>
                    {h.text ? (
                      <HouseRulesRenderer text={h.text} />
                    ) : (
                      <p style={{ color:'#7a8394', fontSize:'12px', margin:0, fontStyle:'italic' }}>Rules were cleared at this version — no text stored.</p>
                    )}
                  </div>
                </details>
              ))}
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
