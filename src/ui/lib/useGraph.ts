import { useState, useCallback, useRef } from "react";
import Graph from "graphology";
import {
  mergeSubgraph,
  updateNodeSizes,
  runLayout,
} from "./graph-builder.js";
import { fetchNeighborhood, searchGraphNodes } from "./api.js";
import type { Subgraph } from "../../api/types.js";

const PATIENT_TOOLS = new Set([
  "get_patient_summary",
  "get_medications",
  "get_diagnoses",
  "get_labs",
  "get_procedures",
  "get_patient_age",
  "get_medication_adherence",
  "get_temporal_relation",
  "compare_observations",
]);

const CONDITION_TOOLS = new Set([
  "find_cohort",
  "count_cohort",
  "rank_conditions_in_cohort",
  "list_treatments_for_condition",
  "aggregate_observation_for_cohort",
  "cohort_observation_distribution",
]);

const SEARCH_TOOLS = new Set(["search_patients", "find_observation_concepts"]);

const ENCOUNTER_TOOLS = new Set(["get_encounter_detail"]);

function conditionTerm(input: Record<string, unknown>): string | undefined {
  if (typeof input.condition === "string") return input.condition;
  const conditions = input.conditions as unknown[] | undefined;
  if (Array.isArray(conditions) && typeof conditions[0] === "string") {
    return conditions[0];
  }
  return undefined;
}

interface UseGraphReturn {
  graph: Graph;
  selectedNode: string | null;
  setSelectedNode: (id: string | null) => void;
  expandNode: (id: string, type: string) => Promise<void>;
  addFromToolEvent: (tool: string, input: Record<string, unknown>) => void;
  addSubgraph: (subgraph: Subgraph) => void;
}

export function useGraph(): UseGraphReturn {
  const graphRef = useRef<Graph>(new Graph());
  const [, forceUpdate] = useState(0);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);

  const graph = graphRef.current;

  const triggerUpdate = useCallback(() => {
    forceUpdate((n) => n + 1);
  }, []);

  const addSubgraph = useCallback(
    (subgraph: Subgraph) => {
      mergeSubgraph(graph, subgraph);
      updateNodeSizes(graph);
      runLayout(graph);
      triggerUpdate();
    },
    [graph, triggerUpdate],
  );

  const expandNode = useCallback(
    async (id: string, type: string) => {
      const subgraph = await fetchNeighborhood(id, type);
      addSubgraph(subgraph);
    },
    [addSubgraph],
  );

  const expandFirstMatch = useCallback(
    async (term: string, preferredType?: string) => {
      try {
        const results = await searchGraphNodes(term, preferredType ? 25 : 1);
        const wanted = results.filter((r) => r.type === preferredType);
        const words = term.toLowerCase().split(/\s+/).filter(Boolean);
        const named = wanted
          .filter((r) => words.every((w) => r.label.toLowerCase().includes(w)))
          .sort((a, b) => a.label.length - b.label.length);
        const match = named[0] ?? wanted[0] ?? results[0];
        if (match) {
          const subgraph = await fetchNeighborhood(match.id, match.type);
          addSubgraph(subgraph);
          setSelectedNode(match.id);
        }
      } catch { /* ignore */ }
    },
    [addSubgraph],
  );

  const addFromToolEvent = useCallback(
    async (tool: string, input: Record<string, unknown>) => {
      const toolName = tool.replace(/^mcp__[^_]+__/, "");
      console.log("[graph] tool event:", toolName, input);

      if (PATIENT_TOOLS.has(toolName)) {
        const patientId = input.patient_id as string | undefined;
        if (patientId) {
          const subgraph = await fetchNeighborhood(patientId, "Patient");
          addSubgraph(subgraph);
          setSelectedNode(patientId);
        }
        return;
      }

      if (CONDITION_TOOLS.has(toolName)) {
        const term = conditionTerm(input);
        if (term) await expandFirstMatch(term, "ConceptCondition");
        return;
      }

      if (SEARCH_TOOLS.has(toolName)) {
        const term = (input.query ?? input.name) as string | undefined;
        if (term) await expandFirstMatch(term);
        return;
      }

      if (ENCOUNTER_TOOLS.has(toolName)) {
        const encounterId = input.encounter_id as string | undefined;
        if (encounterId) {
          const subgraph = await fetchNeighborhood(encounterId, "Encounter");
          addSubgraph(subgraph);
          setSelectedNode(encounterId);
        }
        return;
      }
    },
    [addSubgraph, expandFirstMatch],
  );

  return {
    graph,
    selectedNode,
    setSelectedNode,
    expandNode,
    addFromToolEvent,
    addSubgraph,
  };
}
