"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { Eraser, Highlighter, LoaderCircle, Maximize, PenLine, Save, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Tables } from "@/lib/supabase/database.types";

export type MapPoint = { x: number; y: number };
export type MapStroke = {
  id: string;
  tool: "pen" | "highlight" | "eraser";
  color: string;
  size: number;
  points: MapPoint[];
};

export type EditableMapPhoto = Tables<"territory_photos"> & {
  signedUrl: string;
};

type Tool = MapStroke["tool"];

const COLORS = ["#e11d48", "#2563eb", "#16a34a", "#1f2937"];
const TOOL_SIZE: Record<Tool, number> = {
  pen: 0.004,
  highlight: 0.02,
  eraser: 0.035,
};

function drawStroke(
  context: CanvasRenderingContext2D,
  stroke: MapStroke,
  width: number,
  height: number,
) {
  if (stroke.points.length === 0) return;

  context.save();
  context.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
  context.globalAlpha = stroke.tool === "highlight" ? 0.38 : 1;
  context.strokeStyle = stroke.color;
  context.fillStyle = stroke.color;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = stroke.size * Math.min(width, height);

  const first = stroke.points[0];
  if (!first) return;
  if (stroke.points.length === 1) {
    context.beginPath();
    context.arc(first.x * width, first.y * height, context.lineWidth / 2, 0, Math.PI * 2);
    context.fill();
  } else {
    context.beginPath();
    context.moveTo(first.x * width, first.y * height);
    for (const point of stroke.points.slice(1)) {
      context.lineTo(point.x * width, point.y * height);
    }
    context.stroke();
  }
  context.restore();
}

export function drawMapStrokes(
  context: CanvasRenderingContext2D,
  strokes: MapStroke[],
  width: number,
  height: number,
) {
  for (const stroke of strokes) drawStroke(context, stroke, width, height);
}

function drawStrokeSegment(
  context: CanvasRenderingContext2D,
  stroke: MapStroke,
  from: MapPoint,
  to: MapPoint,
  width: number,
  height: number,
) {
  context.save();
  context.globalCompositeOperation = stroke.tool === "eraser" ? "destination-out" : "source-over";
  context.globalAlpha = stroke.tool === "highlight" ? 0.38 : 1;
  context.strokeStyle = stroke.color;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = stroke.size * Math.min(width, height);
  context.beginPath();
  context.moveTo(from.x * width, from.y * height);
  context.lineTo(to.x * width, to.y * height);
  context.stroke();
  context.restore();
}

