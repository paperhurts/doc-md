<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import * as d3 from "d3";
  import type { GraphData, GraphNode, GraphEdge } from "../types";
  import { linkIndex } from "../services/indexer";
  import { vaultStore } from "../stores/vault.svelte";
  import { rememberFocus } from "../services/focusReturn";

  interface Props {
    onclose: () => void;
  }
  let { onclose }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let svg: d3.Selection<SVGSVGElement, unknown, null, undefined> | undefined;
  let simulation: d3.Simulation<SimNode, undefined> | undefined;
  let graphError = $state<string | null>(null);
  let rootEl = $state<HTMLDivElement>();

  // The graph covers the whole window, so it takes keyboard focus while it is
  // open (#131): focus left in the note meant that typing changed a note
  // nobody could see. When it closes, focus goes back to whatever had it.
  onMount(() => {
    const giveFocusBack = rememberFocus();
    rootEl?.focus({ preventScroll: true });
    return () => giveFocusBack(rootEl);
  });

  interface SimNode extends d3.SimulationNodeDatum {
    id: string;
    label: string;
    links: number;
  }

  interface SimLink extends d3.SimulationLinkDatum<SimNode> {
    source: SimNode | string;
    target: SimNode | string;
  }

  /** Read a CSS variable's computed value (SVG attrs can't use var() directly). */
  function cssVar(name: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  // Removed folder-based coloring — was unreliable. All nodes use accent.

  function loadAndRender(currentActiveId: string | null) {
    if (!container) return;
    graphError = null;

    let data: GraphData;
    try {
      data = linkIndex.getGraphData();
    } catch (e) {
      graphError = "Failed to load graph data.";
      console.error("[graph] load error:", e);
      return;
    }

    if (!data.nodes.length) return;

    const width = container.clientWidth;
    const height = container.clientHeight;

    // Resolve CSS variables for SVG (SVG attrs can't use var() directly)
    const accentColor = cssVar("--accent");
    const bgColor = cssVar("--bg-primary");
    const textColor = cssVar("--text-primary");
    const textMuted = cssVar("--text-secondary");
    const highlightColor = cssVar("--strong");

    // Determine the active note for highlighting
    // Normalize: strip Windows UNC prefix (\\?\) for comparison since
    // activeFilePath may come from Rust canonicalize but node IDs don't
    let activeId = currentActiveId;
    if (activeId && activeId.startsWith("\\\\?\\")) {
      activeId = activeId.slice(4);
    }
    const connectedIds = new Set<string>();
    if (activeId) {
      connectedIds.add(activeId);
      for (const edge of data.edges) {
        if (edge.source === activeId) connectedIds.add(edge.target);
        if (edge.target === activeId) connectedIds.add(edge.source);
      }
    }

    // Clear previous
    d3.select(container).selectAll("*").remove();

    const nodes: SimNode[] = data.nodes.map((n) => ({ ...n }));
    const links: SimLink[] = data.edges.map((e) => ({
      source: e.source,
      target: e.target,
    }));

    svg = d3
      .select(container)
      .append("svg")
      .attr("width", width)
      .attr("height", height)
      .attr("viewBox", [0, 0, width, height]);

    const g = svg.append("g");
    svg.call(
      d3.zoom<SVGSVGElement, unknown>()
        .scaleExtent([0.1, 4])
        .on("zoom", (event) => {
          g.attr("transform", event.transform);
        }) as any
    );

    // Links — use resolved CSS colors for SVG
    const link = g
      .append("g")
      .selectAll("line")
      .data(links)
      .join("line")
      .attr("stroke", (d: any) => {
        const srcId = typeof d.source === "string" ? d.source : d.source.id;
        const tgtId = typeof d.target === "string" ? d.target : d.target.id;
        return (activeId && (srcId === activeId || tgtId === activeId))
          ? accentColor : textMuted;
      })
      .attr("stroke-opacity", (d: any) => {
        const srcId = typeof d.source === "string" ? d.source : d.source.id;
        const tgtId = typeof d.target === "string" ? d.target : d.target.id;
        return (activeId && (srcId === activeId || tgtId === activeId)) ? 0.8 : 0.2;
      })
      .attr("stroke-width", (d: any) => {
        const srcId = typeof d.source === "string" ? d.source : d.source.id;
        const tgtId = typeof d.target === "string" ? d.target : d.target.id;
        return (activeId && (srcId === activeId || tgtId === activeId)) ? 2 : 1;
      });

    // Nodes
    const maxLinks = Math.max(1, ...nodes.map((n) => n.links));
    const radiusScale = d3.scaleSqrt().domain([0, maxLinks]).range([4, 16]);

    const node = g
      .append("g")
      .selectAll<SVGCircleElement, SimNode>("circle")
      .data(nodes)
      .join("circle")
      .attr("r", (d) => d.id === activeId ? radiusScale(d.links) + 4 : radiusScale(d.links))
      .attr("fill", (d) => d.id === activeId ? highlightColor : accentColor)
      .attr("stroke", (d) => d.id === activeId ? highlightColor : bgColor)
      .attr("stroke-width", (d) => d.id === activeId ? 3 : 1.5)
      .attr("opacity", (d) => (!activeId || connectedIds.has(d.id)) ? 1 : 0.25)
      .attr("cursor", "pointer")
      .on("click", (_event, d) => {
        vaultStore.navigateToNote(d.label);
        onclose();
      })
      .call(
        d3.drag<SVGCircleElement, SimNode>()
          .on("start", (event, d) => {
            if (!event.active) simulation?.alphaTarget(0.3).restart();
            d.fx = d.x;
            d.fy = d.y;
          })
          .on("drag", (event, d) => {
            d.fx = event.x;
            d.fy = event.y;
          })
          .on("end", (event, d) => {
            if (!event.active) simulation?.alphaTarget(0);
            d.fx = null;
            d.fy = null;
          })
      );

    // Labels
    const label = g
      .append("g")
      .selectAll("text")
      .data(nodes)
      .join("text")
      .text((d) => d.label)
      .attr("font-size", (d) => d.id === activeId ? 12 : 10)
      .attr("font-weight", (d) => d.id === activeId ? "bold" : "normal")
      .attr("fill", (d) => (!activeId || connectedIds.has(d.id)) ? textColor : textMuted)
      .attr("dx", (d) => radiusScale(d.links) + 4)
      .attr("dy", 3)
      .attr("pointer-events", "none");

    // Tooltip on hover
    node.append("title").text((d) => `${d.label} (${d.links} connections)`);

    simulation = d3
      .forceSimulation<SimNode>(nodes)
      .force(
        "link",
        d3.forceLink<SimNode, SimLink>(links).id((d) => d.id).distance(80)
      )
      .force("charge", d3.forceManyBody().strength(-200))
      .force("center", d3.forceCenter(width / 2, height / 2))
      .force("collision", d3.forceCollide().radius((d: any) => radiusScale(d.links) + 2))
      .on("tick", () => {
        link
          .attr("x1", (d: any) => d.source.x)
          .attr("y1", (d: any) => d.source.y)
          .attr("x2", (d: any) => d.target.x)
          .attr("y2", (d: any) => d.target.y);

        node.attr("cx", (d) => d.x!).attr("cy", (d) => d.y!);

        label.attr("x", (d) => d.x!).attr("y", (d) => d.y!);
      });
  }

  $effect(() => {
    // Read activeFilePath here so Svelte tracks it as a dependency
    const activeId = vaultStore.activeFilePath;
    if (container) {
      loadAndRender(activeId);
    }
  });

  onDestroy(() => {
    simulation?.stop();
  });

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      onclose();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<div
  bind:this={rootEl}
  tabindex="-1"
  role="dialog"
  aria-modal="true"
  aria-label="Graph view"
  class="fixed inset-0 z-50 flex flex-col outline-none"
  style="background-color: var(--bg-primary);"
>
  <div
    class="flex h-10 items-center justify-between px-4"
    style="border-bottom: 1px solid var(--border); background-color: var(--bg-secondary);"
  >
    <span class="text-sm font-semibold" style="color: var(--accent);">Graph View</span>
    <div class="flex items-center gap-3">
      <span class="text-xs" style="color: var(--text-secondary);">
        Scroll to zoom · Drag nodes · Click to open · Ctrl+Click in editor
      </span>
      <button
        class="rounded px-2 py-0.5 text-xs"
        style="color: var(--text-secondary); border: 1px solid var(--border);"
        onclick={onclose}
      >
        Close (Esc)
      </button>
    </div>
  </div>

  <div
    bind:this={container}
    class="flex-1 overflow-hidden"
    data-zoom-exempt
  >
    {#if graphError}
      <div class="flex h-full items-center justify-center">
        <p class="text-sm" style="color: var(--text-secondary);">{graphError}</p>
      </div>
    {/if}
  </div>
</div>
