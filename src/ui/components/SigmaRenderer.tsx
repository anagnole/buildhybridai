import React, { useEffect, useRef, useState } from "react";
import Sigma from "sigma";
import { drawDiscNodeLabel } from "sigma/rendering";
import type { NodeHoverDrawingFunction, NodeLabelDrawingFunction } from "sigma/rendering";
import Graph from "graphology";
import type { DateRange } from "./GraphPanel.js";

interface Props {
  graph: Graph;
  selectedNode: string | null;
  hiddenTypes: Set<string>;
  dateRange: DateRange;
  onClickNode: (id: string) => void;
}

/** Check if an edge's date falls within the filter range */
function edgeInDateRange(graph: Graph, edge: string, dateRange: DateRange): boolean {
  if (!dateRange.from && !dateRange.to) return true;
  // Edges won't have date attributes in the graphology graph (they come from Kuzu relationship properties)
  // so we can't filter them client-side. The edge labels (DIAGNOSED_WITH etc.) don't carry date data.
  // For now, always show — the card API handles date filtering server-side.
  return true;
}

/** Label colors from the app's theme (CSS variables), so labels stay readable in dark and light mode. */
function themeColors(): { text: string; surface: string; halo: string; edge: string; edgeStrong: string } {
  const css = getComputedStyle(document.documentElement);
  const dark = document.documentElement.dataset.theme !== "light";
  return {
    text: css.getPropertyValue("--text").trim() || "#e4e4e7",
    surface: css.getPropertyValue("--surface").trim() || "#1a1d27",
    halo: css.getPropertyValue("--graph-empty-bg").trim() || "#0e1117",
    edge: dark ? "rgba(150, 160, 185, 0.22)" : "rgba(70, 80, 100, 0.22)",
    edgeStrong: dark ? "rgba(170, 190, 230, 0.6)" : "rgba(60, 90, 150, 0.55)",
  };
}

const LABEL_MAX = 26;

function shortLabel(label: unknown): string {
  if (typeof label !== "string") return "";
  return label.length > LABEL_MAX ? label.slice(0, LABEL_MAX - 1).trimEnd() + "…" : label;
}

