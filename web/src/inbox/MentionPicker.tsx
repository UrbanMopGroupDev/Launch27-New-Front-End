import { useMemo, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import { inbox } from './api';
import { useInboxMe, useMeta } from './util';
import { insertMention, mentionDirectory, mentionOffers, mentionParts, mentionTyping, mentionsToTell, type MentionFinder, type MentionOffer } from './mentions';

// @ in an internal note: typing @ offers the team (and the queues), the same as Complaint
// tracking's comments. Under the box it says who will be told; in the saved note the tags that
// reached someone are highlighted. The server does the telling (notifyMentions).

/** The team and queues a tag can reach. One read, shared with the Assign panel's list. */
export function useMentionTeam() {
  const me = useInboxMe();
  const meta = useMeta();
  const users = useQuery({ queryKey: ['inbox', 'users'], queryFn: inbox.users, staleTime: 60_000 });
  return useMemo(() => {
    const people = users.data || [];
    const queues = (meta.data?.queues || []).map((q) => ({ slug: q.slug, name: q.name }));
    return { users: people, queues, meId: me.data?.id, find: mentionDirectory(people, queues) };
  }, [users.data, meta.data?.queues, me.data?.id]);
}

/**
 * The picker for one note box. `on`: only while writing a note. `before`: the note as saved
 * (editing), so "will be told" lists only people newly tagged.
 * Use: spread `box` on the textarea, call `track` from its onChange, let `onKeyDown` go first
 * (true: it took the key), and render `popup` and `telling` under the textarea (the list sits in
 * the page's flow, so nothing around the box can cut it off).
 */
export function useMentionPicker({ on, text, setText, area, before }: { on: boolean; text: string; setText: (text: string) => void; area: RefObject<HTMLTextAreaElement | null>; before?: string }) {
  const team = useMentionTeam();
  const [caret, setCaret] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const typing = on ? mentionTyping(text, Math.min(caret, text.length)) : null;
  const offers: MentionOffer[] = typing && closedAt !== typing.start ? mentionOffers(team.users, team.queues, typing.query, team.meId) : [];
  const active = Math.min(index, Math.max(0, offers.length - 1));
  const track = (el: HTMLTextAreaElement) => {
    setCaret(el.selectionStart ?? el.value.length);
    setIndex(0);
  };
  const pick = (offer: MentionOffer) => {
    const next = insertMention(text, Math.min(caret, text.length), offer.handle);
    setText(next.text);
    setCaret(next.caret);
    setIndex(0);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(next.caret, next.caret);
    });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!offers.length) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setIndex((active + (e.key === 'ArrowDown' ? 1 : offers.length - 1)) % offers.length);
      return true;
    }
    if ((e.key === 'Enter' && !e.ctrlKey && !e.metaKey) || e.key === 'Tab') {
      e.preventDefault();
      pick(offers[active]);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      setClosedAt(typing ? typing.start : null);
      return true;
    }
    return false;
  };
  // Editing a note low in the conversation: bring the list into view (nothing moves when it already is).
  const showList = (el: HTMLDivElement | null) => el?.scrollIntoView?.({ block: 'nearest' });
  const told = on ? mentionsToTell(text, team.find, team.meId, before) : [];
  const popup: ReactNode = offers.length > 0 && (
    <div className="mention-pop" role="listbox" aria-label="Tag a teammate" ref={showList}>
      {offers.map((o, i) => (
        <button key={o.key} type="button" role="option" aria-selected={i === active} className={i === active ? 'mention-item active' : 'mention-item'} onMouseDown={(e) => { e.preventDefault(); pick(o); }} onMouseEnter={() => setIndex(i)}>
          <b>{o.label}</b> <span className="muted">{o.hint}</span>
        </button>
      ))}
    </div>
  );
  const telling: ReactNode = told.length > 0 && (
    <div className="small mention-telling" role="status">
      {before === undefined ? 'Will notify' : 'Will also notify'} {told.map((name, i) => <span key={name}>{i > 0 && (i === told.length - 1 ? ' and ' : ', ')}<b>{name}</b></span>)} when you save.
    </div>
  );
  const box = {
    onSelect: (e: { currentTarget: HTMLTextAreaElement }) => setCaret(e.currentTarget.selectionStart ?? 0),
    onBlur: () => setClosedAt(typing ? typing.start : null),
    onFocus: () => setClosedAt(null),
  };
  return { box, track, onKeyDown, popup, telling, open: offers.length > 0 };
}

/** A saved note's text with the tags that reached a teammate (or a queue) highlighted. */
export function MentionText({ text, find }: { text: string; find: MentionFinder }) {
  return <>{mentionParts(text, find).map((p, i) => (p.who ? <span key={i} className="mention" title={`Tagged: ${p.who}`}>{p.text}</span> : p.text))}</>;
}
