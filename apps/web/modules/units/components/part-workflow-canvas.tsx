"use client";

import type { UnitPanelDetail } from "@smsystem/contracts/unit-panel";
import { BaseEdge, Handle, Position, ReactFlow, ReactFlowProvider, useReactFlow, type EdgeProps, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useMemo, useState } from "react";
import { humanizeCodeLabel } from "@/shared/format/humanize";
import { buildPartWorkflow, partActivityLabels, type PartWorkflowNode } from "../part-workflow";
import { PartActivityDetail } from "./part-activity-detail";
import { partHours } from "../part-tree";

function ActivityNode({ data }: NodeProps<PartWorkflowNode>) {
  return (
    <div className="w-[280px] border border-border bg-card text-foreground shadow-sm">
      <Handle type="target" position={Position.Left} />
      <button type="button" className="nodrag nopan block min-h-[150px] w-full p-3 text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary" title={data.title}>
        <span className="block text-xs text-muted-foreground">{partActivityLabels[data.kind]}</span>
        <strong className="mt-2 line-clamp-3 break-words text-sm font-semibold">{data.title}</strong>
        {data.status ? <span className="mt-2 block text-sm text-muted-foreground">{humanizeCodeLabel(data.status === "READY_QC" ? "QC_READY" : data.status)}</span> : null}
        {data.kind === "COUNTDOWN" ? <span className="mt-2 block text-xs text-muted-foreground">Target {partHours(data.targetHours)} · Aktual {partHours(data.actualHours)} · Sisa {partHours(data.remainingHours)}<br />Progres {data.progressPercent == null ? "-" : `${data.progressPercent}%`}</span> : null}
      </button>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
const nodeTypes = { activity: ActivityNode };

function PartEdge({ id, sourceX, sourceY, targetX, targetY, style }: EdgeProps) {
  // Jalur melewati celah di atas baris agar tidak tampak berasal dari kotak lain.
  const path = `M ${sourceX} ${sourceY} H ${sourceX + 20} V ${targetY - 95} H ${targetX - 20} V ${targetY} H ${targetX}`;
  return <BaseEdge id={id} path={path} style={style} />;
}
const edgeTypes = { part: PartEdge };

function ViewControls() {
  const flow = useReactFlow();
  return <div className="flex flex-wrap gap-1 border-t border-border bg-card p-1 text-sm text-foreground">
    <button type="button" className="min-h-11 px-3 hover:bg-muted" onClick={() => void flow.zoomIn()}>Perbesar</button>
    <button type="button" className="min-h-11 px-3 hover:bg-muted" onClick={() => void flow.zoomOut()}>Perkecil</button>
    <button type="button" className="min-h-11 px-3 hover:bg-muted" onClick={() => void flow.fitView({ padding: 0.15, maxZoom: 1 })}>Lihat semua</button>
  </div>;
}

export default function PartWorkflowCanvas({ detail }: { detail: UnitPanelDetail }) {
  const graph = useMemo(() => buildPartWorkflow(detail), [detail]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = detail.activities.find(activity => `${activity.type}:${activity.id}` === selectedId);
  return <ReactFlowProvider>
    <div className="h-[360px] w-full border-t border-border bg-background sm:h-[480px]" role="region" aria-label={`Alur kerja ${detail.panel.name}`}>
      <ReactFlow nodes={graph.nodes} edges={graph.edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onNodeClick={(_, node) => setSelectedId(node.id)} nodesDraggable={false} nodesConnectable={false} edgesReconnectable={false}
        nodesFocusable={false} edgesFocusable={false} elementsSelectable={false} deleteKeyCode={null}
        fitView fitViewOptions={{ padding: 0.15, minZoom: 0.85, maxZoom: 1 }} minZoom={0.1} maxZoom={2} preventScrolling={false}
        defaultEdgeOptions={{ style: { stroke: "var(--muted-foreground)" }, labelStyle: { fill: "var(--foreground)" }, labelBgStyle: { fill: "var(--card)" } }}
        style={{ background: "var(--background)", color: "var(--foreground)" }}>
      </ReactFlow>
    </div>
    <ViewControls />
    <div aria-live="polite" className="border-t border-border p-4 text-sm">
      {selected && selected.type !== "COUNTDOWN" ? <>
        <PartActivityDetail key={`${selected.type}:${selected.id}`} activity={selected} />
      </> : <p className="break-words text-muted-foreground">{selectedId ? detail.panel.name : "Geser area untuk menjelajah. Gunakan Perbesar agar tulisan lebih mudah dibaca."}</p>}
    </div>
  </ReactFlowProvider>;
}