const drawLabel: NodeLabelDrawingFunction = (context, data, settings) => {
  if (!data.label) return;
  const size = settings.labelSize;
  context.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`;
  const x = data.x + data.size + 5;
  const y = data.y + size / 3;
  const colors = themeColors();
  context.lineWidth = 3;
  context.lineJoin = "round";
  context.globalAlpha = 0.6;
  context.strokeStyle = colors.halo;
  context.strokeText(data.label, x, y);
  context.globalAlpha = 1;
  context.fillStyle = colors.text;
  context.fillText(data.label, x, y);
};

/**
 * Sigma's hover label, with the theme's surface color behind it instead of
 * white (light label text on white would be invisible in dark mode).
 */
const drawHover: NodeHoverDrawingFunction = (context, data, settings) => {
  const size = settings.labelSize;
  context.font = `${settings.labelWeight} ${size}px ${settings.labelFont}`;
  context.fillStyle = themeColors().surface;
  context.shadowOffsetX = 0;
  context.shadowOffsetY = 0;
  context.shadowBlur = 8;
  context.shadowColor = "#000";
  const PADDING = 2;
  const full = (data as { fullLabel?: string }).fullLabel;
  if (typeof full === "string") data = { ...data, label: full };
  if (typeof data.label === "string") {
    const boxWidth = Math.round(context.measureText(data.label).width + 5);
    const boxHeight = Math.round(size + 2 * PADDING);
    const radius = Math.max(data.size, size / 2) + PADDING;
    const angle = Math.asin(boxHeight / 2 / radius);
    const dx = Math.sqrt(Math.abs(radius ** 2 - (boxHeight / 2) ** 2));
    context.beginPath();
    context.moveTo(data.x + dx, data.y + boxHeight / 2);
    context.lineTo(data.x + radius + boxWidth, data.y + boxHeight / 2);
    context.lineTo(data.x + radius + boxWidth, data.y - boxHeight / 2);
    context.lineTo(data.x + dx, data.y - boxHeight / 2);
    context.arc(data.x, data.y, radius, angle, -angle);
    context.closePath();
    context.fill();
  } else {
    context.beginPath();
    context.arc(data.x, data.y, data.size + PADDING, 0, Math.PI * 2);
    context.closePath();
    context.fill();
  }
  context.shadowBlur = 0;
  drawDiscNodeLabel(context, data, settings);
};

export function SigmaRenderer({ graph, selectedNode, hiddenTypes, dateRange, onClickNode }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const sigmaRef = useRef<Sigma | null>(null);
  const selectedRef = useRef<string | null>(null);
  const hiddenRef = useRef<Set<string>>(hiddenTypes);
  const dateRef = useRef<DateRange>(dateRange);
  const hoveredRef = useRef<string | null>(null);
  /** Set when the browser can't give Sigma a WebGL context (GPU off or blocked). */
  const [webglError, setWebglError] = useState<string | null>(null);
  selectedRef.current = selectedNode;
  hiddenRef.current = hiddenTypes;
  dateRef.current = dateRange;

  useEffect(() => {
    if (!containerRef.current) return;

    // Sigma needs WebGL. Without it (hardware acceleration off, or Chrome
    // blocked WebGL after a GPU crash) the constructor throws; show why
    // instead of crashing the panel.
    let renderer: Sigma;
    try {
      renderer = new Sigma(graph, containerRef.current, {
      renderEdgeLabels: true,
      labelColor: { color: themeColors().text },
      defaultDrawNodeHover: drawHover,
      defaultDrawNodeLabel: drawLabel,
      labelFont: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      labelWeight: "500",
      labelSize: 11.5,
      labelRenderedSizeThreshold: 4,
      labelDensity: 0.9,
      labelGridCellSize: 110,
      defaultEdgeType: "line",
      edgeLabelSize: 9.5,
      edgeLabelColor: { color: themeColors().text },
      stagePadding: 80,
      zIndex: true,
      nodeReducer: (node, data) => {
        const sel = selectedRef.current;
        const hidden = hiddenRef.current;
        const res: Record<string, any> = { ...data, fullLabel: data.label, label: shortLabel(data.label) };

        if (hidden.has(data.nodeType as string)) {
          res.hidden = true;
          return res;
        }

        if (node === hoveredRef.current) res.zIndex = 20;

        if (sel) {
          if (node === sel) {
            res.highlighted = true;
            res.label = shortLabel(data.label);
            res.zIndex = 10;
            res.forceLabel = true;
          } else if (graph.hasEdge(node, sel) || graph.hasEdge(sel, node)) {
            res.label = shortLabel(data.label);
            res.forceLabel = true;
            res.zIndex = 5;
          } else {
            res.color = "#2a2d3a30";
            res.label = "";
            res.zIndex = 0;
          }
        }
        return res;
      },
      edgeReducer: (edge, data) => {
        const sel = selectedRef.current;
        const hidden = hiddenRef.current;
        const dr = dateRef.current;
        const hovered = hoveredRef.current;
        const colors = themeColors();
        const res: Record<string, any> = { ...data, type: "line", size: 0.8, color: colors.edge };

        const [source, target] = graph.extremities(edge);
        const touchesHovered = hovered !== null && (source === hovered || target === hovered);
        if (!touchesHovered) res.label = "";
        const sourceType = graph.getNodeAttribute(source, "nodeType") as string;
        const targetType = graph.getNodeAttribute(target, "nodeType") as string;

        if (hidden.has(sourceType) || hidden.has(targetType)) {
          res.hidden = true;
          return res;
        }

        // Date filter
        if ((dr.from || dr.to) && !edgeInDateRange(graph, edge, dr)) {
          res.hidden = true;
          return res;
        }

        if (sel) {
          if (source === sel || target === sel) {
            res.size = 1.3;
            res.color = colors.edgeStrong;
            res.zIndex = 5;
          } else {
            res.color = "#1a1d2715";
            res.label = "";
            res.size = 0.5;
            res.zIndex = 0;
          }
        }
        if (touchesHovered) {
          res.size = 1.6;
          res.color = colors.edgeStrong;
          res.zIndex = 10;
        }
        return res;
      },
    });
    } catch (err) {
      console.warn("[graph] Sigma couldn't start", err);
      setWebglError((err as Error).message);
      return;
    }
    setWebglError(null);

    renderer.on("clickNode", ({ node }) => {
      onClickNode(node);
    });

    renderer.on("clickStage", () => {
      onClickNode("");
    });

    renderer.on("enterNode", ({ node }) => {
      hoveredRef.current = node;
      renderer.refresh({ skipIndexation: true });
    });

    renderer.on("leaveNode", () => {
      hoveredRef.current = null;
      renderer.refresh({ skipIndexation: true });
    });

    sigmaRef.current = renderer;

    // Follow the theme toggle (App sets data-theme on <html>).
    const themeObserver = new MutationObserver(() => {
      renderer.setSetting("labelColor", { color: themeColors().text });
      renderer.setSetting("edgeLabelColor", { color: themeColors().text });
      renderer.refresh();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    return () => {
      themeObserver.disconnect();
      renderer.kill();
      sigmaRef.current = null;
    };
  }, [graph]);

  useEffect(() => {
    const renderer = sigmaRef.current;
    if (!renderer) return;
    renderer.refresh();

    if (selectedNode && graph.hasNode(selectedNode)) {
      const displayData = renderer.getNodeDisplayData(selectedNode);
      if (displayData && displayData.x > 0.5) {
        const container = containerRef.current!;
        const dx = (displayData.x - 0.5) * container.offsetWidth;
        const camera = renderer.getCamera();
        const state = camera.getState();
        const scale = (displayData.x - 0.5) * 3;
        const graphDx = (dx / container.offsetWidth) * 0.5 * scale;
        camera.animate(
          { x: state.x + graphDx, y: state.y },
          { duration: 300 },
        );
      }
    }
  }, [selectedNode, hiddenTypes, dateRange]);

  return (
    <div ref={containerRef} className="sigma-container">
      {webglError && (
        <div className="graph-no-webgl">
          <strong>The graph can't be drawn: this browser has no WebGL right now.</strong>
          <span>
            Turn on <em>Use graphics acceleration when available</em> in Chrome's settings (System), then restart
            Chrome. <code>chrome://gpu</code> shows whether WebGL is enabled. The chat works without it.
          </span>
        </div>
      )}
    </div>
  );
}
