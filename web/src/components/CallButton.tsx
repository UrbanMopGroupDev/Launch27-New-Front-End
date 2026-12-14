import { useMeta } from '../inbox/util';
import { dial, type DialTarget } from '../inbox/dial';
import { Icon } from './Icon';

// Call a customer or cleaner. With RingCentral set up, the call rings through the in-app
// softphone (and gets logged); otherwise it opens the device's own dialer (tel: link).
// `to` says who is being called: their name shows on the call in the phone, and the call is
// logged on their timeline with their name.
export function CallButton({ phone, label = 'Call', className = 'secondary', to }: { phone?: string | null; label?: string; className?: string; to?: DialTarget | null }) {
  const meta = useMeta();
  if (!phone) return null;
  if (meta.data?.ringcentral) {
    // Real logins in dev/QA: no click-to-call from test data (dial in the widget by hand).
    if (meta.data.ringcentral.record === false) return null;
    return (
      <button type="button" className={className} onClick={() => dial(phone, to)} title={to?.name ? `Call ${to.name}` : undefined}>
        <Icon name="voice" /> {label}
      </button>
    );
  }
  const digits = phone.replace(/[^\d+]/g, '');
  return (
    <a className={className === 'secondary' ? 'button secondary-link' : 'button'} href={`tel:${digits.startsWith('+') || digits.length !== 10 ? digits : `+1${digits}`}`}>
      <Icon name="voice" /> {label}
    </a>
  );
}
