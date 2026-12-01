import { FormEvent, useEffect, useMemo, useState, type ReactNode, useRef } from 'react';
import { scheduleApi } from '../schedule/api';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { inbox } from '../inbox/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { l27, l27All, l27Write } from '../api';
import { Icon } from '../components/Icon';
import { Avatar } from '../inbox/Customer360';
import { cleanerAffinity } from '../lib/customer360';
import type { RatedBooking } from '../lib/feedbackModel';
import { priceBooking, type PriceService } from '../lib/pricing';
import { bookingLength, parseLength, recommendedMinutes, type CatalogParam, type CatalogService } from '../lib/duration';
import { hoursPerCleaner, teamsRequest, type L27Team, type TeamOption } from '../lib/l27Booking';
import { useActiveTeams, useCanWrite, useLocations } from '../hooks';
import type { Booking, Customer, Quote } from '../types';
import { fmtMoney, TIMEZONE } from '../format';
import { customerName } from './Customers';

// Create:  POST /v1/staff/bookings
// Edit:    PUT  /v1/staff/bookings/:id
// The body mirrors what Launch27's admin sends (see docs/WRITE_API.md). Launch27
// prices the booking itself, so the total is shown after saving.

interface BookableService {
  id: number;
  name: string;
  price: number;
  hourly?: { quantity_minimum: number; quantity_maximum: number; minutes_minimum: number; minutes_maximum: number; half_hour_increments: boolean };
  extras: { id: number; name: string; price: number; quantity_based: boolean; discount_by_frequency?: boolean; discount_by_code?: boolean }[];
  pricing_parameters: { id: number; name: string; price: number; quantity_minimum: number; quantity_maximum: number }[];
  discount_by_frequency?: boolean;
  discount_by_code?: boolean;
}

interface FormField {
  id: number;
  control_type: string;
  label: string;
  value_required: boolean;
  active: boolean;
  options?: { id: number; label: string; active: boolean }[];
}

interface ServiceLine {
  id: number;
  pricing: Record<number, number>;
  extras: Record<number, number>; // extra id -> quantity (0 = not selected)
  hourly?: { quantity: number; minutes: number };
}

interface FormState {
  customerId: number | null;
  first_name: string;
  last_name: string;
  email: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  phone: string;
  location_id: number | null;
  frequency_id: number | null;
  date: string;
  time: string;
  arrival_window: number;
  // The visit's length in minutes, sent as Launch27's `duration`: the booking's own on an edit, or
  // one set by hand. null follows the hourly hours, else Launch27's recommended length.
  duration: number | null;
  services: ServiceLine[];
  teams: number[];
  payment: string;
  customer_notes: string;
  staff_notes: string;
  discount_code: string;
  tip: string;
  price_adjustment: string;
  price_adjustment_comment: string;
  sms_notifications: boolean;
  custom: Record<number, number[] | string>;
  is_mass_update: boolean;
}

// UrbanMop always books a 60-minute arrival window.
const ARRIVAL_WINDOW = 60;

const EMPTY: FormState = {
  customerId: null,
  first_name: '',
  last_name: '',
  email: '',
  address: '',
  city: '',
  state: 'ON',
  zip: '',
  phone: '',
  location_id: null,
  frequency_id: null,
  date: '',
  time: '08:00',
  arrival_window: ARRIVAL_WINDOW,
  duration: null,
  services: [],
  teams: [],
  payment: 'check',
  customer_notes: '',
  staff_notes: '',
  discount_code: '',
  tip: '',
  price_adjustment: '',
  price_adjustment_comment: '',
  sms_notifications: true,
  custom: {},
  is_mass_update: false,
};

const stripTags = (html: string) => html.replace(/<[^>]*>/g, '').trim();

// UTC timestamp from Launch27 -> local date and time inputs.
function toLocalInputs(iso?: string) {
  if (!iso) return { date: '', time: '08:00' };
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-CA', { timeZone: TIMEZONE });
  const time = d.toLocaleTimeString('en-GB', { timeZone: TIMEZONE, hour: '2-digit', minute: '2-digit' });
  return { date, time };
}

function fromBooking(b: Booking): FormState {
  const { date, time } = toLocalInputs(b.service_date);
  const custom: FormState['custom'] = {};
  for (const cf of b.custom_fields || []) {
    const raw = cf as unknown as { id: number; type: string; value?: unknown; values?: { id: number }[] };
    if (raw.values) custom[raw.id] = raw.values.map((v) => v.id);
    else if (raw.value !== undefined && raw.value !== null) custom[raw.id] = String(raw.value);
  }
  return {
    ...EMPTY,
    customerId: b.user?.id ?? null,
    address: (b.address as { street?: string; full_address?: string } | undefined)?.street || b.address?.full_address || '',
    city: (b.address as { city?: string } | undefined)?.city || '',
    state: (b.address as { state?: string } | undefined)?.state || '',
    zip: (b.address as { zip?: string } | undefined)?.zip || '',
    phone: b.phone || '',
    location_id: b.location?.id ?? null,
    frequency_id: b.frequency?.id ?? null,
    date,
    time,
    arrival_window: Number(b.arrival_window) || ARRIVAL_WINDOW,
    duration: Number(b.duration) > 0 ? Math.round(Number(b.duration)) : null,
    services: (b.services || []).map((s) => {
      const svc = s as typeof s & { hourly?: { quantity: number; minutes: number } };
      return {
        id: s.id,
        pricing: Object.fromEntries((s.pricing_parameters || []).map((p) => [p.id, p.quantity])),
        extras: Object.fromEntries((s.extras || []).map((x) => [x.id, x.quantity])),
        hourly: svc.hourly ? { quantity: svc.hourly.quantity, minutes: svc.hourly.minutes } : undefined,
      };
    }),
    teams: (b.teams || []).map((t) => t.id!).filter(Boolean),
    payment: b.payment_method_info?.code || 'check',
    customer_notes: b.customer_notes || '',
    staff_notes: b.staff_notes || '',
    price_adjustment_comment: b.price_adjustment_comment || '',
    // Keep what Launch27 already has, or saving the edit would drop it.
    price_adjustment: b.summary?.adjustment ? String(b.summary.adjustment) : '',
    discount_code: b.discount_info?.discount_code || '',
    tip: b.summary?.tip ? String(b.summary.tip) : '',
    sms_notifications: (b as { sms_notifications?: boolean }).sms_notifications ?? true,
    custom,
  };
}