export function TerritoryMapEditor({
  photo,
  territoryName,
  saving,
  onClose,
  onSave,
}: {
  photo: EditableMapPhoto;
  territoryName: string;
  saving: boolean;
  onClose: () => void;
  onSave: (strokes: MapStroke[]) => Promise<void>;
}) {
  const initialStrokes = Array.isArray(photo.strokes)
    ? (photo.strokes as unknown as MapStroke[])
    : [];
  const [strokes, setStrokes] = useState<MapStroke[]>(initialStrokes);
  const [tool, setTool] = useState<Tool>("pen");
  const [color, setColor] = useState(COLORS[0] ?? "#e11d48");
  const [imageSize, setImageSize] = useState({ width: 4, height: 3 });
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState("");
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activePointer = useRef<number | null>(null);
  const activeStrokeRef = useRef<MapStroke | null>(null);
  const lastPointRef = useRef<MapPoint | null>(null);
  const pendingPointsRef = useRef<MapPoint[]>([]);
  const drawFrameRef = useRef<number | null>(null);
  const savedStrokes = JSON.stringify(initialStrokes);
  const hasChanges = JSON.stringify(strokes) !== savedStrokes;

  const flushPendingPoints = useCallback(() => {
    if (drawFrameRef.current !== null) {
      cancelAnimationFrame(drawFrameRef.current);
      drawFrameRef.current = null;
    }
    const pending = pendingPointsRef.current.splice(0);
    const canvas = canvasRef.current;
    const stroke = activeStrokeRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !stroke || !context) return;
    const bounds = canvas.getBoundingClientRect();
    let previous = lastPointRef.current;
    for (const point of pending) {
      if (previous) drawStrokeSegment(context, stroke, previous, point, bounds.width, bounds.height);
      stroke.points.push(point);
      previous = point;
    }
    lastPointRef.current = previous;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const draw = () => {
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const ratio = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(bounds.width * ratio);
      const pixelHeight = Math.round(bounds.height * ratio);
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      const context = canvas.getContext("2d");
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, bounds.width, bounds.height);
      drawMapStrokes(context, strokes, bounds.width, bounds.height);
      const activeStroke = activeStrokeRef.current;
      if (activeStroke) drawMapStrokes(context, [activeStroke], bounds.width, bounds.height);
    };

    const observer = new ResizeObserver(() => {
      flushPendingPoints();
      draw();
    });
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [flushPendingPoints, strokes, imageSize]);

  const getPoint = useCallback((event: { clientX: number; clientY: number }, canvas: HTMLCanvasElement) => {
    const bounds = canvas.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
      y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
    };
  }, []);

  function startStroke(event: React.PointerEvent<HTMLCanvasElement>) {
    if (saving) return;
    event.preventDefault();
    activePointer.current = event.pointerId;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = getPoint(event, event.currentTarget);
    const next: MapStroke = {
      id: crypto.randomUUID(),
      tool,
      color: tool === "highlight" ? "#facc15" : color,
      size: TOOL_SIZE[tool],
      points: [point],
    };
    activeStrokeRef.current = next;
    lastPointRef.current = point;
    pendingPointsRef.current = [];
    const canvas = event.currentTarget;
    const bounds = canvas.getBoundingClientRect();
    const context = canvas.getContext("2d");
    if (context) drawStroke(context, next, bounds.width, bounds.height);
  }

  function continueStroke(event: React.PointerEvent<HTMLCanvasElement>) {
    if (activePointer.current !== event.pointerId) return;
    const pointerEvents = event.nativeEvent.getCoalescedEvents?.() ?? [event.nativeEvent];
    for (const pointerEvent of pointerEvents) {
      pendingPointsRef.current.push(getPoint(pointerEvent, event.currentTarget));
    }
    if (drawFrameRef.current === null) {
      drawFrameRef.current = requestAnimationFrame(() => {
        drawFrameRef.current = null;
        flushPendingPoints();
      });
    }
  }

  function finishStroke(event: React.PointerEvent<HTMLCanvasElement>) {
    if (activePointer.current !== event.pointerId) return;
    activePointer.current = null;
    flushPendingPoints();
    const completedStroke = activeStrokeRef.current;
    activeStrokeRef.current = null;
    lastPointRef.current = null;
    if (completedStroke) setStrokes((current) => [...current, completedStroke]);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  async function save() {
    setError("");
    try {
      await onSave(strokes);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar as marcações.");
    }
  }

  function close() {
    if (hasChanges && !window.confirm("Há marcações sem salvar. Deseja fechar mesmo assim?")) return;
    onClose();
  }

  const width = imageSize.width;
  const height = imageSize.height;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-slate-950/75 p-3 backdrop-blur-sm sm:p-6" role="presentation">
      <section
        aria-labelledby="map-editor-title"
        aria-modal="true"
        className="mx-auto my-2 grid w-full max-w-6xl gap-4 rounded-3xl border border-border bg-background p-4 shadow-2xl sm:my-6 sm:p-6"
        role="dialog"
      >
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">
              {territoryName} · Foto {photo.slot}
            </p>
            <h2 id="map-editor-title" className="mt-1 text-xl font-bold">Marcar mapa</h2>
            <p className="mt-1 text-sm text-muted-foreground">As marcações são compartilhadas com todo o grupo.</p>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={close} aria-label="Fechar editor">
            <X />
          </Button>
        </header>

        <div className="flex flex-wrap items-center gap-2 rounded-2xl border bg-muted/30 p-2">
          <Button type="button" size="sm" variant={tool === "pen" ? "default" : "outline"} onClick={() => setTool("pen")} aria-pressed={tool === "pen"}>
            <PenLine /> Caneta
          </Button>
          <Button type="button" size="sm" variant={tool === "highlight" ? "default" : "outline"} onClick={() => setTool("highlight")} aria-pressed={tool === "highlight"}>
            <Highlighter /> Marca-texto
          </Button>
          <Button type="button" size="sm" variant={tool === "eraser" ? "default" : "outline"} onClick={() => setTool("eraser")} aria-pressed={tool === "eraser"}>
            <Eraser /> Borracha
          </Button>
          <span className="mx-1 h-6 border-l" aria-hidden="true" />
          <div className="flex items-center gap-1" aria-label="Cor da caneta">
            {COLORS.map((option) => (
              <button
                key={option}
                aria-label={`Cor ${option}`}
                aria-pressed={color === option}
                className={`size-7 rounded-full border-2 ${color === option ? "border-foreground ring-2 ring-ring ring-offset-2" : "border-white"}`}
                onClick={() => { setColor(option); setTool("pen"); }}
                style={{ backgroundColor: option }}
                type="button"
              />
            ))}
          </div>
          <Button type="button" size="sm" variant="outline" onClick={() => setStrokes((current) => current.slice(0, -1))} disabled={strokes.length === 0 || saving}>
            <Undo2 /> Desfazer
          </Button>
          <span className="ml-auto text-xs text-muted-foreground">{strokes.length} marcações</span>
        </div>

        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-xs text-muted-foreground">Zoom da foto</span>
          <Button type="button" size="icon" variant="outline" onClick={() => setZoom((value) => Math.max(1, Number((value - 0.25).toFixed(2))))} disabled={zoom <= 1} aria-label="Reduzir zoom">
            <ZoomOut />
          </Button>
          <span className="min-w-12 text-center text-sm tabular-nums" aria-live="polite">{Math.round(zoom * 100)}%</span>
          <Button type="button" size="icon" variant="outline" onClick={() => setZoom((value) => Math.min(4, Number((value + 0.25).toFixed(2))))} disabled={zoom >= 4} aria-label="Aumentar zoom">
            <ZoomIn />
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setZoom(1)} disabled={zoom === 1} className="gap-2">
            <Maximize /> Ajustar
          </Button>
        </div>

        <div className="max-h-[68vh] overflow-auto overscroll-contain rounded-2xl bg-slate-950 p-2 sm:p-4">
          <div className="min-w-full">
            <div
              className="relative mx-auto overflow-hidden touch-none"
              style={{
                aspectRatio: `${width} / ${height}`,
                width: `min(calc(100% * ${zoom}), calc(64vh * ${width / height} * ${zoom}))`,
              }}
            >
              <Image
                alt={`Mapa do território ${territoryName}, foto ${photo.slot}`}
                className="select-none object-fill"
                draggable={false}
                fill
                onLoad={(event) => {
                  const image = event.currentTarget;
                  if (image.naturalWidth && image.naturalHeight) {
                    setImageSize({ width: image.naturalWidth, height: image.naturalHeight });
                  }
                }}
                sizes="(max-width: 768px) 100vw, 80vw"
                src={photo.signedUrl}
                unoptimized
              />
              <canvas
                aria-label="Área de desenho sobre o mapa"
                className="absolute inset-0 size-full cursor-crosshair touch-none"
                onPointerCancel={finishStroke}
                onPointerDown={startStroke}
                onPointerMove={continueStroke}
                onPointerUp={finishStroke}
                ref={canvasRef}
              />
            </div>
          </div>
        </div>

        {error && <p className="rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
        <footer className="flex flex-col-reverse justify-between gap-2 sm:flex-row sm:items-center">
          <Button type="button" variant="ghost" onClick={close}>Fechar</Button>
          <Button type="button" onClick={() => void save()} disabled={!hasChanges || saving} className="gap-2">
            {saving ? <LoaderCircle className="animate-spin" /> : <Save />}
            {saving ? "Salvando…" : "Salvar marcações"}
          </Button>
        </footer>
      </section>
    </div>
  );
}
