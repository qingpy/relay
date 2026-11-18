import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { CheckSquare } from '@/components/ui/check-square';
import { confirmMessageDelete } from '@/components/ui/confirm';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Marginalia } from '@/components/ui/marginalia';
import {
  getMessages,
  getSession,
  setCurrentLeaf,
  setMessagePinned,
  spliceMessage,
} from '@/db/repo';
import type { Message } from '@/db/types';
import { partsText } from '@/lib/conversation';
import {
  activePath,
  asidesUnder,
  segmentTree,
  stitchedMain,
  visibleLeafOf,
  type Segment,
} from '@/lib/tree';
import { cn, rangeBetween } from '@/lib/utils';
import { useUiStore } from '@/store/ui';

function snippet(m: Message): string {
  if (m.role === 'divider') return 'Context cleared';
  const text = partsText(m.content).replace(/\s+/g, ' ').trim();
  if (text) return text;
  if (m.reasoning) return 'Thinking…';
  if (m.toolCalls?.length) return 'Tool call';
  if (m.error) return 'Error';
  return '(empty)';
}

function roleTag(m: Message): string {
  return m.role === 'user' ? 'You' : m.role === 'assistant' ? 'AI' : '';
}

function rootOf(messages: Message[], id: string): Message | undefined {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const seen = new Set<string>();
  let m = byId.get(id);
  while (m?.parentId && byId.has(m.parentId) && !seen.has(m.id)) {
    seen.add(m.id);
    m = byId.get(m.parentId);
  }
  return m;
}

/** Live turns hang under this Clear. */
function trunkLive(messages: Message[], dividerId: string): boolean {
  return messages.some(
    (m) =>
      !m.deletedAt &&
      !m.aside &&
      m.role !== 'divider' &&
      rootOf(messages, m.id)?.id === dividerId,
  );
}

/** Live turns sit in the stitched history above this Clear. */
function hasHistory(messages: Message[], d: Message): boolean {
  return stitchedMain(messages, d.id).some(
    (m) => m.id !== d.id && !m.deletedAt && m.role !== 'divider',
  );
}

/** Remove the asides hanging from `id`, replies before their question. */
async function spliceAsides(messages: Message[], id: string) {
  for (const a of asidesUnder(messages, id).reverse()) {
    await spliceMessage(a.id, { force: true });
  }
}

function walkSegments(tree: Segment[], fn: (s: Segment) => void) {
  const walk = (s: Segment) => {
    fn(s);
    for (const c of s.children) walk(c);
  };
  for (const s of tree) walk(s);
}

function expandableIds(tree: Segment[]): string[] {
  const ids: string[] = [];
  walkSegments(tree, (s) => {
    if (s.messages.length > 1) ids.push(s.id);
  });
  return ids;
}

function allMessageIds(tree: Segment[]): string[] {
  const ids: string[] = [];
  walkSegments(tree, (s) => {
    for (const m of s.messages) ids.push(m.id);
  });
  return ids;
}

/**
 * Branch map: a modal skeleton of the conversation tree. Each row is a linear
 * stretch between forks. Context dividers are omitted; their kids become
 * first-level trees. Pinned turns
 * stay visible in a collapsed stretch without changing fold/select of the head.
 * Select mode: click toggles a message (a collapsed head toggles the whole
 * stretch); shift-click extends the range. Delete splices those turns with
 * the asides hanging from them, plus any Clear left with nothing after it or
 * nothing before it.
 */