// A quote's booking_draft is almost a booking already; carry it straight into the form
// (a new customer by name/email, since quotes aren't tied to a customer record).
function fromQuoteDraft(q: Quote): Partial<FormState> {
  const bd = q.booking_draft || {};
  const custom: FormState['custom'] = {};
  for (const cf of bd.custom_fields || []) {
    if (cf.values?.length) custom[cf.id] = cf.values.map((v) => v.id);
  }
  return {
    first_name: bd.first_name || q.first_name || '',
    last_name: bd.last_name || q.last_name || '',
    email: bd.email || q.email || '',
    address: bd.address || '',
    city: bd.city || '',
    state: bd.state || 'ON',
    zip: bd.zip || '',
    phone: bd.phone || q.phone || '',
    location_id: bd.location_id ?? null,
    frequency_id: bd.frequency_id ?? null,
    arrival_window: Number(bd.arrival_window) || ARRIVAL_WINDOW,
    services: (bd.services || []).map((s) => ({
      id: s.id,
      pricing: Object.fromEntries((s.pricing_parameters || []).map((p) => [p.id, p.quantity])),
      extras: Object.fromEntries((s.extras || []).map((x) => [x.id, x.quantity])),
      hourly: s.hourly ? { quantity: s.hourly.quantity, minutes: s.hourly.minutes } : undefined,
    })),
    discount_code: bd.discount_code || '',
    sms_notifications: bd.sms_notifications ?? true,
    custom,
  };
}

function newServiceLine(svc: BookableService): ServiceLine {
  return {
    id: svc.id,
    pricing: Object.fromEntries(svc.pricing_parameters.map((p) => [p.id, p.quantity_minimum ?? 0])),
    extras: {},
    hourly: svc.hourly ? { quantity: svc.hourly.quantity_minimum || 1, minutes: svc.hourly.minutes_minimum || 180 } : undefined,
  };
}

