export interface VaultEntry {
  name: string;
  path: string;
  is_dir: boolean;
  /** Last-modified time in ms since the epoch. Absent when the backend could not read it. */
  modified?: number;
  children?: VaultEntry[];
}

/**
 * One file's answer in a `readFiles` call: its text, or why there is none.
 * Exactly one of the two is set.
 */
export interface FileRead {
  content: string | null;
  error: string | null;
}

/** A note in Recently deleted (#174), as the backend lists it. */
export interface DeletedNote {
  id: string;
  /** Where it was, vault-relative and `/`-separated. */
  path: string;
  /** Milliseconds since 1970. */
  deletedAt: number;
  /** When the note was last edited. */
  modified: number | null;
  /** The start of its text. */
  text: string;
}

/**
 * One note's answer in a call about Recently deleted: what it is called there
 * or where it is now, or why nothing was done with it. Exactly one is set.
 */
export interface DeletedOutcome {
  done: string | null;
  error: string | null;
  /** For a delete, with `error`: there was no note there any more. */
  gone?: boolean;
}

export interface GraphNode {
  id: string;
  label: string;
  links: number;
}

export interface GraphEdge {
  source: string;
  target: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface ParsedNote {
  path: string;
  name: string;
  frontmatter: Record<string, unknown>;
  links: string[];
  tags: string[];
}

export interface Backlink {
  path: string;
  name: string;
  contexts: string[];
}

export interface ForwardLink {
  target: string;
  resolved_path: string | null;
  exists: boolean;
}

export interface NoteName {
  name: string;
  path: string;
}

export interface SearchResult {
  path: string;
  title: string;
  snippet: string;
  score: number;
}
