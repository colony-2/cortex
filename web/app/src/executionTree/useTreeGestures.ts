import { useLayoutEffect, useRef, type Dispatch, type HTMLAttributes, type SetStateAction, type RefObject } from 'react';

type Point = { x: number; y: number };
const distance = (first: Point, second: Point) => Math.hypot(first.x - second.x, first.y - second.y);
const midpoint = (first: Point, second: Point) => ({ x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 });
const PAN_THRESHOLD = 5;

export function useTreeGestures(viewport: RefObject<HTMLDivElement>, pinchEnabled: boolean, zoom: number, setZoom: Dispatch<SetStateAction<number>>): HTMLAttributes<HTMLDivElement> {
  const contacts = useRef(new Map<number, Point>());
  const pan = useRef<{ id: number; start: Point; left: number; top: number; dragging: boolean }>();
  const pinch = useRef<{ ids: [number, number]; distance: number; scale: number; anchor: Point }>();
  const suppressClick = useRef(false);
  const pendingZoom = useRef<{ scale: number; left: number; top: number }>();

  useLayoutEffect(() => {
    const pending = pendingZoom.current;
    if (!pending || pending.scale !== zoom || !viewport.current) return;
    pendingZoom.current = undefined;
    viewport.current.scrollTo(pending.left, pending.top);
  }, [viewport, zoom]);

  const origin = (element: HTMLElement, center: Point) => {
    const rect = element.getBoundingClientRect();
    return { x: center.x - rect.left - element.clientLeft, y: center.y - rect.top - element.clientTop };
  };
  const finish = (id: number, cancelled: boolean) => {
    if (!contacts.current.delete(id)) return;
    if (cancelled) suppressClick.current = true;
    if (pan.current?.id === id) pan.current = undefined;
    if (pinch.current?.ids.includes(id)) pinch.current = undefined;
  };

  return {
    onPointerDown: event => {
      if (event.button !== 0) return;
      const { pointerId, currentTarget, clientX, clientY } = event;
      const points = contacts.current;
      if (!points.size) suppressClick.current = false;
      const point = { x: clientX, y: clientY };
      points.set(pointerId, point);
      if (points.size > 1) {
        pan.current = undefined;
        suppressClick.current = true;
        if (pinchEnabled && points.size === 2 && event.pointerType === 'touch') {
          const [[firstId, first], [secondId, second]] = [...points];
          const center = origin(currentTarget, midpoint(first, second));
          pinch.current = {
            ids: [firstId, secondId], distance: Math.max(1, distance(first, second)), scale: zoom,
            anchor: { x: (currentTarget.scrollLeft + center.x) / zoom, y: (currentTarget.scrollTop + center.y) / zoom },
          };
          for (const id of points.keys()) currentTarget.setPointerCapture(id);
        }
        return;
      }
      const interactive = (event.target as Element).closest('button, a');
      if (!interactive || interactive.matches('.tree-card-select, .tree-wait-reference')) {
        pan.current = { id: pointerId, start: point, left: currentTarget.scrollLeft, top: currentTarget.scrollTop, dragging: false };
      }
    },
    onPointerMove: event => {
      const { pointerId, currentTarget, clientX, clientY } = event;
      if (!contacts.current.has(pointerId)) return;
      const point = { x: clientX, y: clientY };
      contacts.current.set(pointerId, point);
      const gesture = pinch.current;
      if (gesture && gesture.ids.includes(pointerId)) {
        const [first, second] = gesture.ids.map(id => contacts.current.get(id)!);
        const center = origin(currentTarget, midpoint(first, second));
        const scale = Math.min(2, Math.max(.05, gesture.scale * distance(first, second) / gesture.distance));
        const position = { scale, left: gesture.anchor.x * scale - center.x, top: gesture.anchor.y * scale - center.y };
        if (scale === zoom) {
          pendingZoom.current = undefined;
          currentTarget.scrollTo(position.left, position.top);
        } else {
          pendingZoom.current = position;
        }
        setZoom(scale);
        return;
      }
      const start = pan.current;
      if (!start || start.id !== pointerId) return;
      if (!start.dragging) {
        if (distance(start.start, point) < PAN_THRESHOLD) return;
        start.dragging = true;
        suppressClick.current = true;
        currentTarget.setPointerCapture(pointerId);
      }
      currentTarget.scrollTo(start.left + start.start.x - point.x, start.top + start.start.y - point.y);
    },
    onPointerUp: event => finish(event.pointerId, false),
    onPointerCancel: event => finish(event.pointerId, true),
    onLostPointerCapture: event => {
      if (event.target === event.currentTarget) finish(event.pointerId, true);
    },
    onPointerLeave: event => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId) && event.pointerType !== 'touch') finish(event.pointerId, false);
    },
    onClickCapture: event => {
      if (suppressClick.current && event.detail !== 0) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    onDragStart: event => event.preventDefault(),
  };
}