export function BookingFormPage() {
  const { id } = useParams();
  const editing = !!id;
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const routerLocation = useLocation();
  const queryClient = useQueryClient();
  const canWrite = useCanWrite();

  const existing = useQuery({ queryKey: ['booking', id], queryFn: () => l27<Booking>(`/v1/staff/bookings/${id}`), enabled: editing });
  const presetCustomerId = params.get('customer');
  const presetCustomer = useQuery({
    queryKey: ['customer', presetCustomerId],
    queryFn: () => l27<Customer>(`/v1/staff/customers/${presetCustomerId}`),
    enabled: !editing && !!presetCustomerId,
  });
  // Opened with "Create booking from this quote": the quote row travels via router
  // state (there's no single-quote GET to re-fetch it from), set once on arrival.
  const fromQuote = (routerLocation.state as { quote?: Quote } | null)?.quote;

  const [form, setForm] = useState<FormState>(EMPTY);
  const [loaded, setLoaded] = useState(!editing && !presetCustomerId && !fromQuote);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A booking has exactly one service; this shows the service picker to switch it.
  const [changingService, setChangingService] = useState(false);
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => {
    if (editing && existing.data && !loaded) {
      setForm(fromBooking(existing.data));
      setLoaded(true);
    }
  }, [editing, existing.data, loaded]);

  useEffect(() => {
    if (!editing && fromQuote && !loaded) {
      setForm((f) => ({ ...f, ...fromQuoteDraft(fromQuote) }));
      setLoaded(true);
    }
  }, [editing, fromQuote, loaded]);

  useEffect(() => {
    const c = presetCustomer.data;
    if (c && !loaded) {
      setForm((f) => ({ ...f, customerId: c.id, address: c.address || '', city: c.city || '', state: c.state || 'ON', zip: c.zip || '', phone: c.phone || '' }));
      setLoaded(true);
    }
  }, [presetCustomer.data, loaded]);

  // Opened from the scheduling planner's "Book this slot": date, time and cleaner come in the link.
  const slotApplied = useRef(false);
  useEffect(() => {
    if (!loaded || slotApplied.current) return;
    const date = params.get('date');
    const time = params.get('time');
    const team = Number(params.get('team'));
    const future = editing && params.get('future') === '1'; // rescheduling a series: this and future visits
    if (!date && !time && !team) return;
    slotApplied.current = true;
    setForm((f) => ({ ...f, ...(date ? { date } : {}), ...(time ? { time } : {}), ...(team ? { teams: [team] } : {}), ...(future ? { is_mass_update: true } : {}) }));
  }, [loaded, params, editing]);

  const locations = useLocations();
  useEffect(() => {
    if (!form.location_id && locations.data?.length) set({ location_id: (locations.data.find((l) => l.default) || locations.data[0]).id });
  }, [locations.data, form.location_id]);

  const loc = form.location_id;
  const services = useQuery({
    queryKey: ['booking-services', loc],
    queryFn: () => l27<BookableService[]>('/v1/booking/services', { location_id: loc! }),
    enabled: !!loc,
  });
  const frequencies = useQuery({
    queryKey: ['booking-frequencies', loc],
    queryFn: () => l27<{ id: number; name: string; percent?: number }[]>('/v1/booking/frequencies', { location_id: loc! }),
    enabled: !!loc,
  });
  useEffect(() => {
    if (!form.frequency_id && frequencies.data?.length) set({ frequency_id: frequencies.data[0].id });
  }, [frequencies.data, form.frequency_id]);
  // ...and the rhythm (weekly / bi / monthly / one) picks the matching Launch27 frequency.
  const freqApplied = useRef(false);
  useEffect(() => {
    const kind = params.get('freq');
    if (!kind || freqApplied.current || !loaded || !frequencies.data?.length) return;
    const re = { weekly: /^(?!.*(bi|tri)).*weekly/i, bi: /bi\s*-?\s*weekly/i, monthly: /month/i, one: /one\s*-?\s*time/i }[kind as 'weekly' | 'bi' | 'monthly' | 'one'];
    const match = re && frequencies.data.find((f) => re.test(f.name) && !/prepaid/i.test(f.name));
    freqApplied.current = true;
    if (match) setForm((f) => ({ ...f, frequency_id: match.id }));
  }, [loaded, params, frequencies.data]);


  const fields = useQuery({
    queryKey: ['booking-form-fields'],
    queryFn: () => l27<FormField[]>('/v1/staff/booking_form/custom_fields'),
    staleTime: 10 * 60_000,
    // plain_text is display-only; unlabelled optional fields aren't shown in Launch27's admin either.
    select: (list) => list.filter((f) => f.active && f.control_type !== 'plain_text' && (f.value_required || stripTags(f.label || ''))),
  });
  const teams = useActiveTeams();
  const salesTaxes = useQuery({ queryKey: ['sales-taxes'], queryFn: () => l27<SalesTax[]>('/v1/staff/sales_taxes'), staleTime: 60 * 60_000 });
  const [codeQuery, setCodeQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setCodeQuery(form.discount_code.trim()), 400);
    return () => clearTimeout(t);
  }, [form.discount_code]);
  const codeLookup = useQuery({
    queryKey: ['discount-code', codeQuery.toLowerCase()],
    queryFn: async () => {
      const found = await l27<{ code: string; percent: number; amount: number }[]>('/v1/staff/discounts', { query: codeQuery, limit: 10 });
      const d = (found || []).find((x) => x.code.toLowerCase() === codeQuery.toLowerCase());
      return d ? { percent: d.percent || 0, amount: d.amount || 0 } : null;
    },
    enabled: !!codeQuery,
    staleTime: 5 * 60_000,
  });
  const customerId = form.customerId;
  const customer = useQuery({
    queryKey: ['customer', customerId],
    queryFn: () => l27<Customer>(`/v1/staff/customers/${customerId}`),
    enabled: !!customerId,
  });

  const serviceById = useMemo(() => new Map((services.data || []).map((s) => [s.id, s])), [services.data]);
  // Launch27's recommended length for the services picked (base time, extras, rooms), as on the booking page.
  const pricingParams = useQuery({ queryKey: ['pricing-parameters'], queryFn: () => l27All<CatalogParam>('/v1/staff/pricing_parameters'), staleTime: 30 * 60_000 });
  const rec = services.data && pricingParams.data
    ? recommendedMinutes(form.services.map((l) => ({ id: l.id, extras: Object.entries(l.extras).map(([x, q]) => ({ id: Number(x), quantity: q })), pricing_parameters: Object.entries(l.pricing).map(([p, q]) => ({ id: Number(p), quantity: q })) })), services.data as unknown as CatalogService[], pricingParams.data)
    : null;
  const recommended = rec && rec.minutes > 0 ? rec.minutes : null;
  // Launch27's "(recommended)" choice: an hourly service's hours, else the catalog's time.
  const auto = bookingLength(null, form.services.map((l) => l.hourly?.minutes), recommended);
  const length = bookingLength(form.duration, form.services.map((l) => l.hourly?.minutes), recommended);
  const manual = form.duration != null;
  // An edit opens on Recommended when the booking's length is the recommended one, as Launch27's form does.
  const lengthChecked = useRef(false);
  useEffect(() => {
    if (lengthChecked.current || !loaded || auto == null) return;
    lengthChecked.current = true;
    if (form.duration === auto) set({ duration: null });
  }, [loaded, auto, form.duration]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.customerId && (!form.first_name || !form.email)) return setError('Pick a customer, or enter a first name and email for a new one.');
    if (!form.services.length) return setError('Add at least one service.');
    if (!form.date) return setError('Pick a date.');
    if (!length) return setError('Pick the visit\'s length.');

    const payment = form.payment.startsWith('stripe') ? 'stripe' : form.payment.startsWith('fspay') ? 'fspay' : form.payment;
    const info = existing.data?.payment_method_info as { stripe_payment_method_id?: string; fspay_payment_method_id?: string } | undefined;
    const body: Record<string, unknown> = {
      user: form.customerId ? { id: form.customerId } : { first_name: form.first_name, last_name: form.last_name || null, email: form.email },
      address: form.address || null,
      city: form.city || null,
      state: form.state || null,
      zip: form.zip || null,
      phone: form.phone || null,
      location_id: form.location_id,
      frequency_id: form.frequency_id,
      service_date: `${form.date}T${form.time}:00`,
      arrival_window: form.arrival_window,
      // Always sent: without it Launch27 makes the booking 0 minutes long.
      ...(length ? { duration: length } : {}),
      services: form.services.map((line) => {
        const svc = serviceById.get(line.id);
        const out: Record<string, unknown> = { id: line.id };
        if (line.hourly) out.hourly = line.hourly;
        // Launch27 requires every pricing parameter of the service, even at 0.
        const pp = svc ? svc.pricing_parameters.map((p) => ({ id: p.id, quantity: line.pricing[p.id] ?? 0 })) : Object.entries(line.pricing).map(([pid, q]) => ({ id: Number(pid), quantity: q }));
        if (pp.length) out.pricing_parameters = pp;
        const extras = Object.entries(line.extras).filter(([, q]) => q > 0).map(([xid, q]) => ({ id: Number(xid), quantity: q, recurring: null }));
        if (extras.length) out.extras = extras;
        return out;
      }),
      discount_code: form.discount_code || null,
      tip: form.tip ? parseFloat(form.tip) : null,
      // An edit keeps the booking's recurring tip as it is (sending false switched it off).
      tip_recurring: editing ? existing.data?.tip_recurring ?? null : false,
      payment_method: payment,
      stripe_payment_method_id: payment === 'stripe' ? info?.stripe_payment_method_id : undefined,
      fspay_payment_method_id: payment === 'fspay' ? info?.fspay_payment_method_id : undefined,
      customer_notes: form.customer_notes || null,
      staff_notes: form.staff_notes || null,
      price_adjustment: form.price_adjustment ? parseFloat(form.price_adjustment) : null,
      price_adjustment_comment: form.price_adjustment_comment || null,
      custom_fields: (fields.data || [])
        .filter((f) => form.custom[f.id] !== undefined && form.custom[f.id] !== '')
        .map((f) => {
          const v = form.custom[f.id];
          return Array.isArray(v) ? { id: f.id, values: v.map((oid) => ({ id: oid, other: null })) } : { id: f.id, value: v };
        }),
      // Launch27 takes cleaners as { id, share, hours }, never a bare id. Each gets hours (the hourly service's, or the
      // visit's length shared between them): a cleaner sent without hours is paid nothing.
      teams: teamsRequest(form.teams, (existing.data?.teams || []) as L27Team[], (teams.data || []) as unknown as TeamOption[], {
        hours: hoursPerCleaner(form.services, length, form.teams.length),
        changed: editing && length !== (Number(existing.data?.duration) || null),
      }),
      sms_notifications: form.sms_notifications,
    };
    if (editing) {
      body.id = Number(id);
      body.is_mass_update = form.is_mass_update;
      body.team_with_key_id = existing.data?.team_with_key_id ?? null;
      body.team_requested_id = existing.data?.team_requested_id ?? null;
      // Kept as the booking has them, as Launch27's own staff app sends them on an edit.
      const raw = existing.data as (Booking & { checklist?: { id?: number } | { id?: number }[] | number | null }) | undefined;
      body.price_adjustment_recurring = typeof raw?.price_adjustment_recurring === 'boolean' ? raw.price_adjustment_recurring : null;
      const cl = Array.isArray(raw?.checklist) ? raw?.checklist[0] : raw?.checklist;
      body.checklist_id = cl == null ? null : typeof cl === 'number' ? cl : cl.id ?? null;
    }

    setSaving(true);
    try {
      const saved = editing
        ? await l27Write<{ id: number }>('PUT', `/v1/staff/bookings/${id}`, body)
        : await l27Write<{ id: number }>('POST', '/v1/staff/bookings', body);
      await queryClient.invalidateQueries({ queryKey: ['booking'] });
      await queryClient.invalidateQueries({ queryKey: ['bookings'] });
      // Opened from a support conversation: log the change there and go back to it.
      const conversationId = params.get('conversation');
      if (conversationId) {
        const after = saved as Booking;
        const when = String(body.service_date || '').replace('T', ' ').slice(0, 16);
        const before = existing.data?.summary?.total;
        const price = editing && before !== undefined && after.summary?.total !== undefined && before !== after.summary.total ? `, price ${fmtMoney(before)} → ${fmtMoney(after.summary.total)}` : '';
        const summary = `${editing ? 'Updated' : 'Created'} booking #${saved.id} for ${when}${editing && form.is_mass_update ? ' (this and future visits)' : ''}${price}`;
        await inbox.addEvent(Number(conversationId), summary, { type: 'booking', booking_id: saved.id, action: editing ? 'updated' : 'created' }).catch(() => {});
        if (!editing) await inbox.patch(Number(conversationId), { l27_booking_id: saved.id }).catch(() => {});
        navigate(params.get('return') || `/inbox/${conversationId}`);
        return;
      }
      navigate(`/bookings/${saved.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!canWrite) return <WritesOff />;
  if (!loaded) return <div className="muted">Loading…</div>;
  if (editing && existing.data && !existing.data.actions?.edit) {
    return <div className="error">Launch27 doesn't allow editing this booking (it may be cancelled or completed).</div>;
  }

  const teamsForLocation = (teams.data || []).filter((t) => !loc || !t.locations?.length || t.locations.some((l) => l.id === loc));
  const recurring = editing && existing.data?.frequency?.name && !/one time/i.test(existing.data.frequency.name);
  const freq = frequencies.data?.find((f) => f.id === form.frequency_id);
  const freqName = freq?.name;
  const taxPercent = taxForLocation(salesTaxes.data, loc);
  const price = priceBooking({
    services: form.services.map((line) => toPriceService(line, serviceById.get(line.id))),
    frequency_percent: freq?.percent || 0,
    code: codeLookup.data || null,
    adjustment: parseFloat(form.price_adjustment) || 0,
    tip: parseFloat(form.tip) || 0,
    tax_percent: taxPercent,
  });
  const chosenTeams = (teams.data || []).filter((t) => form.teams.includes(t.id));
  const missing = [!form.customerId && !(form.first_name && form.email) && 'customer', !form.services.length && 'service', !form.date && 'date'].filter(Boolean) as string[];

  return (
    <form onSubmit={submit} className="bf">
      <div className="crumbs small">
        <Link to="/bookings">Bookings</Link> {editing && <>/ <Link to={`/bookings/${id}`}>#{id}</Link></>} / {editing ? 'Edit' : 'New'}
      </div>
      <h1 className="bf-title">{editing ? `Edit booking #${id}` : 'New booking'}</h1>
      {fromQuote && <p className="muted small">Prefilled from <Link to={`/quotes/${fromQuote.id}`}>quote #{fromQuote.id}</Link>.</p>}
      {error && <div className="error pre">{error}</div>}

      <div className="bf-cols">
        <div className="bf-main">
          <Step n={1} title="Customer" done={!!form.customerId || !!(form.first_name && form.email)}>
            {form.customerId ? (
              <div className="bf-picked">
                <Avatar name={customer.data ? customerName(customer.data) : ''} size={44} />
                <div className="grow">
                  <strong>{customer.data ? customerName(customer.data) : `#${form.customerId}`}</strong>
                  <div className="muted small">{[customer.data?.email, customer.data?.phone].filter(Boolean).join(' · ')}</div>
                </div>
                {!editing && (
                  <button type="button" className="secondary" onClick={() => set({ customerId: null })}>
                    Change
                  </button>
                )}
              </div>
            ) : (
              <CustomerPicker form={form} set={set} />
            )}
            <details className="bf-more" open={!form.customerId || !form.address}>
              <summary>
                <Icon name="home" /> {form.address ? [form.address, form.city].filter(Boolean).join(', ') : 'Service address'}
              </summary>
              <div className="field-grid">
                <label className="span-2">
                  Street
                  <input value={form.address} onChange={(e) => set({ address: e.target.value })} />
                </label>
                <label>
                  City
                  <input value={form.city} onChange={(e) => set({ city: e.target.value })} />
                </label>
                <label>
                  Province
                  <input value={form.state} onChange={(e) => set({ state: e.target.value })} />
                </label>
                <label>
                  Postal code
                  <input value={form.zip} onChange={(e) => set({ zip: e.target.value })} />
                </label>
                <label>
                  Phone
                  <input value={form.phone} onChange={(e) => set({ phone: e.target.value })} />
                </label>
              </div>
            </details>
          </Step>

          <Step n={2} title="Service" done={form.services.length > 0}>
            {(locations.data?.length || 0) > 1 && (
              <Segmented
                label="Location"
                value={form.location_id ?? 0}
                options={(locations.data || []).map((l) => ({ value: l.id, label: l.name }))}
                onChange={(v) => set({ location_id: v, services: [], frequency_id: null })}
              />
            )}
            {!changingService && form.services.slice(0, 1).map((line, index) => {
              const svc = serviceById.get(line.id);
              const update = (patch: Partial<ServiceLine>) => set({ services: form.services.map((l, i) => (i === index ? { ...l, ...patch } : l)) });
              return (
                <div key={`${line.id}-${index}`} className="bf-line">
                  <div className="bf-line-head">
                    <strong>{svc?.name || `Service #${line.id}`}</strong>
                    {svc && <span className="muted small mono">{fmtMoney(svc.price)}{svc.hourly ? ' / hour' : ''}</span>}
                    <button type="button" className="link small" onClick={() => setChangingService(true)}>
                      Change service
                    </button>
                  </div>
                  <div className="bf-qtys">
                    {line.hourly && svc?.hourly && (
                      <>
                        <Qty label="Cleaners" value={line.hourly.quantity} min={svc.hourly.quantity_minimum} max={svc.hourly.quantity_maximum} onChange={(v) => update({ hourly: { ...line.hourly!, quantity: v } })} />
                        <Qty label="Hours" value={line.hourly.minutes / 60} step={svc.hourly.half_hour_increments ? 0.5 : 1} min={svc.hourly.minutes_minimum / 60} max={svc.hourly.minutes_maximum / 60} onChange={(v) => { update({ hourly: { ...line.hourly!, minutes: Math.round(v * 60) } }); set({ duration: null }); }} />
                      </>
                    )}
                    {svc?.pricing_parameters.map((pp) => (
                      <Qty key={pp.id} label={pp.name} hint={fmtMoney(pp.price)} value={line.pricing[pp.id] ?? 0} min={pp.quantity_minimum ?? 0} max={pp.quantity_maximum ?? undefined} onChange={(v) => update({ pricing: { ...line.pricing, [pp.id]: v } })} />
                    ))}
                  </div>
                  {!!svc?.extras.length && (
                    <div className="bf-extras">
                      <div className="eyebrow">Extras</div>
                      <div className="bf-chips">
                        {svc.extras.map((x) => {
                          const qty = line.extras[x.id] || 0;
                          return (
                            <span key={x.id} className={qty > 0 ? 'bf-extra on' : 'bf-extra'}>
                              <button type="button" aria-pressed={qty > 0} onClick={() => update({ extras: { ...line.extras, [x.id]: qty > 0 ? 0 : 1 } })}>
                                {qty > 0 && <Icon name="check" size={14} />} {x.name} <span className="mono">{fmtMoney(x.price)}</span>
                              </button>
                              {x.quantity_based && qty > 0 && (
                                <input aria-label={`${x.name} quantity`} type="number" min={1} className="qty" value={qty} onChange={(e) => update({ extras: { ...line.extras, [x.id]: Math.max(1, Number(e.target.value)) } })} />
                              )}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
            {(!form.services.length || changingService) && (
              <div className="bf-svc-grid">
                {services.data?.map((sv) => (
                  <button
                    key={sv.id}
                    type="button"
                    className={form.services[0]?.id === sv.id ? 'bf-svc on' : 'bf-svc'}
                    aria-pressed={form.services[0]?.id === sv.id}
                    onClick={() => {
                      // Keep the current choices when re-picking the same service.
                      if (form.services[0]?.id !== sv.id) set({ services: [newServiceLine(sv)] });
                      setChangingService(false);
                    }}
                  >
                    <strong>{sv.name}</strong>
                    <span className="muted small mono">from {fmtMoney(sv.price)}{sv.hourly ? ' / hour' : ''}</span>
                  </button>
                ))}
                {services.isLoading && <div className="muted">Loading services…</div>}
              </div>
            )}
            {!!form.services.length && changingService && (
              <button type="button" className="secondary" onClick={() => setChangingService(false)}>
                Keep {serviceById.get(form.services[0].id)?.name || 'current service'}
              </button>
            )}
          </Step>

          <Step n={3} title="When" done={!!form.date}>
            <p className="small muted bf-slot-link">
              Not sure when? <Link to={editing ? `/schedule?${new URLSearchParams({ tab: 'find', booking: String(id), next: `${routerLocation.pathname}${routerLocation.search}`, ...(form.customerId ? { customer: String(form.customerId) } : {}) }).toString()}` : `/schedule?tab=find${form.customerId ? `&customer=${form.customerId}` : ''}`}>Find the best slot</Link>: asks if they want their usual cleaner, free on every repeat date.
            </p>
            <Segmented label="How often" value={form.frequency_id ?? 0} options={(frequencies.data || []).map((f) => ({ value: f.id, label: f.name }))} onChange={(v) => set({ frequency_id: v })} />
            <div className="bf-when">
              <label>
                Date
                <input type="date" value={form.date} onChange={(e) => set({ date: e.target.value })} required />
              </label>
              <div className="bf-quick">
                {quickDates().map((d) => (
                  <button key={d.value} type="button" className={form.date === d.value ? 'pillbtn on' : 'pillbtn'} onClick={() => set({ date: d.value })}>
                    {d.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="bf-when">
              <label>
                Arrival
                <input type="time" step={900} value={form.time} onChange={(e) => set({ time: e.target.value })} required />
              </label>
              <div className="bf-quick">
                {['08:00', '09:00', '10:00', '12:00', '13:00', '14:00'].map((tm) => (
                  <button key={tm} type="button" className={form.time === tm ? 'pillbtn on' : 'pillbtn'} onClick={() => set({ time: tm })}>
                    {clock(tm)}
                  </button>
                ))}
              </div>
            </div>
            <p className="muted small">
              {form.arrival_window && form.arrival_window !== ARRIVAL_WINDOW ? `${form.arrival_window}-minute arrival window (set in Launch27). Saving keeps it.` : `Cleaners arrive within ${ARRIVAL_WINDOW} minutes of the arrival time.`}
            </p>
            <DurationPicker auto={auto} partial={!!rec && !rec.complete && !form.services.some((l) => l.hourly)} manual={manual} length={length} onChange={(m) => set({ duration: m })} />
            {recurring && (
              <label className="check bf-check">
                <input type="checkbox" checked={form.is_mass_update} onChange={(e) => set({ is_mass_update: e.target.checked })} /> Also apply these changes to future visits in this series
              </label>
            )}
          </Step>

          <Step n={4} title="Cleaner" done={form.teams.length > 0} optional>
            <TeamPicker teams={teamsForLocation} selected={form.teams} onChange={(tm) => set({ teams: tm })} customerId={form.customerId} />
          </Step>

          <Step n={5} title="Notes and questions" done={!!(form.customer_notes || form.staff_notes)} optional>
            <div className="field-grid two">
              <label className="block">
                From the customer
                <textarea rows={3} value={form.customer_notes} onChange={(e) => set({ customer_notes: e.target.value })} placeholder="What the cleaner should know" />
              </label>
              <label className="block">
                Staff notes (internal)
                <textarea rows={3} value={form.staff_notes} onChange={(e) => set({ staff_notes: e.target.value })} placeholder="Only the office sees this" />
              </label>
            </div>
            <div className="field-grid">
              {fields.data?.map((f) => (
                <CustomFieldInput key={f.id} field={f} value={form.custom[f.id]} onChange={(v) => set({ custom: { ...form.custom, [f.id]: v } })} />
              ))}
            </div>
          </Step>

          <Step n={6} title="Payment and price" done optional>
            <div className="field-grid">
              <label>
                Payment method
                <select value={form.payment} onChange={(e) => set({ payment: e.target.value })}>
                  {editing && existing.data?.payment_method_info?.code && existing.data.payment_method_info.code !== 'check' && (
                    <option value={existing.data.payment_method_info.code}>{existing.data.payment_method_info.text || existing.data.payment_method_info.code} (current)</option>
                  )}
                  <option value="check">Cash / cheque</option>
                </select>
              </label>
              <label>
                Discount code
                <input value={form.discount_code} onChange={(e) => set({ discount_code: e.target.value })} />
                {form.discount_code.trim() && (
                  <span className={codeLookup.data ? 'small ok' : codeLookup.isFetching ? 'small muted' : 'small warn'}>
                    {codeLookup.isFetching ? 'Checking…' : codeLookup.data ? (codeLookup.data.percent ? `${codeLookup.data.percent}% off, after the frequency discount` : `${fmtMoney(codeLookup.data.amount)} off`) : 'No code with that name'}
                  </span>
                )}
              </label>
              <label>
                Tip
                <input type="number" step="0.01" value={form.tip} onChange={(e) => set({ tip: e.target.value })} />
              </label>
              <label>
                Price adjustment (+/−)
                <input type="number" step="0.01" value={form.price_adjustment} onChange={(e) => set({ price_adjustment: e.target.value })} />
              </label>
              <label className="span-2">
                Adjustment reason
                <input value={form.price_adjustment_comment} onChange={(e) => set({ price_adjustment_comment: e.target.value })} />
              </label>
            </div>
            <label className="check bf-check">
              <input type="checkbox" checked={form.sms_notifications} onChange={(e) => set({ sms_notifications: e.target.checked })} /> Send text message notifications
            </label>
            {!editing && <p className="muted small">Card payments: add the card on the booking in Launch27 for now.</p>}
          </Step>
        </div>

        <aside className="bf-side">
          <section className="card bf-summary">
            <div className="eyebrow">Summary</div>
            <SummaryRow icon="user" label={form.customerId ? (customer.data ? customerName(customer.data) : '…') : form.first_name ? `${form.first_name} ${form.last_name} (new)` : null} empty="No customer yet" />
            <SummaryRow icon="calendar" label={form.date ? `${new Date(`${form.date}T12:00:00`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric' })} · ${clock(form.time)}–${clock(addMinutes(form.time, form.arrival_window || ARRIVAL_WINDOW))}` : null} empty="No date yet" sub={freqName} />
            <SummaryRow icon="home" label={form.address ? [form.address, form.city].filter(Boolean).join(', ') : null} empty="No address" />
            <SummaryRow icon="user" label={chosenTeams.length ? chosenTeams.map((x) => x.title).join(', ') : null} empty="No cleaner (assign later)" />
            <div className="bf-sum-lines">
              {!form.services.length && <div className="muted small">No service yet</div>}
              {!!form.services.length && (
                <>
                  <SumLine label={serviceById.get(form.services[0].id)?.name || 'Service'} value={price.services} strong />
                  {!!price.pricing_parameters && <SumLine label="Rooms" value={price.pricing_parameters} />}
                  {!!price.extras && <SumLine label="Extras" value={price.extras} />}
                  <SumLine label="Subtotal" value={price.subtotal} sep />
                  {!!price.frequency_discount && <SumLine label={`${freqName?.replace(/\s*-\s*\d+%\s*off/i, '') || 'Frequency'} discount (${freq?.percent}%)`} value={-price.frequency_discount} />}
                  {!!price.code_discount && <SumLine label={`Code ${form.discount_code.toUpperCase()}`} value={-price.code_discount} />}
                  {!!price.adjustment && <SumLine label="Adjustment" value={price.adjustment} />}
                  <SumLine label="Before tax" value={price.revenue} sep />
                  <SumLine label={`HST ${taxPercent}%`} value={price.tax} />
                  {!!price.tip && <SumLine label="Tip" value={price.tip} />}
                  <div className="rc-line total">
                    <span>Total</span>
                    <span className="mono">{fmtMoney(price.total)}</span>
                  </div>
                </>
              )}
            </div>
            <p className="muted small">Worked out the way Launch27 prices bookings. Launch27 confirms the final price when you save.</p>
            <button type="submit" disabled={saving}>
              {saving ? 'Saving…' : editing ? 'Save changes' : 'Create booking'}
            </button>
            <button type="button" className="secondary" onClick={() => navigate(-1)}>
              Cancel
            </button>
            {!!missing.length && <p className="small warn">Still needed: {missing.join(', ')}</p>}
          </section>
        </aside>
      </div>
    </form>
  );
}

// Launch27's Duration control: "(recommended)" or Manual, typed as hh:mm with half-hour suggestions.
function DurationPicker({ auto, partial, manual, length, onChange }: { auto: number | null; partial: boolean; manual: boolean; length: number | null; onChange: (minutes: number | null) => void }) {
  const toText = (m: number | null) => (m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  const [text, setText] = useState(toText(manual ? length : auto));
  // Opened from the booking page's "Change duration": bring Duration into view once.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (window.location.hash === '#duration') ref.current?.scrollIntoView({ block: 'center' }); }, []);
  useEffect(() => { if (!manual) setText(toText(auto)); }, [auto, manual]);
  const typed = parseLength(text);
  const long = (m: number) => `${Math.floor(m / 60)} hours ${m % 60} minutes`;
  return (
    <div className="bf-duration" id="duration" ref={ref}>
      <span className="bf-duration-label">Duration</span>
      <div className="bf-duration-opts">
        <label className="check">
          <input type="radio" name="duration" checked={!manual} disabled={auto == null} onChange={() => onChange(null)} />
          {auto != null ? <>{long(auto)} (recommended){partial && <span className="muted small"> · some services have no time set, so it may be short</span>}</> : <span className="muted">No recommended length for these services</span>}
        </label>
        <div className="bf-duration-manual">
          <label className="check">
            <input type="radio" name="duration" checked={manual || auto == null} onChange={() => onChange(typed ?? length ?? auto)} /> Manual
          </label>
          <input
            type="text"
            inputMode="numeric"
            list="bf-duration-steps"
            aria-label="Manual duration (hours:minutes)"
            placeholder="hh:mm"
            value={text}
            onFocus={() => { if (!manual && auto != null) onChange(auto); }}
            onChange={(e) => { setText(e.target.value); const m = parseLength(e.target.value); if (m) onChange(m); }}
          />
          <datalist id="bf-duration-steps">
            {Array.from({ length: 24 }, (_, i) => 30 + i * 30).map((m) => <option key={m} value={toText(m)} />)}
          </datalist>
          <span className={typed ? 'muted' : 'warn small'}>{typed ? long(typed) : text ? 'Type hours:minutes, e.g. 03:30' : ''}</span>
        </div>
      </div>
    </div>
  );
}

function Step({ n, title, done, optional, children }: { n: number; title: string; done?: boolean; optional?: boolean; children: ReactNode }) {
  return (
    <section className="card bf-step">
      <div className="bf-step-head">
        <span className={done ? 'bf-num done' : 'bf-num'} aria-hidden="true">
          {done ? <Icon name="check" size={14} /> : n}
        </span>
        <h2>{title}</h2>
        {optional && <span className="muted small">optional</span>}
      </div>
      <div className="bf-step-body">{children}</div>
    </section>
  );
}

function Segmented({ label, value, options, onChange }: { label: string; value: number; options: { value: number; label: string }[]; onChange: (v: number) => void }) {
  return (
    <div className="bf-seg-wrap">
      <div className="eyebrow">{label}</div>
      <div className="bf-seg" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Qty({ label, hint, value, min = 0, max, step = 1, onChange }: { label: string; hint?: string; value: number; min?: number; max?: number; step?: number; onChange: (v: number) => void }) {
  const clamp = (v: number) => Math.max(min, max !== undefined ? Math.min(max, v) : v);
  return (
    <div className="bf-qty">
      <div className="small">
        {label} {hint && <span className="muted mono">{hint}</span>}
      </div>
      <div className="bf-qty-ctl">
        <button type="button" className="secondary" aria-label={`Fewer ${label}`} disabled={value <= min} onClick={() => onChange(clamp(value - step))}>
          −
        </button>
        <span className="mono" aria-live="polite">{value}</span>
        <button type="button" className="secondary" aria-label={`More ${label}`} disabled={max !== undefined && value >= max} onClick={() => onChange(clamp(value + step))}>
          +
        </button>
      </div>
    </div>
  );
}

function SummaryRow({ icon, label, empty, sub }: { icon: string; label: string | null; empty: string; sub?: string }) {
  return (
    <div className="bf-sum-row">
      <Icon name={icon} />
      <div className="grow">
        {label ? <span>{label}</span> : <span className="muted">{empty}</span>}
        {sub && <div className="muted small">{sub}</div>}
      </div>
    </div>
  );
}

const addMinutes = (hhmm: string, m: number) => {
  const [h, mm] = hhmm.split(':').map(Number);
  const t = (h * 60 + mm + m) % (24 * 60);
  return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'a.m.' : 'p.m.'}`;
};

function quickDates() {
  const out: { value: string; label: string }[] = [];
  const base = new Date();
  for (let i = 1; out.length < 5; i++) {
    const d = new Date(base.getTime() + i * 86_400_000);
    const value = d.toLocaleDateString('en-CA', { timeZone: TIMEZONE });
    out.push({ value, label: i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-CA', { timeZone: TIMEZONE, weekday: 'short', day: 'numeric' }) });
  }
  return out;
}

type SalesTax = { percent: number; effective_date?: string; locations?: { id: number }[] };

// The sales tax in effect for a location today (13% HST in Ontario if none is set up).
function taxForLocation(taxes: SalesTax[] | undefined, locationId: number | null) {
  const today = new Date().toISOString().slice(0, 10);
  const match = (taxes || [])
    .filter((t) => (!t.effective_date || t.effective_date <= today) && (!t.locations?.length || t.locations.some((l) => l.id === locationId)))
    .sort((a, b) => String(b.effective_date).localeCompare(String(a.effective_date)))[0];
  return match ? match.percent : 13;
}

// One form service line in the shape the Launch27 price calculation takes.
function toPriceService(line: ServiceLine, svc?: BookableService): PriceService {
  if (!svc) return { price: 0 };
  return {
    price: svc.price,
    hourlyRate: !!svc.hourly,
    hourly: svc.hourly && line.hourly ? line.hourly : null,
    discount_by_frequency: svc.discount_by_frequency,
    discount_by_code: svc.discount_by_code,
    pricing_parameters: svc.pricing_parameters.map((p) => ({ price: p.price, quantity: line.pricing[p.id] ?? 0 })),
    extras: svc.extras.filter((x) => (line.extras[x.id] || 0) > 0).map((x) => ({ price: x.price, quantity: line.extras[x.id], discount_by_frequency: x.discount_by_frequency, discount_by_code: x.discount_by_code })),
  };
}

function SumLine({ label, value, strong, sep }: { label: string; value: number; strong?: boolean; sep?: boolean }) {
  return (
    <div className={`rc-line${strong ? ' main' : ' sub'}${sep ? ' sep' : ''}`}>
      <span>{label}</span>
      <span className="mono">{fmtMoney(value)}</span>
    </div>
  );
}

function CustomerPicker({ form, set }: { form: FormState; set: (p: Partial<FormState>) => void }) {
  // Prefilled from a quote (a name but no customer record yet): start on "New customer".
  const [mode, setMode] = useState<'search' | 'new'>(() => (form.first_name ? 'new' : 'search'));
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 300);
    return () => clearTimeout(t);
  }, [query]);
  const results = useQuery({
    queryKey: ['customer-search', debounced],
    queryFn: () => l27<Customer[]>('/v1/staff/customers', { filter: 'active', query: debounced, limit: 8, offset: 0 }),
    enabled: mode === 'search' && debounced.length >= 2,
  });

  return (
    <>
      <div className="bf-seg" role="radiogroup" aria-label="Customer">
        <button type="button" role="radio" aria-checked={mode === 'search'} className={mode === 'search' ? 'on' : ''} onClick={() => setMode('search')}>
          Existing customer
        </button>
        <button type="button" role="radio" aria-checked={mode === 'new'} className={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>
          New customer
        </button>
      </div>
      {mode === 'search' ? (
        <>
          <label className="bf-search">
            <Icon name="search" />
            <span className="sr-only">Search customers</span>
            <input autoFocus placeholder="Search name, email or phone…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          <div className="picker-results">
            {results.data?.map((c) => (
              <button
                type="button"
                key={c.id}
                className="picker-row"
                onClick={() => set({ customerId: c.id, address: c.address || '', city: c.city || '', state: c.state || 'ON', zip: c.zip || '', phone: c.phone || '' })}
              >
                <Avatar name={customerName(c)} size={32} />
                <span className="grow">
                  <strong>{customerName(c)}</strong>
                  <span className="muted small"> {[c.email, c.phone, [c.address, c.city].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}</span>
                </span>
              </button>
            ))}
            {results.data?.length === 0 && <div className="muted small">No match.</div>}
          </div>
        </>
      ) : (
        <div className="field-grid">
          <label>
            First name
            <input value={form.first_name} onChange={(e) => set({ first_name: e.target.value })} />
          </label>
          <label>
            Last name
            <input value={form.last_name} onChange={(e) => set({ last_name: e.target.value })} />
          </label>
          <label className="span-2">
            Email
            <input type="email" value={form.email} onChange={(e) => set({ email: e.target.value })} />
          </label>
        </div>
      )}
    </>
  );
}

function TeamPicker({ teams, selected, onChange, customerId }: { teams: { id: number; title: string; bg_color?: string }[]; selected: number[]; onChange: (ids: number[]) => void; customerId: number | null }) {
  const [filter, setFilter] = useState('');
  // Who has cleaned for this customer, and how it went: preferred first.
  const history = useQuery({
    queryKey: ['customer', String(customerId), '360', 'past'],
    queryFn: () => l27All<RatedBooking>('/v1/staff/bookings', { customers: customerId!, options: 'completed,exclude_forecasted', sort: 'desc' }),
    enabled: !!customerId,
    staleTime: 15 * 60_000,
  });
  const affinity = useMemo(() => cleanerAffinity(history.data || []), [history.data]);
  const statsFor = (id: number) => affinity.all.find((c) => c.id === id);
  const rank = (id: number) => (affinity.preferred?.id === id ? 0 : statsFor(id) ? 1 : affinity.avoid.some((a) => a.id === id) ? 3 : 2);
  // What the client's tags say ("do not assign…", "prefers…"), read live by the planner.
  const wishes = useQuery({ queryKey: ['schedule', 'client-wishes', customerId], queryFn: () => scheduleApi.clientWishes(customerId!), enabled: !!customerId, retry: false, staleTime: 60_000 });
  const blockedWhy = (id: number) => wishes.data?.blocked.find((b) => b.id === id)?.reason;
  const askedFor = (id: number) => !!wishes.data?.asked_for.includes(id);
  const shown = teams
    .filter((t) => selected.includes(t.id) || t.title.toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => Number(selected.includes(b.id)) - Number(selected.includes(a.id)) || Number(!!blockedWhy(a.id)) - Number(!!blockedWhy(b.id)) || Number(askedFor(b.id)) - Number(askedFor(a.id)) || rank(a.id) - rank(b.id) || (statsFor(b.id)?.visits || 0) - (statsFor(a.id)?.visits || 0));
  return (
    <>
      <label className="bf-search">
        <Icon name="search" />
        <span className="sr-only">Filter cleaners</span>
        <input placeholder="Filter cleaners…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </label>
      <div className="bf-teams">
        {shown.map((t) => {
          const on = selected.includes(t.id);
          const st = statsFor(t.id);
          const avoid = affinity.avoid.some((a) => a.id === t.id);
          const blocked = blockedWhy(t.id);
          const pick = () => {
            if (on) return onChange(selected.filter((x) => x !== t.id));
            if (blocked && !window.confirm(`${blocked}: ${t.title}.\n\nAssign them anyway?`)) return;
            onChange([...selected, t.id]);
          };
          return (
            <button key={t.id} type="button" aria-pressed={on} className={on ? 'bf-team on' : 'bf-team'} onClick={pick}>
              <Avatar name={t.title} size={32} />
              <span className="grow">
                <strong>{t.title}</strong>
                {affinity.preferred?.id === t.id && <span className="chip ok">preferred</span>}
                {avoid && <span className="chip neg">rated unhappy</span>}
                {blocked && <span className="chip neg">{blocked.toLowerCase()}</span>}
                {!blocked && askedFor(t.id) && <span className="chip ok">client asked for them</span>}
                <span className="muted small"> {st ? `${st.visits} visit${st.visits === 1 ? '' : 's'} for this customer · ${st.happy} happy` : customerId ? 'New to this customer' : ''}</span>
              </span>
              {on && <Icon name="check" />}
            </button>
          );
        })}
      </div>
      {selected.some((id) => blockedWhy(id)) && <div className="error">{selected.filter((id) => blockedWhy(id)).map((id) => `${teams.find((t) => t.id === id)?.title || 'This cleaner'}: ${blockedWhy(id)!.toLowerCase()}`).join(' · ')}</div>}
      <div className="muted small">{selected.length ? `${selected.length} selected · Launch27 notifies assigned cleaners` : 'Unassigned: you can assign from the dispatch board later'}</div>
    </>
  );
}

function CustomFieldInput({ field, value, onChange }: { field: FormField; value: number[] | string | undefined; onChange: (v: number[] | string) => void }) {
  const label = (
    <span>
      {stripTags(field.label) || `Field ${field.id}`}
      {field.value_required && <span className="warn"> *</span>}
    </span>
  );
  const options = (field.options || []).filter((o) => o.active);
  switch (field.control_type) {
    case 'drop_down':
    case 'radio_buttons':
      return (
        <label className="block">
          {label}
          <select value={Array.isArray(value) ? value[0] ?? '' : ''} onChange={(e) => onChange(e.target.value ? [Number(e.target.value)] : [])}>
            <option value="">—</option>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      );
    case 'checkboxes': {
      const list = Array.isArray(value) ? value : [];
      return (
        <fieldset className="block">
          <legend>{label}</legend>
          {options.map((o) => (
            <label key={o.id} className="check">
              <input type="checkbox" checked={list.includes(o.id)} onChange={(e) => onChange(e.target.checked ? [...list, o.id] : list.filter((x) => x !== o.id))} /> {o.label}
            </label>
          ))}
        </fieldset>
      );
    }
    case 'checkbox':
      // Launch27 wants the strings "true"/"false" here.
      return (
        <label className="check block">
          <input type="checkbox" checked={value === 'true'} onChange={(e) => onChange(e.target.checked ? 'true' : 'false')} /> {label}
        </label>
      );
    case 'multi_line':
      return (
        <label className="block">
          {label}
          <textarea rows={2} value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />
        </label>
      );
    default:
      return (
        <label className="block">
          {label}
          <input value={typeof value === 'string' ? value : ''} onChange={(e) => onChange(e.target.value)} />
        </label>
      );
  }
}

export function WritesOff() {
  return (
    <div className="card">
      <h2>Editing is turned off</h2>
      <p className="muted">
        The server only lets read requests through to Launch27. Set <code>L27_ALLOW_WRITES=true</code> in <code>.env</code> and restart <code>npm run dev</code> to enable editing.
      </p>
    </div>
  );
}
