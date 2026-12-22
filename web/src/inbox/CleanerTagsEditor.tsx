// Edit a cleaner's Launch27 tags from their profile (docs/cleaner-tags.md). Tags are picked from
// Launch27's own list; nothing is sent until Save.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cleanerTags, saveCleanerTags, type CleanerTag } from '../schedule/api';
import { addable, tagChange } from '../lib/tagChange';

export function CleanerTagsEditor({ cleanerId, onClose }: { cleanerId: number; onClose: () => void }) {
  const queryClient = useQueryClient();
  const q = useQuery({ queryKey: ['cleaner-tags', cleanerId], queryFn: () => cleanerTags(cleanerId), retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false });
  const [picked, setPicked] = useState<CleanerTag[] | null>(null); // null until something is changed
  const [typed, setTyped] = useState('');
  const save = useMutation({
    mutationFn: (change: { add: number[]; remove: number[] }) => saveCleanerTags(cleanerId, change),
    onSuccess: onClose,
    // After a failure too: Launch27 may hold something else now.
    onSettled: () => { for (const key of ['cleaner-tags', 'schedule', 'teams', 'teams-page', 'l27']) void queryClient.invalidateQueries({ queryKey: [key] }); },
  });
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  if (!q.data) return <p className="muted small">Loading tags from Launch27…</p>;
  const { tags: current, all, l27_url: link } = q.data;
  const locked = !q.data.writes;
  const chosen = picked ?? current;
  const change = tagChange(current, chosen);
  const dirty = change.add.length + change.remove.length > 0;
  const found = addable(all, chosen, typed);
  const add = (t: CleanerTag) => { setPicked([...chosen, t]); setTyped(''); };
  return (
    <div className="cp-tags-edit" data-unsaved={dirty ? 'true' : undefined}>
      {locked && (
        <p className="small warn">
          Changes to Launch27 are turned off here. Change tags <a href={link} target="_blank" rel="noreferrer">in Launch27</a> for now.
        </p>
      )}
      <div className="cp-tags" aria-label="Tags">
        {chosen.map((t) => (
          <span key={t.id} className={change.add.includes(t.id) ? 'cp-tag new' : 'cp-tag'}>
            {t.name}
            {!locked && <button type="button" disabled={save.isPending} onClick={() => setPicked(chosen.filter((x) => x.id !== t.id))} aria-label={`Remove ${t.name}`}>×</button>}
          </span>
        ))}
        {current.filter((t) => change.remove.includes(t.id)).map((t) => (
          <span key={t.id} className="cp-tag gone">
            {t.name}
            <button type="button" disabled={save.isPending} onClick={() => setPicked([...chosen, t])} aria-label={`Keep ${t.name}`}>↺</button>
          </span>
        ))}
        {!chosen.length && !change.remove.length && <span className="muted small">No tags.</span>}
      </div>
      {!locked && (
        <>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Find a tag to add" aria-label="Find a tag to add" disabled={save.isPending} />
          <div className="cp-tags cp-tags-found">
            {found.map((t) => <button key={t.id} type="button" className="secondary small" disabled={save.isPending} onClick={() => add(t)}>+ {t.name}</button>)}
            {!found.length && <span className="muted small">No other tag matches. New tags are made in Launch27, under Tags.</span>}
          </div>
          <p className="muted small">Saved in Launch27. Tags about pets, smoking and who not to pair with change who is suggested for a visit.</p>
        </>
      )}
      {save.error && <div className="error">{(save.error as Error).message}</div>}
      <div className="actions">
        {!locked && <button type="button" disabled={!dirty || save.isPending} onClick={() => save.mutate(change)}>{save.isPending ? 'Saving…' : 'Save tags'}</button>}
        <button type="button" className="secondary" disabled={save.isPending} onClick={onClose}>{locked ? 'Close' : 'Cancel'}</button>
      </div>
    </div>
  );
}
