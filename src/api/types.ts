export interface SubgraphNode {
  id: string;
  type: string;
  label: string;
  props?: Record<string, unknown>;
}

export interface SubgraphEdge {
  source: string;
  target: string;
  type: string;
}

export interface Subgraph {
  nodes: SubgraphNode[];
  edges: SubgraphEdge[];
}

export interface SearchResult {
  id: string;
  type: string;
  label: string;
  score?: number;
}
