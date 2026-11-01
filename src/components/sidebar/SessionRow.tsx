import { useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Check, Copy, FolderInput, MoreHorizontal, Pencil, RefreshCw, Trash2 } from 'lucide-react';
import { CheckSquare } from '@/components/ui/check-square';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  duplicateSession,
  listFolders,
  moveSessionToFolder,
  renameSession,
} from '@/db/repo';
import type { Session } from '@/db/types';
import { generateTitle } from '@/lib/autotitle';
import { trashSessions } from '@/lib/session-actions';
import { formatStamp } from '@/lib/time';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/store/ui';
import { InlineEdit } from './InlineEdit';

export function SessionRow({
  session,
  onSelect,
}: {
  session: Session;
  onSelect: (shift: boolean) => void;
}) {
  const activeId = useUiStore((s) => s.activeSessionId);
  const setActive = useUiStore((s) => s.setActiveSession);
  const setActivePreset = useUiStore((s) => s.setActivePreset);
  const folders = useLiveQuery(() => listFolders(), [], []);
  const [editing, setEditing] = useState(false);
  // A dropdown item's click can land on this row after the menu unmounts.
  const swallowClick = useRef(false);
  const armSwallow = () => {
    swallowClick.current = true;
  };

  const selecting = useUiStore((s) => s.chatSelectMode);
  const checked = useUiStore((s) => !!s.selectedChats[session.id]);

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: `S:${session.id}` });

  const isActive = activeId === session.id;

  const onDelete = async () => {
    await trashSessions([session.id]);
  };

  const onDuplicate = async () => {
    const copy = await duplicateSession(session.id);
    if (!copy) return;
    setActivePreset(copy.folderId);
    setActive(copy.id);
  };

  const onRowClick = (e: React.MouseEvent | React.KeyboardEvent) => {
    if (swallowClick.current) {
      swallowClick.current = false;
      return;
    }
    if (editing) return;
    if (selecting || e.shiftKey || e.ctrlKey || e.metaKey) {
      onSelect(e.shiftKey);
    } else {
      setActivePreset(session.folderId);
      setActive(session.id);
    }
  };

  const stop = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...(selecting ? {} : attributes)}
      {...(selecting ? {} : listeners)}
      role="button"
      tabIndex={0}
      onClick={onRowClick}
      onDoubleClick={() => !selecting && setEditing(true)}
      // Only Enter on the row itself: menu items and the trigger re-dispatch
      // Enter as a click and let the keydown bubble here through the portal.
      onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && onRowClick(e)}
      className={cn(
        'group flex cursor-pointer select-none items-start justify-between gap-2 py-2 pl-12 pr-6 outline-none transition-colors',
        isDragging && 'opacity-50',
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-3">
          {selecting ? (
            <CheckSquare checked={checked} />
          ) : (
            <span
              className={cn(
                'size-2 shrink-0 border transition-colors',
                isActive
                  ? 'border-primary bg-primary'
                  : 'border-muted-foreground/40',
              )}
            />
          )}

          {editing ? (
            <InlineEdit
              value={session.title}
              onCommit={(v) => {
                void renameSession(session.id, v);
                setEditing(false);
              }}
              onCancel={() => setEditing(false)}
            />
          ) : (
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-[15px] transition-colors',
                isActive
                  ? 'font-medium text-foreground'
                  : 'text-muted-foreground group-hover:text-foreground',
              )}
            >
              {session.title}
            </span>
          )}
        </div>

        {!editing && !selecting && (
          <time
            dateTime={new Date(session.updatedAt).toISOString()}
            className="label-mono whitespace-nowrap pl-5 tabular-nums text-muted-foreground/50"
          >
            {formatStamp(session.updatedAt)}
          </time>
        )}
      </div>

      {!editing && !selecting && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              onPointerDown={stop}
              onClick={stop}
              aria-label="Chat options"
              className="flex size-6 shrink-0 items-center justify-center text-muted-foreground opacity-0 transition hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onSelect={() => {
                armSwallow();
                setTimeout(() => setEditing(true), 0);
              }}
            >
              <Pencil />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                armSwallow();
                void generateTitle(session.id);
              }}
            >
              <RefreshCw />
              Regenerate title
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                armSwallow();
                void onDuplicate();
              }}
            >
              <Copy />
              Duplicate
            </DropdownMenuItem>
            {folders.length > 1 && (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <FolderInput />
                  Move to preset
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {folders.map((f) => (
                    <DropdownMenuItem
                      key={f.id}
                      disabled={f.id === session.folderId}
                      onSelect={() => {
                        armSwallow();
                        void moveSessionToFolder(session.id, f.id);
                      }}
                    >
                      {f.id === session.folderId ? (
                        <Check />
                      ) : (
                        <span className="size-4" />
                      )}
                      <span className="min-w-0 truncate">{f.name}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
            <DropdownMenuItem
              destructive
              onSelect={() => {
                armSwallow();
                void onDelete();
              }}
            >
              <Trash2 />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