export function TreeMap({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false);
  const requestLocate = useUiStore((s) => s.requestLocate);

  const all = useLiveQuery(
    () => (open ? getMessages(sessionId) : Promise.resolve([])),
    [sessionId, open],
    [],
  );
  const session = useLiveQuery(
    () => (open ? getSession(sessionId) : undefined),
    [sessionId, open],
  );

  const tree = useMemo(() => segmentTree(all), [all]);
  const activeSet = useMemo(
    () => new Set(activePath(all, session?.currentLeafId).map((m) => m.id)),
    [all, session?.currentLeafId],
  );
  const canExpand = useMemo(() => expandableIds(tree), [tree]);
  const messageIds = useMemo(() => allMessageIds(tree), [tree]);

  const [expanded, setExpanded] = useState<Record<string, true>>({});
  const [selectMode, setSelectMode] = useState(false);
  const [sel, setSel] = useState<Record<string, true>>({});
  // Only ids still on the map count (deleted turns drop out of `sel`'s view).
  const selIds = useMemo(() => messageIds.filter((id) => sel[id]), [messageIds, sel]);
  const selCount = selIds.length;
  const deleting = useRef(false);
  const allChecked = messageIds.length > 0 && selCount === messageIds.length;
  const anchorRef = useRef<string | null>(null);

  useEffect(() => {
    anchorRef.current = null;
  }, [selectMode]);

  const reset = (v: boolean) => {
    setOpen(v);
    if (!v) {
      setSel({});
      setExpanded({});
      setSelectMode(false);
    }
  };

  const exitSelect = () => {
    setSelectMode(false);
    setSel({});
  };

  const show = (m: Message) => {
    if (!activeSet.has(m.id))
      void setCurrentLeaf(sessionId, visibleLeafOf(all, m.id));
    requestLocate(m.id);
    reset(false);
  };

  const toggleExpand = (id: string) =>
    setExpanded((s) => {
      const next = { ...s };
      if (next[id]) delete next[id];
      else next[id] = true;
      return next;
    });

  const allExpanded = canExpand.every((id) => expanded[id]);
  const expandAll = () =>
    setExpanded(Object.fromEntries(canExpand.map((id) => [id, true])));
  const collapseAll = () => setExpanded({});

  const selectAt = (ids: string[], shift: boolean) => {
    const range = shift ? rangeBetween(messageIds, anchorRef.current, ids) : null;
    setSel((s) => {
      const next = { ...s };
      if (range) {
        for (const id of range) next[id] = true;
        return next;
      }
      const allOn = ids.length > 0 && ids.every((id) => next[id]);
      if (allOn) for (const id of ids) delete next[id];
      else for (const id of ids) next[id] = true;
      return next;
    });
    anchorRef.current = ids[0] ?? null;
  };

  const deleteSelected = async () => {
    const ids = selIds;
    if (ids.length === 0 || deleting.current) return;
    deleting.current = true;
    try {
      if (!(await confirmMessageDelete(ids.length))) return;
      const trunks = new Set<string>();
      for (const id of ids) {
        const r = rootOf(all, id);
        if (r?.role === 'divider' && !r.deletedAt) trunks.add(r.id);
      }
      const cuts = new Set(
        all
          .filter((d) => d.role === 'divider' && !d.deletedAt && hasHistory(all, d))
          .map((d) => d.id),
      );
      for (const id of ids) {
        await spliceAsides(all, id);
        await spliceMessage(id);
      }
      // A Clear goes when the selection empties either side of it: the trunk
      // after it, or the history it cut.
      for (const id of new Set([...trunks, ...cuts])) {
        const now = await getMessages(sessionId);
        const d = now.find((m) => m.id === id);
        if (!d || d.deletedAt) continue;
        if (trunks.has(id) && !trunkLive(now, id)) {
          await spliceAsides(now, id);
          await spliceMessage(id);
        } else if (cuts.has(id) && !hasHistory(now, d)) {
          await spliceMessage(id, { force: true });
        }
      }
      setSel({});
    } finally {
      deleting.current = false;
    }
  };

  return (
    <Dialog open={open} onOpenChange={reset}>
      <DialogTrigger asChild>
        <Marginalia active={open}>Map</Marginalia>
      </DialogTrigger>
      <DialogContent
        className="flex max-h-[85vh] max-w-2xl flex-col gap-0 overflow-hidden p-0"
        aria-describedby={undefined}
        onEscapeKeyDown={(e) => {
          if (selectMode) {
            e.preventDefault();
            exitSelect();
          }
        }}
      >
        <DialogHeader className="border-b border-border px-6 py-4 pr-16">
          <div className="flex items-center gap-3">
            <DialogTitle>Map</DialogTitle>
            {selectMode && (
              <span className="label-mono tabular-nums text-muted-foreground">
                {selCount} selected
              </span>
            )}
            <div className="ml-auto flex items-center gap-3">
              {canExpand.length > 0 && (
                <>
                  <Marginalia onClick={allExpanded ? collapseAll : expandAll}>
                    {allExpanded ? 'Collapse all' : 'Expand all'}
                  </Marginalia>
                  <span className="text-muted-foreground/30">·</span>
                </>
              )}
              {selectMode ? (
                <>
                  <Marginalia
                    onClick={() =>
                      setSel(
                        allChecked
                          ? {}
                          : Object.fromEntries(messageIds.map((id) => [id, true])),
                      )
                    }
                  >
                    {allChecked ? 'None' : 'All'}
                  </Marginalia>
                  <span className="text-muted-foreground/30">·</span>
                  <Marginalia
                    disabled={selCount === 0}
                    onClick={() => void deleteSelected()}
                  >
                    Delete
                  </Marginalia>
                  <span className="text-muted-foreground/30">·</span>
                  <Marginalia onClick={exitSelect}>Done</Marginalia>
                </>
              ) : (
                <Marginalia
                  onClick={() => setSelectMode(true)}
                  disabled={messageIds.length === 0}
                >
                  Select
                </Marginalia>
              )}
            </div>
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
          {tree.length === 0 ? (
            <p className="px-2 py-8 text-center text-sm text-muted-foreground">
              No messages yet.
            </p>
          ) : (
            tree.map((seg) => (
              <BranchRow
                key={seg.id}
                seg={seg}
                activeSet={activeSet}
                currentLeafId={session?.currentLeafId}
                expanded={expanded}
                selectMode={selectMode}
                sel={sel}
                onSelect={selectAt}
                onExpand={toggleExpand}
                onShow={show}
              />
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function BranchRow({
  seg,
  activeSet,
  currentLeafId,
  expanded,
  selectMode,
  sel,
  onSelect,
  onExpand,
  onShow,
}: {
  seg: Segment;
  activeSet: Set<string>;
  currentLeafId?: string;
  expanded: Record<string, true>;
  selectMode: boolean;
  sel: Record<string, true>;
  onSelect: (ids: string[], shift: boolean) => void;
  onExpand: (id: string) => void;
  onShow: (m: Message) => void;
}) {
  const head = seg.messages[0];
  const n = seg.messages.length;
  const open = !!expanded[seg.id];
  const collapsed = n > 1 && !open;
  const groupOn = collapsed
    ? seg.messages.reduce((c, m) => c + (sel[m.id] ? 1 : 0), 0)
    : 0;
  const checked = collapsed ? groupOn === n : !!sel[head.id];
  const partial = collapsed && groupOn > 0 && groupOn < n;
  const onPath = seg.messages.some((m) => activeSet.has(m.id));
  const here = seg.messages.some((m) => m.id === currentLeafId);
  const divider = head.role === 'divider';

  const onRow = (m: Message, shift: boolean) => {
    if (!selectMode) {
      onShow(m);
      return;
    }
    const ids =
      collapsed && m.id === head.id ? seg.messages.map((x) => x.id) : [m.id];
    onSelect(ids, shift);
  };

  return (
    <div>
      <div
        className={cn(
          'group flex cursor-pointer select-none items-center gap-2 py-1.5 pr-1 text-sm transition-colors hover:bg-accent/60',
          divider && 'italic',
          onPath ? 'text-foreground' : 'text-muted-foreground',
          (checked || partial) && 'bg-primary/5',
          here && !checked && !partial && 'bg-accent',
        )}
        onClick={(e) => onRow(head, e.shiftKey)}
      >
        {n > 1 ? (
          <button
            type="button"
            aria-label={open ? 'Collapse' : 'Expand'}
            onClick={(e) => {
              e.stopPropagation();
              onExpand(seg.id);
            }}
            className="flex w-3 shrink-0 justify-center font-mono text-[0.7rem] text-muted-foreground/60 hover:text-foreground"
          >
            {open ? '▾' : '▸'}
          </button>
        ) : (
          <span className="w-3 shrink-0" />
        )}
        {selectMode && <CheckSquare checked={checked} partial={partial} />}
        {!divider && (
          <span
            className={cn(
              'label-mono inline-flex w-7 shrink-0 items-center',
              head.role === 'user' ? 'text-primary' : 'text-foreground',
            )}
          >
            {roleTag(head)}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate">{snippet(head)}</span>
        {n > 1 && (
          <span className="label-mono shrink-0 tabular-nums text-muted-foreground/50">
            {n}
          </span>
        )}
        {head.pinned && (
          <span className="label-mono shrink-0 text-[10px] text-primary">
            pin
          </span>
        )}
        {here && (
          <span className="label-mono shrink-0 text-[10px] text-primary">
            now
          </span>
        )}
        {!selectMode && (
          <>
            <Marginalia
              className="opacity-0 group-hover:opacity-100"
              onClick={(e) => {
                e.stopPropagation();
                onShow(head);
              }}
            >
              Show
            </Marginalia>
            {!divider && (
              <Marginalia
                className="opacity-0 group-hover:opacity-100"
                active={!!head.pinned}
                onClick={(e) => {
                  e.stopPropagation();
                  void setMessagePinned(head.id, !head.pinned);
                }}
              >
                {head.pinned ? 'Unpin' : 'Pin'}
              </Marginalia>
            )}
          </>
        )}
      </div>

      {collapsed &&
        seg.messages
          .slice(1)
          .filter((m) => m.pinned)
          .map((m) => (
            <MapInnerRow
              key={m.id}
              m={m}
              currentLeafId={currentLeafId}
              selectMode={selectMode}
              sel={sel}
              onRow={onRow}
              alignHead
            />
          ))}

      {(open && n > 1) || seg.children.length > 0 ? (
        <div className="ml-5 border-l border-border pl-3">
          {open &&
            n > 1 &&
            seg.messages.slice(1).map((m) => (
              <MapInnerRow
                key={m.id}
                m={m}
                currentLeafId={currentLeafId}
                selectMode={selectMode}
                sel={sel}
                onRow={onRow}
              />
            ))}
          {seg.children.map((child) => (
            <BranchRow
              key={child.id}
              seg={child}
              activeSet={activeSet}
              currentLeafId={currentLeafId}
              expanded={expanded}
              selectMode={selectMode}
              sel={sel}
              onSelect={onSelect}
              onExpand={onExpand}
              onShow={onShow}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function MapInnerRow({
  m,
  currentLeafId,
  selectMode,
  sel,
  onRow,
  alignHead,
}: {
  m: Message;
  currentLeafId?: string;
  selectMode: boolean;
  sel: Record<string, true>;
  onRow: (m: Message, shift: boolean) => void;
  alignHead?: boolean;
}) {
  return (
    <div
      onClick={(e) => onRow(m, e.shiftKey)}
      className={cn(
        'group/in flex cursor-pointer select-none items-center gap-2 py-1 pr-1 text-sm transition-colors hover:bg-accent/60',
        sel[m.id]
          ? 'bg-primary/5 text-foreground'
          : m.id === currentLeafId
            ? 'text-foreground'
            : 'text-muted-foreground',
      )}
    >
      {alignHead && <span className="w-3 shrink-0" />}
      {selectMode && <CheckSquare checked={!!sel[m.id]} />}
      <span className="label-mono inline-flex w-7 shrink-0 items-center">
        {roleTag(m)}
      </span>
      <span className="min-w-0 flex-1 truncate">{snippet(m)}</span>
      {m.pinned && (
        <span className="label-mono shrink-0 text-[10px] text-primary">pin</span>
      )}
      {!selectMode && (
        <Marginalia
          className="opacity-0 group-hover/in:opacity-100"
          active={!!m.pinned}
          onClick={(e) => {
            e.stopPropagation();
            void setMessagePinned(m.id, !m.pinned);
          }}
        >
          {m.pinned ? 'Unpin' : 'Pin'}
        </Marginalia>
      )}
    </div>
  );
}
