// My photo (Support settings): each person uploads their own. The picture is cut to a centred
// square and made small in the browser before it is sent, so it stays a few KB.
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { inbox } from './api';
import { Avatar, photoUrl } from './Customer360';
import { useInboxMe } from './util';

const SIZE = 160;

/** The centred square of a picture: where to cut it from. */
export function squareCrop(width: number, height: number) {
  const side = Math.min(width, height);
  return { sx: Math.round((width - side) / 2), sy: Math.round((height - side) / 2), side };
}

async function shrink(file: File): Promise<{ type: string; data: string }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error("That file isn't a picture this browser can open"));
      i.src = url;
    });
    const { sx, sy, side } = squareCrop(img.naturalWidth, img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = SIZE;
    canvas.height = SIZE;
    canvas.getContext('2d')!.drawImage(img, sx, sy, side, side, 0, 0, SIZE, SIZE);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    return { type: 'image/jpeg', data: dataUrl.slice(dataUrl.indexOf(',') + 1) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function MyPhoto() {
  const me = useInboxMe();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const u = me.data;
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ['inbox'] })]);
  const upload = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const p = await shrink(file);
      await inbox.setPhoto(p.type, p.data);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!u) return <div className="muted">Loading…</div>;
  return (
    <section className="card wf-card">
      <p className="muted small">Shown in a small circle beside the conversations you own, so everyone can see who has what. A clear photo of your face works best; it's cut to a square.</p>
      <div className="my-photo">
        <Avatar name={u.name || u.email} size={72} photo={photoUrl(u.id, u.photo_at)} />
        <div className="actions">
          <button type="button" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Saving…' : u.photo_at ? 'Change photo' : 'Add a photo'}</button>
          {u.photo_at && <button type="button" className="link small danger-link" disabled={busy} onClick={() => inbox.removePhoto().then(refresh)}>Remove</button>}
        </div>
      </div>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/heic" hidden onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
      {error && <div className="error small">{error}</div>}
    </section>
  );
}
