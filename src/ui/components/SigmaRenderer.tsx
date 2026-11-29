import React, { useEffect, useRef, useState } from "react";
import Sigma from "sigma";
import { drawDiscNodeLabel } from "sigma/rendering";
import type { NodeHoverDrawingFunction } from "sigma/rendering";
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
function themeColors(): { text: string; surface: string } {
  const css = getComputedStyle(document.documentElement);
  return {
    text: css.getPropertyValue("--text").trim() || "#e4e4e7",
    surface: css.getPropertyValue("--surface").trim() || "#1a1d27",
  };
}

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
      labelSize: 12,
      labelRenderedSizeThreshold: 6,
      defaultEdgeType: "arrow",
      edgeLabelSize: 9,
      zIndex: true,
      nodeReducer: (node, data) => {
        const sel = selectedRef.current;
        const hidden = hiddenRef.current;
        const res = { ...data };

        if (hidden.has(data.nodeType as string)) {
          res.hidden = true;
          return res;
        }

        if (sel) {
          if (node === sel) {
            res.highlighted = true;
            res.label = data.label;
            res.zIndex = 10;
            res.forceLabel = true;
          } else if (graph.hasEdge(node, sel) || graph.hasEdge(sel, node)) {
            res.label = data.label;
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
        const res = { ...data };

        const [source, target] = graph.extremities(edge);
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
            res.size = 2.5;
            res.zIndex = 5;
          } else {
            res.color = "#1a1d2715";
            res.label = "";
            res.size = 0.5;
            res.zIndex = 0;
          }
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

    sigmaRef.current = renderer;

    // Follow the theme toggle (App sets data-theme on <html>).
    const themeObserver = new MutationObserver(() => renderer.setSetting("labelColor", { color: themeColors().text }));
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
