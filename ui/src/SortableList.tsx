// A list you can reorder by dragging, or with the keyboard: Space, arrows, Space.
import { useEffect, useState, type ReactNode } from "react";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { GripVertical } from "lucide-react";
import { cn } from "@/lib/utils";

function Row({ id, place, children }: { id: string; place: number; children: ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <li ref={setNodeRef} onPointerDown={listeners?.onPointerDown as React.PointerEventHandler | undefined} style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn("flex h-11 cursor-grab items-center gap-2.5 border-b bg-card pr-3 pl-1.5 last:border-b-0", isDragging && "relative z-10 rounded-lg border shadow-md")}>
      <button ref={setActivatorNodeRef} {...attributes} onKeyDown={listeners?.onKeyDown as React.KeyboardEventHandler | undefined} aria-label={`Move ${id}`}
        className="flex h-8 touch-none items-center gap-1 rounded-md px-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50">
        <GripVertical className="size-3.5" /><span className="w-3 text-center text-xs tabular-nums">{place}</span>
      </button>
      {children}
    </li>
  );
}

export function SortableList({ names, onOrder, children }: { names: string[]; onOrder: (names: string[]) => Promise<unknown>; children: (name: string) => ReactNode }) {
  const [shown, setShown] = useState(names), key = names.join("\n");
  useEffect(() => setShown(names), [key]);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 3 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const list = shown.filter(n => names.includes(n));
  const end = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const next = arrayMove(list, list.indexOf(String(active.id)), list.indexOf(String(over.id)));
    setShown(next);
    onOrder(next).then(ok => ok === false && setShown(names));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={end}>
      <SortableContext items={list} strategy={verticalListSortingStrategy}>
        <ol>{list.map((name, i) => <Row key={name} id={name} place={i + 1}>{children(name)}</Row>)}</ol>
      </SortableContext>
    </DndContext>
  );
}
